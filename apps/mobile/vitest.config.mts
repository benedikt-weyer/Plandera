import { fileURLToPath } from 'node:url';
import { load } from 'js-yaml';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [
    {
      name: 'yaml',
      transform: (code, id) => (id.endsWith('.yaml') ? `export default ${JSON.stringify(load(code))}` : undefined),
    },
  ],
  resolve: { alias: { '@': fileURLToPath(new URL('../frontend', import.meta.url)) } },
  test: { include: ['test/**/*.test.ts'], env: { TZ: 'Europe/Berlin' } },
});
