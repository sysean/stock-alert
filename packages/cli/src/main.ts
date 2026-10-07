#!/usr/bin/env node
import { homedir } from 'node:os';
import { run } from './program.js';
import type { CliContext } from './context.js';

const ctx: CliContext = {
  home: process.env.HOME ?? homedir(),
  env: process.env,
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
  fetch,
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
    throw new Error('not implemented');
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

run(process.argv.slice(2), ctx).then((code) => process.exit(code));
