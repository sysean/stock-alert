import { cp } from 'node:fs/promises';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { main: 'src/main.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  clean: true,
  // Workspace packages export raw .ts, so they are bundled in.
  noExternal: [/^@stock-alert\//],
  async onSuccess() {
    await cp('ui', 'dist/ui', { recursive: true });
  },
});
