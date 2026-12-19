/**
 * Session handover between the app and the account pages (plandera.com).
 *
 * The sending site asks the backend for a one-time code and stores, with it,
 * the user's crypt key encrypted (AES-256-GCM) under a fresh random key. It
 * then navigates to `<other site>/auth/handover#code=…&key=…`. The fragment
 * (everything after `#`) is never sent to any server, so the backend holds
 * only ciphertext it cannot open, and the receiving page is the only place
 * where code, key and ciphertext come together. The code works once and for
 * two minutes, so a URL left in the browser history is useless afterwards.
 *
 * The same protocol is implemented in plandera-webpage (src/lib/handover.ts);
 * keep the two in step.
 */

export interface SealedCryptKey {
  /** base64url(iv || ciphertext); stored by the backend with the code. */
  payload: string;
  /** base64url of the AES-256 key; only ever put in the URL fragment. */
  key: string;
}

export interface HandoverFragment {
  code: string;
  key: string | null;
}

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const fromBase64Url = (value: string): Uint8Array => {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
};

/** Encrypts the crypt key (hex) under a fresh one-time key. */
export async function sealCryptKey(cryptKeyHex: string): Promise<SealedCryptKey> {
  const rawKey = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt']);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(cryptKeyHex)),
  );
  const sealed = new Uint8Array(iv.length + ciphertext.length);
  sealed.set(iv);
  sealed.set(ciphertext, iv.length);
  return { payload: toBase64Url(sealed), key: toBase64Url(rawKey) };
}

/** Decrypts a sealed crypt key; throws if the key or payload is wrong. */
export async function openCryptKey(payload: string, key: string): Promise<string> {
  const sealed = fromBase64Url(payload);
  const rawKey = fromBase64Url(key);
  if (rawKey.length !== 32 || sealed.length <= 12) {
    throw new Error('Malformed handover payload');
  }
  const aesKey = await crypto.subtle.importKey('raw', rawKey as BufferSource, 'AES-GCM', false, ['decrypt']);
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: sealed.slice(0, 12) as BufferSource },
    aesKey,
    sealed.slice(12) as BufferSource,
  );
  return new TextDecoder().decode(plaintext);
}

/**
 * `<base>/auth/handover#code=…&key=…[&next=…]`; `next` is the page of the
 * account site to open after signing in (default: its profile).
 */
export function buildHandoverUrl(baseUrl: string, code: string, key?: string, next?: string): string {
  const fragment = new URLSearchParams({ code });
  if (key) {
    fragment.set('key', key);
  }
  if (next) {
    fragment.set('next', next);
  }
  return `${baseUrl.replace(/\/+$/, '')}/auth/handover#${fragment.toString()}`;
}

/**
 * Reads code and key from the current URL fragment and removes the fragment
 * from the address bar and history entry right away.
 */
export function takeHandoverFragment(): HandoverFragment | null {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  const code = params.get('code');
  return code ? { code, key: params.get('key') } : null;
}
