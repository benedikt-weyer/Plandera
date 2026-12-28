/**
 * The recovery key as 12 words: BIP39 with its English list, for every
 * language of the app, so that a phrase does not depend on the language it
 * was made in. The last word carries a checksum (4 bits).
 */
import { entropyToMnemonic, mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

export const RECOVERY_PHRASE_WORDS = 12;

const WORDS = new Set(wordlist);

export function recoveryKeyToWords(recoveryKey: Uint8Array): string[] {
  return entropyToMnemonic(recoveryKey, wordlist).split(' ');
}

/** The words in what someone typed or pasted; numbers, commas and line breaks between them are fine. */
export function splitRecoveryPhrase(text: string): string[] {
  return text.toLowerCase().match(/\p{L}+/gu) ?? [];
}

export function isRecoveryWord(word: string): boolean {
  return WORDS.has(word);
}

/** Words that start with what was typed so far. Four letters are enough for exactly one. */
export function suggestRecoveryWords(start: string, limit = 4): string[] {
  if (start.length < 2) return [];
  return wordlist.filter((word) => word.startsWith(start)).slice(0, limit);
}

/** The recovery key of 12 words, or null if they are not a valid phrase (a wrong word, or words swapped). */
export function wordsToRecoveryKey(words: string[]): Uint8Array | null {
  if (words.length !== RECOVERY_PHRASE_WORDS) return null;
  try {
    return mnemonicToEntropy(words.join(' '), wordlist);
  } catch {
    return null;
  }
}
