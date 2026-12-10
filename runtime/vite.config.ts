import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    target: 'es2020',
    modulePreload: false,
    license: { fileName: 'cpu/THIRD_PARTY_LICENSES.md' },
    rolldownOptions: {
      input: fileURLToPath(new URL('./src/cpu/renderer.ts', import.meta.url)),
      preserveEntrySignatures: 'strict',
      output: { entryFileNames: 'cpu/renderer.js', assetFileNames: 'cpu/[name]-[hash][extname]' },
    },
  },
});
