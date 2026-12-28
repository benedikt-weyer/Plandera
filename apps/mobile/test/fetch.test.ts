import { describe, expect, it } from 'vitest';

import { withStandardErrors } from '../src/platform/fetch';

class FetchError extends Error {}
const failing = (error: Error) => withStandardErrors(async () => Promise.reject(error));

describe('withStandardErrors', () => {
  it('reports an unreachable server as a TypeError, as browsers do', async () => {
    await expect(failing(new FetchError('fetch failed: no route'))('https://example.com')).rejects.toBeInstanceOf(TypeError);
  });

  it('leaves a cancelled request alone', async () => {
    const error = new FetchError('The operation was aborted.');
    await expect(failing(error)('https://example.com', { signal: AbortSignal.abort() })).rejects.toBe(error);
  });

  it('passes responses through', async () => {
    const response = new Response('ok');
    await expect(withStandardErrors(async () => response)('https://example.com')).resolves.toBe(response);
  });
});
