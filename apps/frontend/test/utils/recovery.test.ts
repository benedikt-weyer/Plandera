import { cryptKeyToHex } from '@/utils/cryptography/encryption';
import {
  createRecoveryKey,
  deriveRecoveryAuthKey,
  openSealedCryptKey,
  openSealedRecoveryKey,
  sealForRecovery,
} from '@/utils/cryptography/recovery';
import {
  isRecoveryWord,
  recoveryKeyToWords,
  splitRecoveryPhrase,
  suggestRecoveryWords,
  wordsToRecoveryKey,
} from '@/utils/cryptography/recovery-phrase';

const cryptKey = () => crypto.getRandomValues(new Uint8Array(64));

describe('recovery key', () => {
  it('opens the crypt key it was sealed for, and is itself opened by the crypt key', async () => {
    const recoveryKey = createRecoveryKey();
    const key = cryptKey();
    const material = await sealForRecovery(recoveryKey, key);

    expect(cryptKeyToHex(await openSealedCryptKey(material.sealedCryptKey, recoveryKey))).toBe(cryptKeyToHex(key));
    expect(cryptKeyToHex(await openSealedRecoveryKey(material.sealedRecoveryKey, key))).toBe(cryptKeyToHex(recoveryKey));
    expect(material.authKey).toBe(await deriveRecoveryAuthKey(recoveryKey));
  });

  it('gives the server nothing that contains or opens a key', async () => {
    const recoveryKey = createRecoveryKey();
    const key = cryptKey();
    const material = await sealForRecovery(recoveryKey, key);
    const sent = JSON.stringify(material);

    expect(sent).not.toContain(cryptKeyToHex(key));
    expect(sent).not.toContain(cryptKeyToHex(recoveryKey));
    const authKey = Uint8Array.from(material.authKey.match(/../g)!, (byte) => Number.parseInt(byte, 16));
    await expect(openSealedCryptKey(material.sealedCryptKey, authKey)).rejects.toThrow();
  });

  it('refuses another key, a changed seal and the seals swapped', async () => {
    const recoveryKey = createRecoveryKey();
    const key = cryptKey();
    const { sealedCryptKey, sealedRecoveryKey } = await sealForRecovery(recoveryKey, key);
    const changed = sealedCryptKey.slice(0, -1) + (sealedCryptKey.endsWith('0') ? '1' : '0');

    await expect(openSealedCryptKey(sealedCryptKey, createRecoveryKey())).rejects.toThrow();
    await expect(openSealedCryptKey(changed, recoveryKey)).rejects.toThrow();
    await expect(openSealedCryptKey(sealedRecoveryKey, recoveryKey)).rejects.toThrow();
    await expect(openSealedCryptKey('v9.00.00', recoveryKey)).rejects.toThrow(/format/);
  });
});

describe('recovery phrase', () => {
  it('follows BIP39', () => {
    // Test vectors of the standard.
    expect(recoveryKeyToWords(new Uint8Array(16)).join(' ')).toBe(`${'abandon '.repeat(11)}about`);
    expect(recoveryKeyToWords(new Uint8Array(16).fill(0x7f)).join(' ')).toBe(
      'legal winner thank year wave sausage worth useful legal winner thank yellow',
    );
  });

  it('comes back from the words, however they were typed', () => {
    const key = createRecoveryKey();
    const words = recoveryKeyToWords(key);
    expect(words).toHaveLength(12);

    const typed = words.map((word, index) => `${index + 1}. ${word.toUpperCase()}`).join(',\n');
    expect(wordsToRecoveryKey(splitRecoveryPhrase(typed))).toEqual(key);
  });

  it('notices missing, wrong and swapped words', () => {
    const words = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ');
    expect(wordsToRecoveryKey(words)).not.toBeNull();
    expect(wordsToRecoveryKey(words.slice(1))).toBeNull();
    expect(wordsToRecoveryKey(['plandera', ...words.slice(1)])).toBeNull();
    expect(wordsToRecoveryKey([words[1], words[0], ...words.slice(2)])).toBeNull();
  });

  it('suggests words from their first letters', () => {
    expect(suggestRecoveryWords('a')).toEqual([]);
    expect(suggestRecoveryWords('aban')).toEqual(['abandon']);
    expect(suggestRecoveryWords('xx')).toEqual([]);
    expect(isRecoveryWord('abandon')).toBe(true);
    expect(isRecoveryWord('aban')).toBe(false);
  });
});
