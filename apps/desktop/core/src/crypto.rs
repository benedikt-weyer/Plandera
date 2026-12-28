//! The encryption of the web app (`apps/frontend/utils/cryptography`), in Rust.
//!
//! The password becomes the *crypt key* (Argon2id). From it come the key that
//! signs in (`auth_key`, the only one the server ever sees) and an ML-KEM-768
//! key pair. Every record has a random key of its own, which is wrapped for
//! each principal that may read it. `tests/web_vectors.rs` holds this module
//! to what the web app's code produces.

use argon2::{Algorithm, Argon2, Params, Version};
use crypto_secretbox::{
    KeyInit, XSalsa20Poly1305,
    aead::{Aead, generic_array::GenericArray},
};
use hkdf::Hkdf;
use hmac::{Hmac, Mac};
use ml_kem::{
    DecapsulationKey768, EncapsulationKey768,
    kem::{Decapsulate, KeyExport},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Sha256, Sha512};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

const RECORD_ALGORITHM: &str = "xsalsa20-poly1305";
const DEK_ALGORITHM: &str = "ml-kem-768-encapsulated+xsalsa20-poly1305";
const API_USER_PIN_INFO: &[u8] = b"plandera:api-user-kek-pin:v1";
const ENVELOPE_VERSION: u64 = 2;

#[derive(Debug, thiserror::Error, Clone, PartialEq, Eq)]
pub enum CryptoError {
    #[error("unknown key derivation version {0}; Plandera needs an update")]
    UnknownKdf(u32),
    #[error("malformed {0}")]
    Malformed(&'static str),
    #[error("the entry could not be decrypted")]
    Decrypt,
    #[error("the entry belongs somewhere else than the server says")]
    WrongPlace,
    #[error("the server presented an encryption key that does not belong to this password")]
    UntrustedKey,
    #[error("no randomness available")]
    Random,
}

type Result<T> = std::result::Result<T, CryptoError>;

/// The secret everything else is derived from. Never leaves the device.
#[derive(Clone, PartialEq, Eq, Zeroize, ZeroizeOnDrop)]
pub struct CryptKey([u8; 64]);

impl std::fmt::Debug for CryptKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("CryptKey(<redacted>)")
    }
}

/// The server treats addresses this way too, and the salt depends on it.
pub fn normalize_email(email: &str) -> String {
    email.trim().to_lowercase()
}

impl CryptKey {
    /// Slow on purpose (some tenths of a second); call it off the interface's thread.
    pub fn derive(password: &str, salt_hex: &str, kdf_version: u32) -> Result<Self> {
        let (passes, mebibytes) = match kdf_version {
            1 => (2, 64),
            2 => (4, 128),
            other => return Err(CryptoError::UnknownKdf(other)),
        };
        let salt = decode(salt_hex, "salt")?;
        let params = Params::new(mebibytes * 1024, passes, 1, Some(64))
            .map_err(|_| CryptoError::Malformed("key derivation parameters"))?;
        let mut key = [0; 64];
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
            .hash_password_into(password.as_bytes(), &salt, &mut key)
            .map_err(|_| CryptoError::Malformed("salt"))?;
        Ok(Self(key))
    }

    pub fn to_hex(&self) -> Zeroizing<String> {
        Zeroizing::new(hex::encode(self.0))
    }

    pub fn from_hex(text: &str) -> Result<Self> {
        let bytes = Zeroizing::new(decode(text, "key")?);
        let key = bytes
            .as_slice()
            .try_into()
            .map_err(|_| CryptoError::Malformed("key"))?;
        Ok(Self(key))
    }

    /// What signs in instead of the password.
    pub fn auth_key(&self) -> Zeroizing<String> {
        Zeroizing::new(hex::encode(derive_subkey::<64>(&self.0, b"auth:")))
    }
}

/// HKDF-SHA512 with an all-zero salt, as in the shared e2ee library.
fn derive_subkey<const N: usize>(secret: &[u8], info: &[u8]) -> [u8; N] {
    let mut key = [0; N];
    Hkdf::<Sha512>::new(Some(&[0; 64]), secret)
        .expand(info, &mut key)
        .expect("short enough for HKDF");
    key
}

fn decode(text: &str, what: &'static str) -> Result<Vec<u8>> {
    hex::decode(text.trim()).map_err(|_| CryptoError::Malformed(what))
}

fn random<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).map_err(|_| CryptoError::Random)?;
    Ok(bytes)
}

fn seal(key: &[u8; 32], plain: &[u8]) -> Result<(String, String)> {
    let nonce = random::<24>()?;
    let sealed = XSalsa20Poly1305::new(GenericArray::from_slice(key))
        .encrypt(GenericArray::from_slice(&nonce), plain)
        .map_err(|_| CryptoError::Malformed("entry"))?;
    Ok((hex::encode(sealed), hex::encode(nonce)))
}

fn open(key: &[u8; 32], sealed_hex: &str, nonce_hex: &str) -> Result<Zeroizing<Vec<u8>>> {
    let nonce = decode(nonce_hex, "nonce")?;
    if nonce.len() != 24 {
        return Err(CryptoError::Malformed("nonce"));
    }
    XSalsa20Poly1305::new(GenericArray::from_slice(key))
        .decrypt(
            GenericArray::from_slice(&nonce),
            decode(sealed_hex, "entry")?.as_slice(),
        )
        .map(Zeroizing::new)
        .map_err(|_| CryptoError::Decrypt)
}

/// A record's key, wrapped for one principal.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WrappedDek {
    pub user_id: String,
    pub kek_public_key: String,
    pub algorithm: String,
    pub kem_ciphertext_hex: String,
    pub wrapped_dek_hex: String,
    pub nonce_hex: String,
    pub version: i32,
}

/// The encrypted part of a record as the server sends it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SealedRecord {
    pub ciphertext_hex: String,
    pub nonce_hex: String,
    pub wrapped_dek: Option<WrappedDek>,
}

/// The encrypted part of a record as the server wants it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewSealedRecord {
    pub algorithm: String,
    pub ciphertext_hex: String,
    pub nonce_hex: String,
    pub version: i32,
    pub wrapped_deks: Vec<WrappedDek>,
}

/// Someone who may read the account's entries, as the server presents them.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Principal {
    pub id: String,
    pub kind: PrincipalKind,
    #[serde(default)]
    pub latest_kek_public_key: String,
    #[serde(default)]
    pub kek_pin_hex: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PrincipalKind {
    User,
    ApiUser,
}

/// The crypt key with the key pair that opens records, derived once.
pub struct Keys {
    crypt_key: CryptKey,
    secret: DecapsulationKey768,
    public_hex: String,
}

impl Keys {
    pub fn new(crypt_key: CryptKey) -> Self {
        let mut seed = derive_subkey::<64>(&crypt_key.0, b"kek-seed:");
        let secret = DecapsulationKey768::from_seed(seed.into());
        seed.zeroize();
        let public_hex = hex::encode(secret.encapsulation_key().to_bytes());
        Self {
            crypt_key,
            secret,
            public_hex,
        }
    }

    pub fn crypt_key(&self) -> &CryptKey {
        &self.crypt_key
    }

    pub fn public_hex(&self) -> &str {
        &self.public_hex
    }

    /// The owner's mark on an api user's key, which the server cannot forge.
    pub fn api_user_pin(&self, id: &str, public_key: &str) -> String {
        hex::encode(self.pin_mac(id, public_key).finalize().into_bytes())
    }

    fn pin_mac(&self, id: &str, public_key: &str) -> Hmac<Sha256> {
        let mut key = Zeroizing::new([0; 32]);
        Hkdf::<Sha256>::new(Some(&[0; 32]), &self.crypt_key.0)
            .expand(API_USER_PIN_INFO, key.as_mut())
            .expect("short enough for HKDF");
        let mut mac =
            <Hmac<Sha256> as Mac>::new_from_slice(key.as_ref()).expect("any length works");
        mac.update(
            format!(
                "{}\n{}",
                id.to_lowercase(),
                public_key.trim().to_lowercase()
            )
            .as_bytes(),
        );
        mac
    }

    /// Who a new record is encrypted for; see `utils/cryptography/recipients.ts`
    /// for why the server's list is not simply believed.
    pub fn recipients(
        &self,
        current: &Principal,
        linked: &[Principal],
    ) -> Result<Vec<(String, String)>> {
        let presented_key =
            |principal: &Principal| principal.latest_kek_public_key.trim().to_lowercase();
        if linked
            .iter()
            .any(|other| other.id == current.id && presented_key(other) != self.public_hex)
        {
            return Err(CryptoError::UntrustedKey);
        }
        let mut recipients = vec![(current.id.clone(), self.public_hex.clone())];
        for other in linked.iter().filter(|other| other.id != current.id) {
            let trusted = match (current.kind, other.kind) {
                (PrincipalKind::User, PrincipalKind::ApiUser) => other
                    .kek_pin_hex
                    .as_deref()
                    .and_then(|pin| hex::decode(pin.trim()).ok())
                    .is_some_and(|pin| {
                        self.pin_mac(&other.id, &other.latest_kek_public_key)
                            .verify_slice(&pin)
                            .is_ok()
                    }),
                (PrincipalKind::ApiUser, PrincipalKind::User) => true,
                _ => continue,
            };
            if trusted {
                recipients.push((other.id.clone(), presented_key(other)));
            } else {
                tracing::warn!(
                    id = other.id,
                    "not encrypting for an api user whose key is not pinned"
                );
            }
        }
        Ok(recipients)
    }

    /// Opens a record and checks that it is the one the server says it is.
    pub fn open_record(&self, record: &SealedRecord, table: &str, id: &str) -> Result<Value> {
        let wrapped = record
            .wrapped_dek
            .as_ref()
            .ok_or(CryptoError::Malformed("entry key"))?;
        let kem = decode(&wrapped.kem_ciphertext_hex, "entry key")?;
        let shared = self
            .secret
            .decapsulate_slice(&kem)
            .map_err(|_| CryptoError::Malformed("entry key"))?;
        let wrap_key = derive_subkey::<32>(&shared, b"kek-wrap:");
        let dek = open(&wrap_key, &wrapped.wrapped_dek_hex, &wrapped.nonce_hex)?;
        let dek: &[u8; 32] = dek
            .as_slice()
            .try_into()
            .map_err(|_| CryptoError::Malformed("entry key"))?;
        let plain = open(dek, &record.ciphertext_hex, &record.nonce_hex)?;
        unwrap_envelope(
            serde_json::from_slice(&plain).map_err(|_| CryptoError::Malformed("entry"))?,
            table,
            id,
        )
    }
}

/// Encrypts a record for its recipients and ties it to its table and id.
pub fn seal_record(
    data: &Value,
    recipients: &[(String, String)],
    table: &str,
    id: &str,
) -> Result<NewSealedRecord> {
    let envelope = json!({ "v": ENVELOPE_VERSION, "t": table, "r": id.to_lowercase(), "d": data });
    let dek = Zeroizing::new(random::<32>()?);
    let (ciphertext_hex, nonce_hex) = seal(&dek, envelope.to_string().as_bytes())?;
    let wrapped_deks = recipients
        .iter()
        .map(|(user_id, public_hex)| {
            let bytes = decode(public_hex, "public key")?;
            let key = EncapsulationKey768::new(
                bytes
                    .as_slice()
                    .try_into()
                    .map_err(|_| CryptoError::Malformed("public key"))?,
            )
            .map_err(|_| CryptoError::Malformed("public key"))?;
            // Fresh randomness for every encapsulation, straight from the system.
            let randomness = Zeroizing::new(random::<32>()?);
            let (kem_ciphertext, shared) = key.encapsulate_deterministic(&(*randomness).into());
            let wrap_key = Zeroizing::new(derive_subkey::<32>(&shared, b"kek-wrap:"));
            let (wrapped_dek_hex, nonce_hex) = seal(&wrap_key, dek.as_ref())?;
            Ok(WrappedDek {
                user_id: user_id.clone(),
                kek_public_key: public_hex.clone(),
                algorithm: DEK_ALGORITHM.into(),
                kem_ciphertext_hex: hex::encode(kem_ciphertext),
                wrapped_dek_hex,
                nonce_hex,
                version: 3,
            })
        })
        .collect::<Result<_>>()?;
    Ok(NewSealedRecord {
        algorithm: RECORD_ALGORITHM.into(),
        ciphertext_hex,
        nonce_hex,
        version: 1,
        wrapped_deks,
    })
}

/// Records from before the envelope are the data itself.
fn unwrap_envelope(value: Value, table: &str, id: &str) -> Result<Value> {
    let is_envelope = value.as_object().is_some_and(|object| {
        object.len() == 4
            && object.get("v") == Some(&json!(ENVELOPE_VERSION))
            && ["t", "r", "d"].iter().all(|key| object.contains_key(*key))
    });
    if !is_envelope {
        return Ok(value);
    }
    if value["t"] != table || value["r"] != id.to_lowercase().as_str() {
        return Err(CryptoError::WrongPlace);
    }
    let Value::Object(mut object) = value else {
        unreachable!("checked above")
    };
    Ok(object.remove("d").unwrap_or(Value::Null))
}
