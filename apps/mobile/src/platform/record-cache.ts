import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { openDatabaseSync, type SQLiteDatabase } from 'expo-sqlite';
import {
  crypto_generichash,
  crypto_secretbox_easy,
  crypto_secretbox_NONCEBYTES,
  crypto_secretbox_open_easy,
  randombytes_buf,
  to_hex,
} from 'react-native-libsodium';

import type { CryptKey, KekAsymmetricDekEncryptedPayload } from '../../node_modules/@e2ee-lib/e2ee-auth/src/core';

/**
 * Remembers what records decrypt to, so that opening the app does not take the
 * slow ML-KEM step for every entry again. Entries are found by a hash of the
 * whole encrypted record, and on disk they are encrypted themselves, with a
 * key made from the account's crypt key: without it they are as unreadable as
 * the records.
 */
const CACHE_KEY_INFO = 'plandera:mobile-record-cache:v1';
const SAVE_AFTER_MS = 400;

class RecordCache {
  private database: SQLiteDatabase | null = null;
  private sealed: Map<string, Uint8Array> | null = null;
  private readonly unsaved = new Map<string, Uint8Array>();
  private readonly used = new Set<string>();
  private saving: ReturnType<typeof setTimeout> | null = null;
  private key: { cryptKeyHex: string; key: Uint8Array } | null = null;

  get(payload: KekAsymmetricDekEncryptedPayload, cryptKey: CryptKey): string | null {
    const id = idOf(payload);
    const sealed = this.entries().get(id);
    if (!sealed) return null;
    try {
      const plain = crypto_secretbox_open_easy(
        sealed.slice(crypto_secretbox_NONCEBYTES),
        sealed.slice(0, crypto_secretbox_NONCEBYTES),
        this.keyFrom(cryptKey),
      );
      this.used.add(id);
      return new TextDecoder().decode(plain);
    } catch {
      return null; // Made with another key, for example before a password change
    }
  }

  put(payload: KekAsymmetricDekEncryptedPayload, cryptKey: CryptKey, text: string): void {
    const nonce = randombytes_buf(crypto_secretbox_NONCEBYTES);
    const ciphertext = crypto_secretbox_easy(new TextEncoder().encode(text), nonce, this.keyFrom(cryptKey));
    const sealed = new Uint8Array(nonce.length + ciphertext.length);
    sealed.set(nonce);
    sealed.set(ciphertext, nonce.length);

    const id = idOf(payload);
    this.entries().set(id, sealed);
    this.used.add(id);
    this.unsaved.set(id, sealed);
    this.saving ??= setTimeout(() => this.save(), SAVE_AFTER_MS);
  }

  /** Drops what no record needed since the app was started; call after everything was loaded. */
  dropUnused(): void {
    for (const id of [...this.entries().keys()].filter((entry) => !this.used.has(entry))) {
      this.sealed?.delete(id);
      this.open().runSync('DELETE FROM decrypted WHERE id = ?', id);
    }
  }

  clear(): void {
    if (this.saving) clearTimeout(this.saving);
    this.saving = null;
    this.key = null;
    this.sealed = new Map();
    this.unsaved.clear();
    this.used.clear();
    this.open().runSync('DELETE FROM decrypted');
  }

  private save() {
    this.saving = null;
    const entries = [...this.unsaved];
    this.unsaved.clear();
    this.open().withTransactionSync(() => {
      for (const [id, sealed] of entries) {
        this.open().runSync('INSERT OR REPLACE INTO decrypted (id, sealed) VALUES (?, ?)', id, sealed);
      }
    });
  }

  private entries(): Map<string, Uint8Array> {
    this.sealed ??= new Map(
      this.open()
        .getAllSync<{ id: string; sealed: Uint8Array }>('SELECT id, sealed FROM decrypted')
        .map((row) => [row.id, row.sealed]),
    );
    return this.sealed;
  }

  private open(): SQLiteDatabase {
    if (!this.database) {
      this.database = openDatabaseSync('plandera-decrypted.db');
      this.database.execSync('CREATE TABLE IF NOT EXISTS decrypted (id TEXT PRIMARY KEY, sealed BLOB NOT NULL)');
    }
    return this.database;
  }

  private keyFrom(cryptKey: CryptKey): Uint8Array {
    const cryptKeyHex = to_hex(cryptKey);
    if (this.key?.cryptKeyHex !== cryptKeyHex) {
      this.key = { cryptKeyHex, key: hmac(sha256, cryptKey, new TextEncoder().encode(CACHE_KEY_INFO)) };
    }
    return this.key.key;
  }
}

function idOf({ encryptedDek, encryptedPayload }: KekAsymmetricDekEncryptedPayload): string {
  return to_hex(
    crypto_generichash(
      32,
      [
        encryptedDek.kekPublicKey,
        encryptedDek.kemCiphertextHex,
        encryptedDek.nonceHex,
        encryptedDek.wrappedDekHex,
        encryptedPayload.nonceHex,
        encryptedPayload.ciphertextHex,
      ].join('|'),
      null,
    ),
  );
}

export const recordCache = new RecordCache();
