#!/usr/bin/env node
import { runCli } from '../src/cli.ts';

try {
  process.exitCode = runCli(process.argv.slice(2));
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`Error: ${message}`);
  process.exitCode = 2;
}
