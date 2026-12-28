import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';

/**
 * The part of the browser's `crypto.subtle` that the shared client code uses
 * (recovery phrase, pins of API users, session handover): HKDF, HMAC and
 * AES-GCM with SHA-256. Anything else throws, so nothing weaker slips in.
 */

interface ShimKey {
  raw: Uint8Array;
  algorithm: 'HKDF' | 'HMAC' | 'AES-GCM';
}

type NamedAlgorithm = { name: string; hash?: string; iv?: BufferSource; salt?: BufferSource; info?: BufferSource; length?: number };

function bytes(source: BufferSource): Uint8Array {
  const view = ArrayBuffer.isView(source)
    ? new Uint8Array(source.buffer as ArrayBuffer, source.byteOffset, source.byteLength)
    : new Uint8Array(source as ArrayBuffer);
  return view.slice();
}

const buffer = (value: Uint8Array): ArrayBuffer => value.slice().buffer as ArrayBuffer;
const nameOf = (algorithm: string | NamedAlgorithm) => (typeof algorithm === 'string' ? algorithm : algorithm.name);

function keyFor(key: ShimKey, algorithm: string | NamedAlgorithm): Uint8Array {
  if (key.algorithm !== nameOf(algorithm)) throw new Error(`This key is not for ${nameOf(algorithm)}.`);
  return key.raw;
}

function hkdfBytes(algorithm: NamedAlgorithm, key: ShimKey, bits: number): Uint8Array {
  if (algorithm.hash !== 'SHA-256' || !algorithm.salt || !algorithm.info) throw new Error('Unsupported HKDF parameters.');
  return hkdf(sha256, keyFor(key, algorithm), bytes(algorithm.salt), bytes(algorithm.info), bits / 8);
}

function sealer(algorithm: NamedAlgorithm, key: ShimKey) {
  if (!algorithm.iv) throw new Error('AES-GCM needs an iv.');
  return gcm(keyFor(key, algorithm), bytes(algorithm.iv));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

export const subtle = {
  async importKey(format: string, raw: BufferSource, algorithm: string | NamedAlgorithm): Promise<ShimKey> {
    const name = nameOf(algorithm);
    if (format !== 'raw' || (name !== 'HKDF' && name !== 'AES-GCM')) throw new Error(`Unsupported key: ${format}, ${name}.`);
    return { raw: bytes(raw), algorithm: name };
  },
  async deriveBits(algorithm: NamedAlgorithm, key: ShimKey, length: number): Promise<ArrayBuffer> {
    return buffer(hkdfBytes(algorithm, key, length));
  },
  async deriveKey(algorithm: NamedAlgorithm, key: ShimKey, derived: NamedAlgorithm): Promise<ShimKey> {
    if (derived.name !== 'HMAC' || derived.hash !== 'SHA-256') throw new Error(`Unsupported derived key: ${derived.name}.`);
    return { raw: hkdfBytes(algorithm, key, derived.length ?? 512), algorithm: 'HMAC' };
  },
  async sign(algorithm: string, key: ShimKey, data: BufferSource): Promise<ArrayBuffer> {
    return buffer(hmac(sha256, keyFor(key, algorithm), bytes(data)));
  },
  async verify(algorithm: string, key: ShimKey, signature: BufferSource, data: BufferSource): Promise<boolean> {
    return sameBytes(hmac(sha256, keyFor(key, algorithm), bytes(data)), bytes(signature));
  },
  async encrypt(algorithm: NamedAlgorithm, key: ShimKey, data: BufferSource): Promise<ArrayBuffer> {
    return buffer(sealer(algorithm, key).encrypt(bytes(data)));
  },
  async decrypt(algorithm: NamedAlgorithm, key: ShimKey, data: BufferSource): Promise<ArrayBuffer> {
    return buffer(sealer(algorithm, key).decrypt(bytes(data)));
  },
};
