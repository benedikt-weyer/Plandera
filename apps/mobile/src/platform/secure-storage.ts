import * as SecureStore from 'expo-secure-store';

/** iOS keeps no values above about 2 KB, and a session with its public keys is longer. */
const PART_LENGTH = 1800;
const partKey = (key: string, index: number) => `${key}.${index}`;

/**
 * `localStorage` for the shared client code, on the phone's secure storage
 * (Keychain, or encrypted with a key from the Android Keystore): the session
 * and the key to all entries live here.
 */
class SecureStorage implements Storage {
  private readonly values = new Map<string, string | null>();

  get length() {
    return [...this.values.values()].filter((value) => value !== null).length;
  }

  key(index: number): string | null {
    return [...this.values].filter(([, value]) => value !== null)[index]?.[0] ?? null;
  }

  getItem(key: string): string | null {
    if (!this.values.has(key)) {
      this.values.set(key, read(key));
    }
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    const text = String(value);
    if (this.getItem(key) === text) return;
    const parts = Math.max(1, Math.ceil(text.length / PART_LENGTH));
    // The number of parts comes last, so a value cut off halfway is never read.
    SecureStore.setItem(key, '0');
    for (let index = 0; index < parts; index += 1) {
      SecureStore.setItem(partKey(key, index), text.slice(index * PART_LENGTH, (index + 1) * PART_LENGTH));
    }
    SecureStore.setItem(key, String(parts));
    this.values.set(key, text);
  }

  removeItem(key: string): void {
    const parts = partsOf(key);
    this.values.set(key, null);
    if (parts === 0) return;
    // Only deleting is asynchronous here; overwriting first makes it take effect at once.
    SecureStore.setItem(key, '0');
    for (let index = 0; index < parts; index += 1) {
      SecureStore.setItem(partKey(key, index), '');
    }
  }

  clear(): void {
    for (const key of this.values.keys()) this.removeItem(key);
  }
}

const partsOf = (key: string) => Number(SecureStore.getItem(key)) || 0;

function read(key: string): string | null {
  try {
    const parts = partsOf(key);
    if (parts === 0) return null;
    const texts = Array.from({ length: parts }, (_, index) => SecureStore.getItem(partKey(key, index)));
    return texts.includes(null) ? null : texts.join('');
  } catch (error) {
    // For example after the phone's keystore was reset: start signed out.
    console.warn('[storage] Could not read', key, error);
    return null;
  }
}

export const secureStorage: Storage = new SecureStorage();
