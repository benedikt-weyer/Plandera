/**
 * Expo's `fetch` rejects with an error of its own when the server cannot be
 * reached. The standard, and with it the shared client code, says `TypeError`:
 * that is how it notices that the phone is offline and queues the change.
 */
export function withStandardErrors(original: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await original(input, init);
    } catch (error) {
      if (error instanceof TypeError || init?.signal?.aborted) throw error;
      throw new TypeError(error instanceof Error ? error.message : String(error), { cause: error });
    }
  };
}
