/**
 * @jest-environment node
 */
import { buildHandoverUrl, openCryptKey, sealCryptKey } from '@/utils/auth/handover';

describe('session handover', () => {
  const cryptKeyHex = 'ab'.repeat(32);

  it('opens what it sealed', async () => {
    const sealed = await sealCryptKey(cryptKeyHex);
    await expect(openCryptKey(sealed.payload, sealed.key)).resolves.toBe(cryptKeyHex);
  });

  it('uses a fresh key and IV every time', async () => {
    const a = await sealCryptKey(cryptKeyHex);
    const b = await sealCryptKey(cryptKeyHex);
    expect(a.key).not.toBe(b.key);
    expect(a.payload).not.toBe(b.payload);
  });

  it('rejects the wrong key and a tampered payload', async () => {
    const sealed = await sealCryptKey(cryptKeyHex);
    const other = await sealCryptKey(cryptKeyHex);
    await expect(openCryptKey(sealed.payload, other.key)).rejects.toThrow();
    const tampered = (sealed.payload[20] === 'A' ? 'B' : 'A');
    const payload = sealed.payload.slice(0, 20) + tampered + sealed.payload.slice(21);
    await expect(openCryptKey(payload, sealed.key)).rejects.toThrow();
  });

  it('puts code and key only in the fragment', () => {
    const url = new URL(buildHandoverUrl('https://plandera.com/', 'c0de', 'k3y'));
    expect(url.origin + url.pathname).toBe('https://plandera.com/auth/handover');
    expect(url.search).toBe('');
    const fragment = new URLSearchParams(url.hash.slice(1));
    expect(fragment.get('code')).toBe('c0de');
    expect(fragment.get('key')).toBe('k3y');
    expect(fragment.get('next')).toBeNull();
  });

  it('carries the page to open in the fragment', () => {
    const url = new URL(buildHandoverUrl('https://plandera.com', 'c0de', 'k3y', '/pricing'));
    expect(url.search).toBe('');
    expect(new URLSearchParams(url.hash.slice(1)).get('next')).toBe('/pricing');
  });
});
