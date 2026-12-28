import { withStandardErrors } from './fetch';
import { secureStorage } from './secure-storage';
import { subtle } from './web-crypto';

const define = (target: object, name: string, value: unknown) =>
  Object.defineProperty(target, name, { value, configurable: true, writable: true });

define(globalThis, 'localStorage', secureStorage);
define(globalThis, 'fetch', withStandardErrors(globalThis.fetch));
if (!globalThis.crypto.subtle) {
  define(globalThis.crypto, 'subtle', subtle);
}
if (typeof AbortSignal.timeout !== 'function') {
  define(AbortSignal, 'timeout', (milliseconds: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), milliseconds);
    return controller.signal;
  });
}

// The shared code logs what it does, partly with entries in it. On a phone that
// would end up readable in the system log.
if (!__DEV__) {
  for (const method of ['log', 'debug', 'info', 'warn', 'error'] as const) {
    console[method] = () => {};
  }
}
