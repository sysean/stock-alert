#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createDaemon } from './app.js';
import { loadConfig } from './config.js';
import { registerShutdown } from './shutdown.js';

async function main(): Promise<void> {
  const home = process.env.HOME ?? homedir();
  const dataDir = join(home, '.stock-alert');
  const envFile = join(dataDir, '.env');
  if (existsSync(envFile)) {
    // Secrets live in ~/.stock-alert/.env; variables already in the environment win.
    process.loadEnvFile(envFile);
  }

  const config = await loadConfig({ home });
  const daemon = createDaemon({
    config,
    dataDir,
    reloadConfig: () => loadConfig({ home }),
    onShutdownRequested: () => void shutdown(),
  });
  const shutdown = registerShutdown(process, [() => daemon.stop()], {
    onDone: () => process.exit(0),
    onError: (error) => console.error('shutdown error:', error),
  });

  await daemon.start();
  console.log(`stockalertd listening on ${config.host}:${daemon.port} (pid ${process.pid})`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
