import { describe, expect, it } from 'vitest';

import { subtle } from '../src/platform/web-crypto';

// What one side writes, the other has to read: a phone and a browser share an account.
const node = globalThis.crypto.subtle;
const random = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));
const hex = (value: ArrayBuffer) => [...new Uint8Array(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
const text = (value: string) => new TextEncoder().encode(value);

describe('the phone’s crypto.subtle gives what a browser gives', () => {
  it('derives the same bits with HKDF', async () => {
    const [secret, salt, info] = [random(16), random(16), text('plandera')];
    const algorithm = { name: 'HKDF', hash: 'SHA-256', salt, info };
    const expected = await node.deriveBits(algorithm, await node.importKey('raw', secret, 'HKDF', false, ['deriveBits']), 256);
    expect(hex(await subtle.deriveBits(algorithm, await subtle.importKey('raw', secret, 'HKDF'), 256))).toBe(hex(expected));
  });

  it('signs and verifies with a derived HMAC key', async () => {
    const [secret, salt, data] = [random(32), random(16), text('some data')];
    const algorithm = { name: 'HKDF', hash: 'SHA-256', salt, info: text('pin') };
    for (const length of [undefined, 256]) {
      const derived = { name: 'HMAC', hash: 'SHA-256', ...(length && { length }) };
      const theirs = await node.deriveKey(algorithm, await node.importKey('raw', secret, 'HKDF', false, ['deriveKey']), derived, false, ['sign', 'verify']);
      const ours = await subtle.deriveKey(algorithm, await subtle.importKey('raw', secret, 'HKDF'), derived);
      const signature = await subtle.sign('HMAC', ours, data);
      expect(hex(signature)).toBe(hex(await node.sign('HMAC', theirs, data)));
      expect(await subtle.verify('HMAC', ours, signature, data)).toBe(true);
      expect(await subtle.verify('HMAC', ours, signature, text('other data'))).toBe(false);
    }
  });

  it('opens what the browser sealed with AES-GCM, and the other way round', async () => {
    const [secret, iv, data] = [random(32), random(12), text('Zahnarzt 🦷')];
    const theirs = await node.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
    const ours = await subtle.importKey('raw', secret, 'AES-GCM');
    const sealed = await node.encrypt({ name: 'AES-GCM', iv }, theirs, data);
    expect(hex(await subtle.decrypt({ name: 'AES-GCM', iv }, ours, sealed))).toBe(hex(data.buffer as ArrayBuffer));
    expect(hex(await subtle.encrypt({ name: 'AES-GCM', iv }, ours, data))).toBe(hex(sealed));
    const broken = new Uint8Array(sealed.slice(0));
    broken[0] ^= 1;
    await expect(subtle.decrypt({ name: 'AES-GCM', iv }, ours, broken)).rejects.toThrow();
  });

  it('refuses keys and algorithms it does not know', async () => {
    await expect(subtle.importKey('raw', random(16), 'PBKDF2')).rejects.toThrow();
    const key = await subtle.importKey('raw', random(32), 'HKDF');
    await expect(subtle.encrypt({ name: 'AES-GCM', iv: random(12) }, key, random(4))).rejects.toThrow();
  });
});
