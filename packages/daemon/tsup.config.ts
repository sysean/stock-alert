import { cp } from 'node:fs/promises';
import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { main: 'src/main.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  clean: true,
  // Workspace packages export raw .ts, so they are bundled; native/3rd-party deps stay external.
  noExternal: [/^@stock-alert\//],
  external: ['better-sqlite3'],
  async onSuccess() {
    // core resolves its SQL migrations relative to the bundle location.
    await cp('../core/src/storage/migrations', 'dist/migrations', { recursive: true });
  },
});
