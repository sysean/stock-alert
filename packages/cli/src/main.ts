#!/usr/bin/env node
import { mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { run } from './program.js';
import type { CliContext } from './context.js';

const ctx: CliContext = {
  home: process.env.HOME || homedir(),
  env: process.env,
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
  isTTY: process.stdout.isTTY === true,
  fetch,
  uiAssetsDir: fileURLToPath(new URL('./ui/', import.meta.url)),
  openUrl: (url) => {
    const [command, args] =
      process.platform === 'darwin'
        ? ['open', [url]]
        : process.platform === 'win32'
          ? ['cmd', ['/c', 'start', '', url]]
          : ['xdg-open', [url]];
    spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => undefined).unref();
  },
  isAlive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  },
  kill: (pid, signal) => process.kill(pid, signal),
  spawnDaemon: () => {
    const logs = join(process.env.HOME || homedir(), '.stock-alert', 'logs');
    mkdirSync(logs, { recursive: true });
    const out = openSync(join(logs, 'daemon.out'), 'a');
    const bin =
      process.env.STOCKALERTD_BIN ??
      fileURLToPath(new URL('../../daemon/dist/main.js', import.meta.url));
    const child = spawn(process.execPath, [bin], {
      detached: true,
      stdio: ['ignore', out, out],
      env: process.env,
    });
    child.unref();
    if (child.pid === undefined) {
      throw new Error('failed to spawn daemon');
    }
    return child.pid;
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

run(process.argv.slice(2), ctx).then((code) => process.exit(code));
