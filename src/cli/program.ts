import { Command } from 'commander';
import { existsSync, readFileSync } from 'node:fs';
import { constants as osConstants } from 'node:os';
import { resolve as resolvePath } from 'node:path';
import { ApiClient, type SseEvent } from '../client/api';
import {
  configPath,
  getConfigValue,
  loadConfig,
  maskToken,
  resolveServer,
  resolveTaskContext,
  saveConfig,
  setConfigValue,
} from '../client/config';
import { clearLogOffset, getLogOffset, setLogOffset } from '../client/log-offsets';
import { DEFAULT_HOST, DEFAULT_PORT, MAX_CONCURRENT_TASKS, OUTPUT_RING_BYTES, stateDir, tokenFile } from '../shared/paths';
import {
  DEFAULT_COLS,
  DEFAULT_ROWS,
  INPUT_MAX_BYTES,
  MAX_COLS,
  MAX_ROWS,
  MIN_COLS,
  MIN_ROWS,
  isTerminalStatus,
  type AllowedSignal,
} from '../shared/protocol';
import type { BackendPreference, CreateTaskRequest, Task, TaskStateUpdate } from '../shared/types';
import type { UnitDetail } from '../shared/units';
import { VERSION } from '../shared/version';
import { createTaskifyServer } from '../server/server';
import { attachTask } from './attach';
import { UsageError, usageError } from './errors';
import * as out from './output';

interface GlobalOptions {
  server?: string;
  token?: string;
  json?: boolean;
  color?: boolean;
}

interface ServeOptions {
  host: string;
  port: string;
  stateDir?: string;
  unitsDir?: string;
  maxTasks: string;
  backend: string;
  apiUrl?: string;
  quiet?: boolean;
}

interface RunOptions {
  name?: string;
  cwd?: string;
  env: string[];
  shell?: boolean;
  argv?: boolean;
  timeout?: string;
  cols?: string;
  rows?: string;
  backend?: string;
  unit?: string;
  wait?: boolean;
  attach?: boolean;
}

interface LsOptions {
  all?: boolean;
  running?: boolean;
  status?: string;
  since?: string;
}

interface LogsOptions {
  tail: string;
  follow?: boolean;
  new?: boolean;
}

interface SendOptions {
  enter?: boolean;
  stdin?: boolean;
  waitFor?: string;
  waitTimeout: string;
}

interface UpdateOptions {
  state?: string;
  message?: string;
  progress?: string;
  data: string[];
  dataJson?: string;
}

interface EventsOptions {
  task?: string;
  types?: string;
}

interface RmOptions {
  force?: boolean;
}

interface AckOptions {
  all?: boolean;
}

interface TokenOptions {
  save?: boolean;
}

interface ConfigListOptions {
  showTokens?: boolean;
}

export function buildProgram(): Command {
  const program = new Command();
  program
    .name('taskify')
    .description('remote task hosting: run long commands in daemon-owned sessions')
    .version(VERSION, '-V, --version', 'print version')
    .option('--server <name|url>', 'server profile name or base URL')
    .option('--token <token>', 'admin token (overrides config)')
    .option('--json', 'machine-readable JSON output')
    .option('--no-color', 'disable colored output')
    .showHelpAfterError()
    .showSuggestionAfterError(true);

  registerServe(program);
  registerRun(program);
  registerUnit(program);
  registerLs(program);
  registerStatus(program);
  registerLogs(program);
  registerAttach(program);
  registerSend(program);
  registerUpdate(program);
  registerEvents(program);
  registerWatch(program);
  registerWait(program);
  registerStop(program);
  registerKill(program);
  registerRm(program);
  registerAck(program);
  registerToken(program);
  registerConfig(program);
  registerDown(program);
  registerDoctor(program);
  registerVersion(program);

  return program;
}

function registerServe(program: Command): void {
  program
    .command('serve')
    .description('start the taskify daemon in the foreground')
    .option('--host <host>', 'bind address', DEFAULT_HOST)
    .option('--port <port>', 'bind port', String(DEFAULT_PORT))
    .option('--state-dir <dir>', 'state directory (default: XDG state dir)')
    .option('--units-dir <dir>', 'units directory (default: ~/.taskify/units)')
    .option('--max-tasks <n>', 'maximum concurrent tasks', String(MAX_CONCURRENT_TASKS))
    .option('--backend <mode>', 'default backend: auto|pty|pipe', 'auto')
    .option('--api-url <url>', 'URL injected into tasks as TASKIFY_API_URL')
    .option('--quiet', 'suppress startup output')
    .action(async (options: ServeOptions) => {
      const port = parsePort(options.port);
      const maxTasks = parsePositiveInt(options.maxTasks, 'max-tasks', 1, 10_000);
      const backend = parseBackend(options.backend);

      const server = await createTaskifyServer({
        host: options.host,
        port,
        stateDir: options.stateDir,
        unitsDir: options.unitsDir,
        maxTasks,
        backend,
        apiUrl: options.apiUrl,
        quiet: options.quiet,
      });

      if (!options.quiet) {
        const dir = options.stateDir ?? stateDir();
        process.stdout.write(`${out.bold('taskify')} ${VERSION} listening on ${server.url}\n`);
        if (server.tokenCreated) {
          process.stdout.write(`admin token: ${server.token}\n`);
          process.stdout.write(`saved to ${tokenFile(dir)}; use "taskify token --save" to store it client-side\n`);
        } else {
          process.stdout.write(`admin token: existing (${tokenFile(dir)})\n`);
        }
        if (server.info().ptyAvailable) {
          process.stdout.write('pty: available\n');
        } else {
          process.stdout.write(`pty: unavailable, tasks fall back to pipe mode\n`);
        }
        if (!isLoopback(options.host)) {
          process.stderr.write(
            `${out.yellow('warning')}: listening on ${options.host}; use TLS or an SSH tunnel when exposing this port\n`,
          );
        }
      }

      await new Promise<void>((resolvePromise) => {
        let stopping = false;
        const stop = (signal: string): void => {
          if (stopping) return;
          stopping = true;
          if (!options.quiet) process.stderr.write(`\ntaskify: ${signal}, shutting down...\n`);
          void server.close().finally(resolvePromise);
        };
        process.once('SIGINT', () => stop('SIGINT'));
        process.once('SIGTERM', () => stop('SIGTERM'));
      });
    });
}

function registerRun(program: Command): void {
  program
    .command('run')
    .description('start a task in the background; use --unit for a packaged task')
    .argument('[command...]', 'command to execute; quote shell expressions as one argument')
    .option('--unit <name>', 'run a server-side unit from ~/.taskify/units')
    .option('--name <name>', 'human-readable task name')
    .option('--cwd <dir>', 'working directory (default: current directory)')
    .option('--env <KEY=VALUE>', 'extra environment variable (repeatable)', collect, [] as string[])
    .option('--shell', 'force shell execution even with multiple arguments')
    .option('--argv', 'execute arguments directly, never through a shell')
    .option('--timeout <duration>', 'kill the task after e.g. 30s / 10m / 2h')
    .option('--cols <n>', 'PTY columns')
    .option('--rows <n>', 'PTY rows')
    .option('--backend <mode>', 'auto|pty|pipe')
    .option('--attach', 'attach immediately after creating the task')
    .option('--wait', 'wait for the task to finish and exit with its code')
    .action(async (commandArgs: string[] | undefined, options: RunOptions) => {
      const args = commandArgs ?? [];
      if (!options.unit && args.length === 0) usageError('run requires a command, e.g. taskify run -- npm run dev');
      if (options.argv && options.shell) usageError('--shell and --argv cannot be used together');
      if (options.attach && options.wait) usageError('--attach and --wait cannot be used together');

      const globalOptions = program.opts<GlobalOptions>();
      const client = clientFor(program);
      const unit: UnitDetail | null = options.unit ? await client.getUnit(options.unit) : null;

      let command: string[];
      let useShell: boolean;
      let taskName: string | undefined;
      let cwd: string | undefined;
      let timeoutMs: number | undefined;
      let env: Record<string, string>;
      let cols: number;
      let rows: number;
      let backend: BackendPreference;
      let attachAfter: boolean;

      if (unit) {
        if (unit.commandWasString && args.length > 0) {
          usageError(`unit "${unit.key}" uses a shell-string command; pass arguments in unit.json instead`);
        }
        command = [...unit.command, ...args];
        useShell = options.argv ? false : options.shell ?? unit.shell;
        taskName = options.name ?? unit.manifest.name;
        cwd = options.cwd ? resolvePath(options.cwd) : unit.cwd ?? process.cwd();
        timeoutMs = options.timeout !== undefined ? parseDuration(options.timeout) : unit.timeoutMs ?? undefined;
        env = { ...(unit.manifest.env ?? {}), ...parseEnvPairs(options.env) };
        cols = parseRange(options.cols ?? unit.manifest.cols, 'cols', MIN_COLS, MAX_COLS, DEFAULT_COLS);
        rows = parseRange(options.rows ?? unit.manifest.rows, 'rows', MIN_ROWS, MAX_ROWS, DEFAULT_ROWS);
        backend = parseBackend(options.backend ?? unit.manifest.backend ?? 'auto');
        attachAfter = options.attach ?? unit.manifest.attach ?? false;
      } else {
        command = args;
        // 单个参数通常是用户引号包住的 shell 表达式（含 &&、|、重定向等）；
        // 多参数保持 argv 直连，避免误解释参数。--argv 可强制直连。
        useShell = options.argv ? false : options.shell === true || args.length === 1;
        taskName = options.name;
        cwd = resolvePath(options.cwd ?? process.cwd());
        timeoutMs = parseDuration(options.timeout);
        env = parseEnvPairs(options.env);
        cols = parseRange(options.cols, 'cols', MIN_COLS, MAX_COLS, DEFAULT_COLS);
        rows = parseRange(options.rows, 'rows', MIN_ROWS, MAX_ROWS, DEFAULT_ROWS);
        backend = parseBackend(options.backend ?? 'auto');
        attachAfter = options.attach === true;
      }

      if (attachAfter && options.wait) usageError('--attach and --wait cannot be used together');
      if (attachAfter && globalOptions.json) usageError('--attach cannot be combined with --json');
      if (timeoutMs !== undefined && (!Number.isFinite(timeoutMs) || timeoutMs < 0)) {
        usageError('timeout must be a non-negative duration');
      }

      const request: CreateTaskRequest = {
        command,
        shell: useShell,
        ...(cwd ? { cwd } : {}),
        env,
        cols,
        rows,
        backend,
        ...(taskName ? { name: taskName } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      };

      let task = await client.createTask(request);

      if (attachAfter) {
        process.stdout.write(`${out.bold(task.id)} ${task.name} (${task.status}, ${task.mode})\n`);
        await attachTask(client, task.id, { readOnly: false, replayBytes: 65536 });
        return;
      }

      if (options.wait) task = await waitForTask(client, task.id);

      if (globalOptions.json) {
        out.printJson(task);
      } else if (options.wait) {
        process.stdout.write(`${task.id} ${out.statusText(task.status)} exit=${task.exitCode ?? '-'}\n`);
      } else {
        process.stdout.write(`${out.bold(task.id)} ${task.name} (${task.status}, ${task.mode})\n`);
        if (unit) process.stdout.write(`  unit: ${unit.key}\n`);
        process.stdout.write(`  cwd: ${task.cwd}\n`);
        process.stdout.write(`  next: taskify attach ${task.id} | taskify logs ${task.id} -f | taskify wait ${task.id}\n`);
      }

      if (options.wait) process.exitCode = exitCodeForTask(task);
    });
}

function registerUnit(program: Command): void {
  const unit = program.command('unit').description('list or inspect units on the taskify server');

  unit
    .command('list')
    .description('list server-side units')
    .action(async () => {
      const client = clientFor(program);
      const units = await client.listUnits();
      const globalOptions = program.opts<GlobalOptions>();
      const rows = units.map((item) => ({
        key: item.key,
        name: item.name,
        timeout: formatUnitTimeout(item.timeout),
        source: item.source,
        description: item.description ?? '',
      }));

      if (globalOptions.json) {
        out.printJson(rows);
        return;
      }

      if (rows.length === 0) {
        process.stdout.write(out.dim('no units found on the taskify server') + '\n');
        return;
      }

      out.printTable(
        ['NAME', 'TIMEOUT', 'SOURCE', 'DESCRIPTION'],
        rows.map((row) => [
          row.name,
          row.timeout,
          out.truncate(row.source, 40),
          out.truncate(row.description, 60),
        ]),
      );
    });

  unit
    .command('show')
    .description('show one unit definition')
    .argument('<name>', 'unit name')
    .action(async (name: string) => {
      const client = clientFor(program);
      const loaded = await client.getUnit(name);
      const globalOptions = program.opts<GlobalOptions>();

      if (globalOptions.json) {
        out.printJson(loaded);
        return;
      }

      const rows: Array<[string, string]> = [
        ['key', loaded.key],
        ['name', loaded.manifest.name ?? loaded.key],
        ['source', loaded.source],
        ['description', loaded.manifest.description ?? '-'],
        ['timeout', formatUnitTimeout(loaded.manifest.timeout)],
        ['cwd', loaded.cwd ?? 'server default'],
        ['command', loaded.command.join(' ')],
        ['shell', String(loaded.shell)],
        ['backend', loaded.manifest.backend ?? 'auto'],
        ['cols', String(loaded.manifest.cols ?? DEFAULT_COLS)],
        ['rows', String(loaded.manifest.rows ?? DEFAULT_ROWS)],
        ['attach', String(loaded.manifest.attach ?? false)],
      ];
      const width = Math.max(...rows.map(([key]) => key.length));
      for (const [key, value] of rows) {
        process.stdout.write(`${out.bold(key.padEnd(width))}  ${value}\n`);
      }
    });
}

function formatUnitTimeout(timeout: string | number | undefined): string {
  if (timeout === undefined) return '-';
  return typeof timeout === 'number' ? `${timeout}ms` : timeout;
}

function registerLs(program: Command): void {
  program
    .command('ls')
    .description('list tasks; finished tasks stay until acknowledged')
    .option('--running', 'only running tasks')
    .option('--all', 'include finished tasks (default)')
    .option('--status <status>', 'filter by status')
    .option('--since <iso>', 'only tasks updated since this ISO timestamp')
    .action(async (options: LsOptions) => {
      const client = clientFor(program);
      const status = options.running ? 'running' : options.status;
      const tasks = await client.listTasks({
        all: true,
        status,
        updatedSince: options.since,
      });
      const sorted = [...tasks].sort((a, b) => {
        const aRunning = a.status === 'running' ? 0 : 1;
        const bRunning = b.status === 'running' ? 0 : 1;
        if (aRunning !== bRunning) return aRunning - bRunning;
        return b.updatedAt.localeCompare(a.updatedAt);
      });

      if (program.opts<GlobalOptions>().json) {
        out.printJson(sorted);
        return;
      }
      if (sorted.length === 0) {
        process.stdout.write(out.dim(status === 'running' ? 'no running tasks' : 'no tasks') + '\n');
        return;
      }
      out.printTasks(sorted);

      const finished = sorted.filter((task) => task.status !== 'running').length;
      if (finished > 0) {
        process.stdout.write(
          out.dim(`${finished} finished task(s) kept until acknowledged; run "taskify ack <id>" (or --all)`) + '\n',
        );
      }
    });
}

function registerStatus(program: Command): void {
  program
    .command('status')
    .description('show one task')
    .argument('<id>', 'task id')
    .action(async (id: string) => {
      const client = clientFor(program);
      const task = await client.getTask(id);
      if (program.opts<GlobalOptions>().json) out.printJson(task);
      else out.printTask(task);
    });
}

function registerLogs(program: Command): void {
  program
    .command('logs')
    .description('print or follow a task log')
    .argument('<id>', 'task id')
    .option('--tail <bytes>', 'initial tail size in bytes (ignored on first --new read)', '65536')
    .option('--new', 'print only output produced since the previous --new read')
    .option('-f, --follow', 'follow appended output until the task ends')
    .action(async (id: string, options: LogsOptions) => {
      const client = clientFor(program);
      const tail = parseRange(options.tail, 'tail', 0, 4 * 1024 * 1024, 65536);
      const write = (chunk: Buffer): void => {
        if (chunk.length > 0) process.stdout.write(chunk);
      };

      let offset = 0;
      if (options.new) {
        const saved = getLogOffset(client.serverUrl, id);
        if (saved === undefined) {
          // First --new read establishes a baseline at the current end of the log.
          const current = await client.getLogs(id, { tail: 0 });
          offset = current.offset;
          setLogOffset(client.serverUrl, id, offset);
          if (!options.follow) return;
        } else {
          const chunk = await client.getLogs(id, { offset: saved });
          write(chunk.data);
          offset = chunk.offset;
          setLogOffset(client.serverUrl, id, offset);
          if (!options.follow) return;
        }
      } else {
        const first = await client.getLogs(id, { tail });
        write(first.data);
        offset = first.offset;
        if (!options.follow) return;
      }

      let stopped = false;
      const onSigint = (): void => {
        stopped = true;
      };
      process.once('SIGINT', onSigint);

      try {
        while (!stopped) {
          await sleep(300);
          const chunk = await client.getLogs(id, { offset });
          if (chunk.data.length > 0) {
            write(chunk.data);
            offset = chunk.offset;
            if (options.new) setLogOffset(client.serverUrl, id, offset);
            continue;
          }
          const task = await client.getTask(id);
          if (isTerminalStatus(task.status)) {
            // 任务刚结束时，日志写入可能还在 flush；补读一次再退出。
            await sleep(100);
            const last = await client.getLogs(id, { offset });
            write(last.data);
            if (options.new) setLogOffset(client.serverUrl, id, last.offset);
            break;
          }
        }
      } finally {
        process.off('SIGINT', onSigint);
      }
    });
}

function registerAttach(program: Command): void {
  program
    .command('attach')
    .description('attach to a running task terminal (Ctrl-] detaches)')
    .argument('<id>', 'task id')
    .option('--read-only', 'view only; do not send input or resize')
    .option('--tail <bytes>', 'replay tail bytes from the output ring', '65536')
    .action(async (id: string, options: { readOnly?: boolean; tail: string }) => {
      const client = clientFor(program);
      const replayBytes = parseRange(options.tail, 'tail', 0, OUTPUT_RING_BYTES, 65536);
      await attachTask(client, id, { readOnly: options.readOnly === true, replayBytes });
    });
}

function registerSend(program: Command): void {
  program
    .command('send')
    .description('write input to a running task; use --stdin for secrets')
    .argument('<id>', 'task id')
    .argument('[data...]', 'input data')
    .option('--enter', 'submit the input (CR for pty, LF for pipe)')
    .option('--stdin', 'read input from stdin until EOF (keeps secrets out of argv)')
    .option('--wait-for <regex>', 'wait until the task log matches this regex before sending')
    .option('--wait-timeout <duration>', 'timeout for --wait-for', '30s')
    .action(async (id: string, data: string[] | undefined, options: SendOptions) => {
      const args = data ?? [];
      if (options.stdin && args.length > 0) {
        usageError('--stdin cannot be combined with positional data');
      }

      const client = clientFor(program);

      if (options.waitFor) {
        let pattern: RegExp;
        try {
          pattern = new RegExp(options.waitFor);
        } catch {
          usageError('--wait-for must be a valid JavaScript regex');
        }
        const timeoutMs = parseDuration(options.waitTimeout) ?? 30_000;
        await client.waitForOutput(id, pattern, timeoutMs);
      }

      let text = args.join(' ');
      if (options.stdin) text = await readStdin();
      if (text.length === 0 && options.enter !== true) {
        usageError('send requires data, --stdin, or --enter');
      }

      const bytes = await client.input(id, text, options.enter === true);
      if (program.opts<GlobalOptions>().json) out.printJson({ ok: true, bytes });
      else process.stdout.write(`sent ${bytes} bytes to ${id}\n`);
    });
}

function registerUpdate(program: Command): void {
  program
    .command('update')
    .description('update task state (run inside a task to update itself)')
    .argument('[taskId]', 'task id; omitted inside a task')
    .option('--state <state>', 'custom phase, e.g. building / polling')
    .option('--message <message>', 'human-readable status message')
    .option('--progress <n>', 'progress 0-100')
    .option('--data <KEY=VALUE>', 'structured data (repeatable)', collect, [] as string[])
    .option('--data-json <json>', 'structured data as JSON object')
    .action(async (taskId: string | undefined, options: UpdateOptions) => {
      const globalOptions = program.opts<GlobalOptions>();
      const taskContext = resolveTaskContext();
      let client: ApiClient;
      let id: string;

      if (taskId) {
        client = clientFor(program);
        id = taskId;
      } else if (taskContext && !globalOptions.server && !globalOptions.token) {
        client = new ApiClient({ url: taskContext.url, token: taskContext.token });
        id = taskContext.taskId;
      } else {
        usageError('task id required (or run inside a task with TASKIFY_* environment variables)');
      }

      const update: TaskStateUpdate = {};
      if (options.state !== undefined) update.state = options.state;
      if (options.message !== undefined) update.message = options.message;
      if (options.progress !== undefined) {
        const progress = Number(options.progress);
        if (!Number.isFinite(progress) || progress < 0 || progress > 100) {
          usageError('progress must be a number between 0 and 100');
        }
        update.progress = progress;
      }
      const data = parseData(options.data, options.dataJson);
      if (data !== undefined) update.data = data;

      if (Object.keys(update).length === 0) {
        usageError('update requires at least one of --state, --message, --progress, --data, --data-json');
      }

      const task = await client.updateState(id, update);
      if (globalOptions.json) out.printJson(task);
      else {
        const bits = [
          task.state !== null ? `state=${task.state}` : null,
          task.progress !== null ? `progress=${task.progress}` : null,
          task.message ? `message=${JSON.stringify(task.message)}` : null,
        ].filter((bit): bit is string => bit !== null);
        process.stdout.write(`${task.id} updated (rev ${task.revision})${bits.length ? `: ${bits.join(' ')}` : ''}\n`);
      }
    });
}

function registerEvents(program: Command): void {
  program
    .command('events')
    .description('subscribe to the server event stream (SSE)')
    .option('--task <id>', 'only events for one task')
    .option('--types <list>', 'comma-separated event types')
    .action(async (options: EventsOptions) => {
      const globalOptions = program.opts<GlobalOptions>();
      const client = clientForEvents(program, options.task);
      const types = options.types
        ?.split(',')
        .map((value) => value.trim())
        .filter(Boolean);

      const controller = new AbortController();
      process.once('SIGINT', () => controller.abort());

      let lastEventId = 0;
      let failures = 0;
      while (!controller.signal.aborted) {
        try {
          for await (const event of client.streamEvents({
            task: options.task,
            types,
            lastEventId,
            signal: controller.signal,
          })) {
            failures = 0;
            if (event.id !== null) lastEventId = event.id;
            if (event.type === 'server.reset') {
              process.stderr.write(`${out.yellow('warning')}: event replay unavailable; run "taskify ls --all" to resync\n`);
              continue;
            }
            printEvent(event, globalOptions.json === true);
          }
          if (controller.signal.aborted) break;
          failures += 1;
        } catch (error) {
          if (controller.signal.aborted) break;
          failures += 1;
          if (failures > 10) throw error;
        }
        await sleep(Math.min(1000 * failures, 5000));
      }
    });
}

function registerWatch(program: Command): void {
  program
    .command('watch')
    .description('follow one task state until it exits')
    .argument('<id>', 'task id')
    .action(async (id: string) => {
      const globalOptions = program.opts<GlobalOptions>();
      const client = clientFor(program);

      const current = await client.getTask(id);
      if (isTerminalStatus(current.status)) {
        if (globalOptions.json) out.printJson(current);
        else out.printTask(current);
        return;
      }

      const controller = new AbortController();
      process.once('SIGINT', () => controller.abort());
      let lastEventId = 0;

      while (!controller.signal.aborted) {
        try {
          for await (const event of client.streamEvents({ task: id, lastEventId, signal: controller.signal })) {
            if (event.id !== null) lastEventId = event.id;
            if (event.type === 'server.reset') continue;
            printEvent(event, globalOptions.json === true);
            if (event.type === 'task.exited') {
              controller.abort();
              return;
            }
          }
        } catch {
          if (controller.signal.aborted) return;
        }
        await sleep(1000);
      }
    });
}

function registerWait(program: Command): void {
  program
    .command('wait')
    .description('wait for a task and exit with its code')
    .argument('<id>', 'task id')
    .action(async (id: string) => {
      const client = clientFor(program);
      const task = await waitForTask(client, id);
      process.exitCode = exitCodeForTask(task);
      if (program.opts<GlobalOptions>().json) out.printJson(task);
    });
}

function registerStop(program: Command): void {
  program
    .command('stop')
    .description('stop a task gracefully (SIGTERM, then SIGKILL after 5s)')
    .argument('<id>', 'task id')
    .action(async (id: string) => {
      const client = clientFor(program);
      const task = await client.signal(id, 'SIGTERM', true);
      if (program.opts<GlobalOptions>().json) out.printJson(task);
      else process.stdout.write(`stop requested for ${id} (status: ${task.status})\n`);
    });
}

function registerKill(program: Command): void {
  program
    .command('kill')
    .description('kill a task immediately (SIGKILL)')
    .argument('<id>', 'task id')
    .action(async (id: string) => {
      const client = clientFor(program);
      const task = await client.signal(id, 'SIGKILL', false);
      if (program.opts<GlobalOptions>().json) out.printJson(task);
      else process.stdout.write(`kill requested for ${id} (status: ${task.status})\n`);
    });
}

function registerRm(program: Command): void {
  program
    .command('rm')
    .description('force-remove a task and its logs')
    .argument('<id>', 'task id')
    .option('--force', 'stop the task first if running')
    .action(async (id: string, options: RmOptions) => {
      const client = clientFor(program);
      await client.deleteTask(id, options.force === true);
      try {
        clearLogOffset(client.serverUrl, id);
      } catch {
        // 清理客户端 offset 失败不应让删除任务报错。
      }
      if (program.opts<GlobalOptions>().json) out.printJson({ ok: true, id });
      else process.stdout.write(`removed ${id}\n`);
    });
}

function registerAck(program: Command): void {
  program
    .command('ack')
    .description('acknowledge finished tasks and delete their results and logs')
    .argument('[ids...]', 'task ids; omit to list finished tasks')
    .option('--all', 'acknowledge all finished tasks')
    .action(async (ids: string[] | undefined, options: AckOptions) => {
      const globalOptions = program.opts<GlobalOptions>();
      const client = clientFor(program);
      const explicit = ids ?? [];

      let targets: string[];

      if (options.all) {
        const tasks = await client.listTasks({ all: true });
        targets = tasks.filter((task) => isTerminalStatus(task.status)).map((task) => task.id);
        if (targets.length === 0) {
          if (globalOptions.json) out.printJson({ acknowledged: [] });
          else process.stdout.write('nothing to acknowledge\n');
          return;
        }
      } else if (explicit.length === 0) {
        const tasks = await client.listTasks({ all: true });
        const finished = tasks.filter((task) => isTerminalStatus(task.status));
        if (finished.length === 0) {
          process.stdout.write('nothing to acknowledge\n');
          return;
        }
        if (globalOptions.json) {
          out.printJson(finished);
          return;
        }
        out.printTasks(finished);
        const first = finished[0]?.id ?? '<id>';
        process.stdout.write(out.dim(`acknowledge one: taskify ack ${first} | all: taskify ack --all`) + '\n');
        return;
      } else {
        targets = explicit;
      }

      const acknowledged: string[] = [];
      for (const id of targets) {
        await client.ackTask(id);
        try {
          clearLogOffset(client.serverUrl, id);
        } catch {
          // 清理客户端 offset 失败不应让 ack 报错。
        }
        acknowledged.push(id);
      }

      if (globalOptions.json) {
        out.printJson({ ok: true, acknowledged });
      } else {
        process.stdout.write(`acknowledged ${acknowledged.length} task(s): ${acknowledged.join(', ')}\n`);
      }
    });
}

function registerToken(program: Command): void {
  program
    .command('token')
    .description('print the local server admin token (same host only)')
    .option('--save', 'save the token into the current client profile')
    .action((options: TokenOptions) => {
      const dir = stateDir();
      const file = tokenFile(dir);
      if (!existsSync(file)) {
        throw new Error(`no token found at ${file}; start the daemon first with "taskify serve"`);
      }
      const token = readFileSync(file, 'utf8').trim();
      if (!token) throw new Error(`token file is empty: ${file}`);

      if (!options.save) {
        process.stdout.write(`${token}\n`);
        return;
      }

      const globalOptions = program.opts<GlobalOptions>();
      const config = loadConfig();
      const selector = globalOptions.server ?? config.defaultServer;
      if (/^https?:\/\//i.test(selector)) {
        usageError('--save needs a server profile name, not a URL (try taskify --server local token --save)');
      }
      const profile = config.servers[selector] ?? { url: 'http://127.0.0.1:7420' };
      profile.token = token;
      config.servers[selector] = profile;
      saveConfig(config);
      process.stdout.write(`saved token for "${selector}" to ${configPath()}\n`);
    });
}

function registerConfig(program: Command): void {
  const config = program.command('config').description('manage client server profiles');

  config
    .command('list')
    .description('list server profiles')
    .option('--show-tokens', 'show full tokens')
    .action((options: ConfigListOptions) => {
      const loaded = loadConfig();
      if (program.opts<GlobalOptions>().json) {
        out.printJson({ path: configPath(), ...loaded });
        return;
      }
      process.stdout.write(`config: ${configPath()}\n`);
      process.stdout.write(`default: ${loaded.defaultServer}\n`);
      for (const [name, profile] of Object.entries(loaded.servers)) {
        const marker = name === loaded.defaultServer ? '*' : ' ';
        const token = options.showTokens ? profile.token ?? '(none)' : maskToken(profile.token);
        process.stdout.write(`${marker} ${name.padEnd(12)} ${profile.url}  ${token}\n`);
      }
    });

  config
    .command('get')
    .description('get a config value')
    .argument('<key>', 'defaultServer or servers.<name>.url|token')
    .action((key: string) => {
      const value = getConfigValue(loadConfig(), key);
      if (value === undefined) throw new Error(`config key not found: ${key}`);
      process.stdout.write(`${value}\n`);
    });

  config
    .command('set')
    .description('set a config value')
    .argument('<key>', 'defaultServer or servers.<name>.url|token')
    .argument('<value>', 'new value')
    .action((key: string, value: string) => {
      const loaded = loadConfig();
      setConfigValue(loaded, key, value);
      saveConfig(loaded);
      process.stdout.write(`set ${key} in ${configPath()}\n`);
    });
}

function registerDown(program: Command): void {
  program
    .command('down')
    .description('ask the daemon to shut down')
    .action(async () => {
      const client = clientFor(program);
      await client.shutdown();
      process.stdout.write('shutdown requested\n');
    });
}

function registerDoctor(program: Command): void {
  program
    .command('doctor')
    .description('check client config, connectivity, PTY support and server info')
    .action(async () => {
      const globalOptions = program.opts<GlobalOptions>();
      const server = resolveServer({ server: globalOptions.server, token: globalOptions.token });
      const client = new ApiClient(server);
      const info = await client.info();

      if (globalOptions.json) {
        out.printJson({ config: configPath(), server: { name: server.name, url: server.url }, info });
        return;
      }

      process.stdout.write(`config:   ${configPath()}\n`);
      process.stdout.write(`server:   ${server.name} (${server.url})\n`);
      process.stdout.write(`token:    ${maskToken(server.token)}\n`);
      process.stdout.write(`version:  ${info.version} (${info.platform}, node ${info.node})\n`);
      process.stdout.write(`pid:      ${info.pid}, uptime ${out.formatDuration(info.uptimeSec * 1000)}\n`);
      process.stdout.write(`pty:      ${info.ptyAvailable ? 'available' : out.yellow('unavailable (pipe fallback)')}\n`);
      process.stdout.write(`backend:  ${info.defaultBackend}\n`);
      process.stdout.write(`events:   seq ${info.eventSeq}\n`);
      process.stdout.write(
        `tasks:    running ${info.taskCounts.running}, exited ${info.taskCounts.exited}, failed ${info.taskCounts.failed}, killed ${info.taskCounts.killed}, lost ${info.taskCounts.lost}\n`,
      );
    });
}

function registerVersion(program: Command): void {
  program
    .command('version')
    .description('print version')
    .action(() => {
      process.stdout.write(`${VERSION}\n`);
    });
}

function clientFor(program: Command): ApiClient {
  const options = program.opts<GlobalOptions>();
  out.setColorEnabled(options.color !== false);
  const server = resolveServer({ server: options.server, token: options.token });
  return new ApiClient(server);
}

function clientForEvents(program: Command, taskId: string | undefined): ApiClient {
  const options = program.opts<GlobalOptions>();
  out.setColorEnabled(options.color !== false);

  if (!options.server && !options.token) {
    const taskContext = resolveTaskContext();
    if (taskContext) {
      if (taskId && taskId !== taskContext.taskId) {
        usageError('a task token can only subscribe to its own task');
      }
      return new ApiClient({ url: taskContext.url, token: taskContext.token });
    }
  }

  const server = resolveServer({ server: options.server, token: options.token });
  return new ApiClient(server);
}

async function waitForTask(client: ApiClient, id: string): Promise<Task> {
  for (;;) {
    const task = await client.getTask(id);
    if (isTerminalStatus(task.status)) return task;
    await sleep(300);
  }
}

function exitCodeForTask(task: Task): number {
  if (task.exitCode !== null) return Math.max(0, Math.min(255, task.exitCode));
  if (task.signal) {
    const signals = osConstants.signals as unknown as Record<string, number>;
    const number = signals[task.signal];
    if (typeof number === 'number') return 128 + number;
  }
  return 1;
}

function printEvent(event: SseEvent, json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(event.data)}\n`);
    return;
  }

  const envelope = event.data as {
    at?: string;
    taskId?: string;
    data?: Record<string, unknown>;
  };
  const detail = envelope?.data ?? {};
  const bits: string[] = [];
  if (envelope?.taskId) bits.push(envelope.taskId);
  if (typeof detail.state === 'string') bits.push(`state=${detail.state}`);
  if (typeof detail.progress === 'number') bits.push(`progress=${detail.progress}`);
  if (typeof detail.message === 'string' && detail.message) bits.push(`message=${JSON.stringify(detail.message)}`);
  if (typeof detail.status === 'string') bits.push(`status=${detail.status}`);
  if (typeof detail.exitCode === 'number') bits.push(`exit=${detail.exitCode}`);
  if (typeof detail.signal === 'string') bits.push(`signal=${detail.signal}`);

  const time = envelope?.at ? new Date(envelope.at).toLocaleTimeString() : new Date().toLocaleTimeString();
  process.stdout.write(`${out.dim(time)} ${out.bold(event.type)}${bits.length > 0 ? ` ${bits.join(' ')}` : ''}\n`);
}

function parseEnvPairs(pairs: string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const pair of pairs) {
    const separator = pair.indexOf('=');
    if (separator <= 0) usageError(`invalid --env value "${pair}", expected KEY=VALUE`);
    env[pair.slice(0, separator)] = pair.slice(separator + 1);
  }
  return env;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buffer.length;
    if (size > INPUT_MAX_BYTES) {
      usageError(`stdin exceeds the ${INPUT_MAX_BYTES}-byte input limit`);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function parseData(pairs: string[], json: string | undefined): Record<string, unknown> | undefined {
  const data: Record<string, unknown> = {};
  let provided = false;

  for (const pair of pairs) {
    const separator = pair.indexOf('=');
    if (separator <= 0) usageError(`invalid --data value "${pair}", expected KEY=VALUE`);
    data[pair.slice(0, separator)] = pair.slice(separator + 1);
    provided = true;
  }

  if (json !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      usageError('--data-json must be valid JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      usageError('--data-json must be a JSON object');
    }
    Object.assign(data, parsed as Record<string, unknown>);
    provided = true;
  }

  return provided ? data : undefined;
}

function parseDuration(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)?$/.exec(value.trim());
  if (!match) usageError(`invalid duration "${value}", expected e.g. 500ms, 30s, 10m, 2h`);
  const amount = Number(match[1]);
  const unit = match[2] ?? 'ms';
  const multipliers: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  };
  return Math.round(amount * (multipliers[unit] ?? 1));
}

function parseBackend(value: string): BackendPreference {
  if (value === 'auto' || value === 'pty' || value === 'pipe') return value;
  usageError(`invalid backend "${value}", expected auto, pty or pipe`);
}

function parsePort(value: string): number {
  return parseRange(value, 'port', 0, 65535, DEFAULT_PORT);
}

function parsePositiveInt(value: string, name: string, min: number, max: number): number {
  return parseRange(value, name, min, max, min);
}

function parseRange(value: string | number | undefined, name: string, min: number, max: number, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    usageError(`${name} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function isLoopback(host: string): boolean {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

// 让 AllowedSignal 供未来命令使用，避免 noUnusedLocals 场景下被误删。
export type { AllowedSignal };
export { UsageError };
