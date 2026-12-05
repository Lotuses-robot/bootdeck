import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createServer, type Server, type Socket } from 'node:net';
import { randomBytes } from 'node:crypto';
import type { RunIdentity } from '../config/schema.ts';
import type { Logger } from '../util/log.ts';

export interface ConduitLaunchRequest {
  readonly jobId: string;
  readonly application: string;
  readonly arguments: readonly string[];
  readonly workingDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly identity: RunIdentity;
  readonly detached?: boolean;
}

export interface ConduitIdentity {
  readonly pid: number;
  readonly creationTime: string;
}

export interface ConduitFailure {
  readonly step: string;
  readonly message: string;
}

export type ConduitStartResult =
  | { readonly ok: true; readonly identity: ConduitIdentity; readonly limitFlags: number }
  | { readonly ok: false; readonly failure: ConduitFailure };

export interface ConduitEventHandlers {
  readonly onLines: (stream: 'stdout' | 'stderr', lines: readonly string[]) => void;
  readonly onExit: (code: number | null) => void;
}

export interface ConduitOptions {
  readonly pwshPath: string;
  readonly scriptPath: string;
  readonly logger: Logger;
  readonly startTimeoutMs: number;
  readonly handlers: ConduitEventHandlers;
}

interface WorkerEvent {
  readonly ev?: unknown;
  readonly step?: unknown;
  readonly message?: unknown;
  readonly pid?: unknown;
  readonly creationTime?: unknown;
  readonly code?: unknown;
  readonly limitFlags?: unknown;
  readonly killOnClose?: unknown;
}

const PIPE_SERVER_PREFIX = '\\\\.\\pipe\\';
const MAX_LINE_CHARS = 8192;
const MAX_PARTIAL_BYTES = MAX_LINE_CHARS * 4;
const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const gbkDecoder = new TextDecoder('gbk');

function decodeLine(bytes: Buffer): string {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    return gbkDecoder.decode(bytes);
  }
}

class ByteLineSplitter {
  private readonly emit: (lines: readonly string[]) => void;
  private partial = Buffer.alloc(0);

  constructor(emit: (lines: readonly string[]) => void) {
    this.emit = emit;
  }

  push(chunk: Buffer): void {
    if (chunk.length === 0) {
      return;
    }
    const combined = this.partial.length === 0 ? chunk : Buffer.concat([this.partial, chunk]);
    const lines: string[] = [];
    let start = 0;
    for (let index = 0; index < combined.length; index += 1) {
      if (combined[index] !== 0x0a) {
        continue;
      }
      let end = index;
      if (end > start && combined[end - 1] === 0x0d) {
        end -= 1;
      }
      lines.push(decodeLine(combined.subarray(start, end)).slice(0, MAX_LINE_CHARS));
      start = index + 1;
    }
    this.partial = start === 0 ? Buffer.from(combined) : Buffer.from(combined.subarray(start));
    if (this.partial.length > MAX_PARTIAL_BYTES) {
      lines.push(decodeLine(this.partial).slice(0, MAX_LINE_CHARS));
      this.partial = Buffer.alloc(0);
    }
    if (lines.length > 0) {
      this.emit(lines);
    }
  }

  flush(): void {
    if (this.partial.length === 0) {
      return;
    }
    const text = decodeLine(this.partial).slice(0, MAX_LINE_CHARS);
    this.partial = Buffer.alloc(0);
    this.emit([text]);
  }
}

export class Conduit {
  private readonly options: ConduitOptions;
  private readonly jobId: string;
  private readonly token = randomBytes(8).toString('hex');
  private worker: ChildProcessWithoutNullStreams | null = null;
  private stdoutServer: Server | null = null;
  private stderrServer: Server | null = null;
  private sockets: Socket[] = [];
  private controlBuffer = '';
  private settled = false;
  private childExited = false;
  private stopping = false;
  private exitCode: number | null = null;
  private readonly startPromise: Promise<ConduitStartResult>;
  private resolveStart: ((result: ConduitStartResult) => void) | null = null;
  private readonly exitPromise: Promise<number | null>;
  private resolveExit: ((code: number | null) => void) | null = null;
  private startTimer: NodeJS.Timeout | null = null;

  constructor(jobId: string, options: ConduitOptions) {
    this.jobId = jobId;
    this.options = options;
    this.startPromise = new Promise<ConduitStartResult>((resolve) => {
      this.resolveStart = resolve;
    });
    this.exitPromise = new Promise<number | null>((resolve) => {
      this.resolveExit = resolve;
    });
  }

  get id(): string {
    return this.jobId;
  }

  get hasExited(): boolean {
    return this.childExited;
  }

  get finalExitCode(): number | null {
    return this.exitCode;
  }

  private pipeName(stream: 'stdout' | 'stderr'): string {
    return `${PIPE_SERVER_PREFIX}sc-${this.jobId.replace(/[^A-Za-z0-9_-]/g, '-')}-${this.token}-${stream}`;
  }

  private listen(stream: 'stdout' | 'stderr'): Promise<Server> {
    return new Promise<Server>((resolve, reject) => {
      const splitter = new ByteLineSplitter((lines) => {
        this.options.handlers.onLines(stream, lines);
      });
      const server = createServer((socket) => {
        this.sockets.push(socket);
        socket.on('data', (chunk: Buffer) => {
          splitter.push(chunk);
        });
        socket.on('error', () => {
          return;
        });
        socket.on('close', () => {
          splitter.flush();
        });
      });
      server.on('error', reject);
      server.listen(this.pipeName(stream), () => {
        resolve(server);
      });
    });
  }

  async start(request: ConduitLaunchRequest): Promise<ConduitStartResult> {
    const detached = request.detached === true;
    if (!detached) {
      try {
        this.stdoutServer = await this.listen('stdout');
        this.stderrServer = await this.listen('stderr');
      } catch (error) {
        await this.closeServers();
        return this.fail('pipe-server', error instanceof Error ? error.message : String(error));
      }
    }

    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      this.options.scriptPath,
      '-JobId',
      this.jobId,
      ...(detached
        ? ['-Detached']
        : ['-StdoutPipe', this.pipeName('stdout'), '-StderrPipe', this.pipeName('stderr')]),
      '-Application',
      request.application,
      '-Identity',
      request.identity,
    ];
    if (request.arguments.length > 0) {
      args.push('-ChildArgumentsB64', Buffer.from(quoteArguments(request.arguments), 'utf8').toString('base64'));
    }
    if (request.workingDirectory.length > 0) {
      args.push('-WorkingDirectory', request.workingDirectory);
    }
    if (Object.keys(request.environment).length > 0) {
      args.push('-EnvironmentJson', JSON.stringify(request.environment));
    }

    const worker = spawn(this.options.pwshPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, DOTNET_CLI_UI_LANGUAGE: 'en' },
    });
    this.worker = worker;
    worker.stdout.setEncoding('utf8');
    worker.stderr.setEncoding('utf8');

    this.startTimer = setTimeout(() => {
      if (!this.settled) {
        this.settleFailure('timeout', `管道工作进程在 ${this.options.startTimeoutMs} ms 内没有报告子进程`);
        worker.kill();
      }
    }, this.options.startTimeoutMs);
    this.startTimer.unref();

    worker.stdout.on('data', (chunk: string) => {
      this.controlBuffer += chunk;
      let index = this.controlBuffer.indexOf('\n');
      while (index >= 0) {
        const line = this.controlBuffer.slice(0, index).replace(/\r$/, '');
        this.controlBuffer = this.controlBuffer.slice(index + 1);
        if (line.length > 0) {
          this.handleWorkerLine(line);
        }
        index = this.controlBuffer.indexOf('\n');
      }
    });

    worker.stderr.on('data', (chunk: string) => {
      const text = chunk.trim();
      if (text.length > 0) {
        this.options.logger.warn('Conduit worker stderr', { job: this.jobId, text: text.slice(0, 400) });
      }
    });

    worker.on('error', (error) => {
      if (!this.settled) {
        this.settleFailure('worker', `管道工作进程无法启动：${error.message}`);
      }
    });

    worker.on('exit', (code) => {
      this.finishExit(code);
    });

    return this.startPromise;
  }

  private handleWorkerLine(line: string): void {
    let event: WorkerEvent;
    try {
      event = JSON.parse(line) as WorkerEvent;
    } catch {
      this.options.logger.warn('Conduit worker emitted a non-JSON line', { job: this.jobId, length: line.length });
      return;
    }
    const kind = typeof event.ev === 'string' ? event.ev : '';
    if (kind === 'spawned') {
      const pid = typeof event.pid === 'number' ? event.pid : null;
      const creationTime = typeof event.creationTime === 'string' ? event.creationTime : null;
      if (pid === null || creationTime === null) {
        this.settleFailure('identity', '管道工作进程报告了子进程，但没有给出 pid 或创建时间');
        return;
      }
      this.settleSuccess({ pid, creationTime });
      return;
    }
    if (kind === 'spawnFailed') {
      const step = typeof event.step === 'string' ? event.step : 'launch';
      const message = typeof event.message === 'string' ? event.message : '无法创建子进程';
      this.settleFailure(step, message);
      return;
    }
    if (kind === 'exited') {
      this.exitCode = typeof event.code === 'number' ? event.code : null;
      if (!this.stopping) {
        this.options.handlers.onExit(this.exitCode);
      }
    }
  }

  private settleSuccess(identity: ConduitIdentity): void {
    if (this.settled) {
      return;
    }
    this.settled = true;
    if (this.startTimer !== null) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    this.resolveStart?.({ ok: true, identity, limitFlags: 0 });
    this.resolveStart = null;
  }

  private settleFailure(step: string, message: string): void {
    if (this.settled) {
      return;
    }
    this.settled = true;
    if (this.startTimer !== null) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    this.resolveStart?.({ ok: false, failure: { step, message } });
    this.resolveStart = null;
  }

  private fail(step: string, message: string): ConduitStartResult {
    this.settleFailure(step, message);
    return { ok: false, failure: { step, message } };
  }

  private finishExit(code: number | null): void {
    if (this.childExited) {
      return;
    }
    this.childExited = true;
    if (!this.settled) {
      this.settleFailure('worker', '管道工作进程在子进程创建之前就退出了');
    }
    if (!this.stopping && this.exitCode === null) {
      this.exitCode = code;
      this.options.handlers.onExit(code);
    }
    this.resolveExit?.(this.exitCode);
    this.resolveExit = null;
    void this.closeServers();
  }

  async waitForExit(timeoutMs: number): Promise<boolean> {
    if (this.childExited) {
      return true;
    }
    let timer: NodeJS.Timeout | null = null;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, timeoutMs);
      timer.unref();
    });
    const finished = this.exitPromise.then(() => true);
    const result = await Promise.race([finished, timeout]);
    if (timer !== null) {
      clearTimeout(timer);
    }
    return result;
  }

  async terminate(gracefulWaitMs: number): Promise<void> {
    if (this.childExited) {
      return;
    }
    this.stopping = true;
    const worker = this.worker;
    if (worker === null) {
      return;
    }
    worker.kill('SIGTERM');
    const exited = await this.waitForExit(gracefulWaitMs);
    if (!exited) {
      worker.kill('SIGKILL');
      await this.waitForExit(gracefulWaitMs);
    }
    this.finishExit(worker.exitCode);
  }

  async requestStop(): Promise<void> {
    const worker = this.worker;
    if (worker === null || this.childExited) {
      return;
    }
    try {
      worker.stdin.write('stop\n');
    } catch (error) {
      this.options.logger.warn('Writing to the conduit stdin channel failed', {
        job: this.jobId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private closeServers(): Promise<void> {
    const closing: Promise<void>[] = [];
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets = [];
    for (const server of [this.stdoutServer, this.stderrServer]) {
      if (server === null) {
        continue;
      }
      closing.push(
        new Promise<void>((resolve) => {
          server.close(() => {
            resolve();
          });
        }),
      );
    }
    this.stdoutServer = null;
    this.stderrServer = null;
    return Promise.all(closing).then(() => undefined);
  }

  async dispose(): Promise<void> {
    this.stopping = true;
    if (this.worker !== null && !this.childExited) {
      this.worker.kill('SIGKILL');
    }
    await this.closeServers();
  }
}

function quoteArguments(args: readonly string[]): string {
  return args
    .map((argument) => {
      if (argument.length === 0) {
        return '""';
      }
      if (!/[\s"]/.test(argument)) {
        return argument;
      }
      return `"${argument.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
    })
    .join(' ');
}
