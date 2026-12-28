import { crypto_pwhash, crypto_pwhash_ALG_ARGON2ID13, ready } from 'react-native-libsodium';

/** What the shared code uses of `libsodium-wrappers-sumo`, from the native library. */
export default { ready, crypto_pwhash, crypto_pwhash_ALG_ARGON2ID13 };
