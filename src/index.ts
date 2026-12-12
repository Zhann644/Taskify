#!/usr/bin/env node
import { buildProgram } from './cli/program';
import { UsageError } from './cli/errors';
import { ApiError, ConnectionError } from './client/api';
import { ConfigError, isAppError } from './shared/errors';

process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
});

async function main(): Promise<void> {
  const program = buildProgram();
  await program.parseAsync(process.argv);
}

main().catch((error: unknown) => {
  if (error instanceof UsageError) {
    process.stderr.write(`taskify: ${error.message}\n`);
    process.exitCode = 2;
    return;
  }

  if (error instanceof ConfigError) {
    process.stderr.write(`taskify: ${error.message}\n`);
    process.exitCode = 3;
    return;
  }

  if (error instanceof ApiError) {
    process.stderr.write(`taskify: ${error.message}\n`);
    if (error.status === 404) process.exitCode = 4;
    else if (error.status === 401 || error.status === 403) process.exitCode = 3;
    else process.exitCode = 1;
    return;
  }

  if (error instanceof ConnectionError) {
    process.stderr.write(`taskify: ${error.message}\n`);
    process.stderr.write('hint: check that the daemon is running, then retry "taskify doctor"\n');
    process.exitCode = 3;
    return;
  }

  if (isAppError(error)) {
    process.stderr.write(`taskify: ${error.message}\n`);
    if (error.status === 404) process.exitCode = 4;
    else if (error.status === 401 || error.status === 403) process.exitCode = 3;
    else process.exitCode = 1;
    return;
  }

  if (error instanceof Error) {
    process.stderr.write(`taskify: ${error.message}\n`);
    process.exitCode = 1;
    return;
  }

  process.stderr.write(`taskify: ${String(error)}\n`);
  process.exitCode = 1;
});
