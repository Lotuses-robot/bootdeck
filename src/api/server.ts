import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, normalize, resolve } from 'node:path';
import type { Logger } from '../util/log.ts';
import { RequestError, PortInUseError } from '../util/errors.ts';
import { tokensMatch } from '../util/token.ts';
import type { JsonObject, JsonValue } from '../util/json.ts';import type { ControllerSnapshot, IncrementalFrame, ManagedItemSnapshot, OutputPage, SnapshotView } from '../model/types.ts';
import type { CommandPresentation, ManagementResult } from '../execute/supervisor.ts';
import type { ResolvedCommand } from '../config/managed.ts';

export interface ManagedCreateRequest {
  readonly raw: unknown;
  readonly confirm: boolean;
}

export interface ManagedCreateDecision {
  readonly status: number;
  readonly body: JsonObject;
}

export interface ProcessActionDecision {
  readonly status: number;
  readonly body: JsonObject;
}

export interface ApiServerOptions {
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly logger: Logger;
  readonly publicDir: string;
  readonly snapshot: (view: SnapshotView) => ControllerSnapshot;
  readonly series: (itemId: string) => readonly { t: number; cpuPercent: number | null; memoryBytes: number | null; gap: boolean }[];
  readonly output: (itemId: string, cursor: number) => OutputPage | null;
  readonly enableAutostart: (itemId: string, enabled: boolean, confirm: boolean) => Promise<{ accepted: boolean; detail: string; code?: string }>;
  readonly itemProcessAction: (itemId: string, action: 'start' | 'stop', confirm: boolean) => Promise<ProcessActionDecision>;
  readonly previewManaged: (raw: unknown, mode: 'create' | 'update') => { accepted: boolean; command: CommandPresentation | ResolvedCommand | null; errors: readonly string[] };
  readonly createManaged: (request: ManagedCreateRequest) => Promise<ManagedCreateDecision>;
  readonly updateManaged: (raw: unknown, confirm: boolean) => Promise<ManagedCreateDecision>;
  readonly deleteManaged: (itemId: string, confirm: boolean) => Promise<ManagedCreateDecision>;
  readonly serviceAction: (itemId: string, action: 'start' | 'stop' | 'restart') => Promise<ManagementResult>;
  readonly groupAction: (action: 'start' | 'stop' | 'restart') => Promise<readonly ManagementResult[]>;
  readonly onSubscriberCountChange: (count: number) => void;
  readonly buildIdentifier: string;
}

export interface ApiServer {
  listen(): Promise<{ port: number; host: string }>;
  close(): Promise<void>;
  broadcast(frames: readonly IncrementalFrame[]): void;
  subscriberCount(): number;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
};

const MAX_BODY_BYTES = 65536;
const SSE_KEEPALIVE_MS = 20000;

interface Subscriber {
  readonly response: ServerResponse;
  readonly view: SnapshotView;
}

function readToken(request: IncomingMessage, url: URL): string | null {
  const header = request.headers.authorization;
  if (header !== undefined && header.startsWith('Bearer ')) {
    return header.slice('Bearer '.length).trim();
  }
  const queryToken = url.searchParams.get('token');
  if (queryToken !== null && queryToken.length > 0) {
    return queryToken;
  }
  return null;
}

function sendJson(response: ServerResponse, status: number, body: JsonValue): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload, 'utf8'),
    'cache-control': 'no-store',
  });
  response.end(payload);
}

function sendError(response: ServerResponse, status: number, code: string, message: string): void {
  sendJson(response, status, { error: { code, message } });
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      throw new RequestError(413, 'body_too_large', '请求体超出允许的大小');
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJsonObject(request: IncomingMessage): Promise<Record<string, unknown> | null> {
  const raw = await readBody(request);
  if (raw.trim().length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

function itemToJson(item: ManagedItemSnapshot): JsonObject {
  return JSON.parse(JSON.stringify(item)) as JsonObject;
}

function snapshotToJson(snapshot: ControllerSnapshot, series: (id: string) => readonly unknown[]): JsonObject {
  return {
    generatedAt: snapshot.generatedAt,
    revision: snapshot.revision,
    view: snapshot.view,
    totalItems: snapshot.totalItems,
    health: JSON.parse(JSON.stringify(snapshot.health)) as JsonValue,
    host: JSON.parse(JSON.stringify(snapshot.host)) as JsonValue,
    items: snapshot.items.map((item) => ({ ...itemToJson(item), series: series(item.id) as readonly JsonValue[] })) as readonly JsonValue[],
    ports: JSON.parse(JSON.stringify(snapshot.ports)) as JsonValue,
    anomalies: JSON.parse(JSON.stringify(snapshot.anomalies)) as JsonValue,
    checks: JSON.parse(JSON.stringify(snapshot.checks)) as JsonValue,
  };
}

function parseView(url: URL): SnapshotView {
  const requested = url.searchParams.get('view');
  if (requested === 'all') {
    return 'all';
  }
  return 'notable';
}

export function createApiServer(options: ApiServerOptions): ApiServer {
  const logger = options.logger;
  const subscribers = new Set<Subscriber>();
  const publicRoot = resolve(options.publicDir);

  const notifySubscribers = (): void => {
    options.onSubscriberCountChange(subscribers.size);
  };

  const writeFrame = (subscriber: Subscriber, frame: IncrementalFrame, view: SnapshotView): void => {
    if (subscriber.view !== view) {
      return;
    }
    subscriber.response.write(`event: frame\ndata: ${JSON.stringify(frame)}\n\n`);
  };

  const handleEvents = (request: IncomingMessage, response: ServerResponse, view: SnapshotView): void => {
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    response.write(`retry: 3000\n\n`);
    response.write(
      `event: hello\ndata: ${JSON.stringify({ build: options.buildIdentifier, revision: options.snapshot(view).revision, view })}\n\n`,
    );
    subscribers.add({ response, view });
    notifySubscribers();
    const keepAlive = setInterval(() => {
      response.write(': keepalive\n\n');
    }, SSE_KEEPALIVE_MS);
    keepAlive.unref();
    let closed = false;
    const cleanup = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      clearInterval(keepAlive);
      for (const entry of subscribers) {
        if (entry.response === response) {
          subscribers.delete(entry);
          break;
        }
      }
      notifySubscribers();
    };
    request.on('close', cleanup);
    response.on('close', cleanup);
  };

  const handleStatic = async (pathname: string, response: ServerResponse): Promise<void> => {
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const normalized = normalize(relative);
    const absolute = resolve(publicRoot, normalized);
    if (!absolute.startsWith(publicRoot)) {
      sendError(response, 403, 'forbidden', '路径超出 public 目录范围');
      return;
    }
    let contents: Buffer;
    try {
      contents = await readFile(absolute);
    } catch {
      sendError(response, 404, 'not_found', '找不到静态资源');
      return;
    }
    const type = CONTENT_TYPES[extname(absolute).toLowerCase()] ?? 'application/octet-stream';
    response.writeHead(200, {
      'content-type': type,
      'content-length': contents.length,
      'cache-control': 'no-store',
    });
    response.end(contents);
  };

  const handleRequest = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = new URL(request.url ?? '/', `http://${options.host}:${options.port}`);
    const remote = request.socket.remoteAddress ?? '';
    if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
      sendError(response, 403, 'forbidden_origin', '只接受来自回环地址的请求');
      return;
    }
    const token = readToken(request, url);
    if (token === null || !tokensMatch(token, options.token)) {
      sendError(response, 401, 'unauthorized', '需要有效的 bearer 令牌或 token 查询参数');
      return;
    }

    const pathname = url.pathname;
    const view = parseView(url);

    if (request.method === 'GET' && pathname === '/api/health') {
      sendJson(response, 200, JSON.parse(JSON.stringify(options.snapshot(view).health)) as JsonValue);
      return;
    }

    if (request.method === 'GET' && pathname === '/api/snapshot') {
      sendJson(response, 200, snapshotToJson(options.snapshot(view), (id) => options.series(id)));
      return;
    }

    if (request.method === 'GET' && pathname === '/api/events') {
      handleEvents(request, response, view);
      return;
    }

    const seriesMatch = /^\/api\/items\/([^/]+)\/series$/.exec(pathname);
    if (request.method === 'GET' && seriesMatch !== null) {
      const id = decodeURIComponent(seriesMatch[1] ?? '');
      if (!options.snapshot('all').items.some((item) => item.id === id)) {
        sendError(response, 404, 'not_found', `找不到标识为 ${id} 的条目`);
        return;
      }
      sendJson(response, 200, { id, points: options.series(id) as unknown as readonly JsonValue[] });
      return;
    }

    const outputMatch = /^\/api\/items\/([^/]+)\/output$/.exec(pathname);
    if (request.method === 'GET' && outputMatch !== null) {
      const id = decodeURIComponent(outputMatch[1] ?? '');
      const parsedCursor = Number.parseInt(url.searchParams.get('cursor') ?? '0', 10);
      const cursor = Number.isFinite(parsedCursor) && parsedCursor >= 0 ? parsedCursor : 0;
      const page = options.output(id, cursor);
      if (page === null) {
        sendError(response, 404, 'not_found', `找不到标识为 ${id} 的托管服务`);
        return;
      }
      sendJson(response, 200, JSON.parse(JSON.stringify({ ...page, id })) as JsonValue);
      return;
    }

    const managedPreviewMatch = /^\/api\/managed\/preview$/.exec(pathname);
    if (request.method === 'POST' && managedPreviewMatch !== null) {
      const parsed = await readJsonObject(request);
      if (parsed === null) {
        sendError(response, 400, 'invalid_body', '请求体必须是 JSON 对象');
        return;
      }
      const mode = parsed['mode'] === 'update' ? 'update' : 'create';
      const preview = options.previewManaged(parsed['item'], mode);
      sendJson(response, preview.accepted ? 200 : 422, JSON.parse(JSON.stringify({ ok: preview.accepted, command: preview.command, errors: preview.errors })) as JsonValue);
      return;
    }

    const managedGroupMatch = /^\/api\/managed\/group\/(start|stop|restart)$/.exec(pathname);
    if (request.method === 'POST' && managedGroupMatch !== null) {
      const action = managedGroupMatch[1] === 'start' ? 'start' : managedGroupMatch[1] === 'stop' ? 'stop' : 'restart';
      const results = await options.groupAction(action);
      sendJson(response, 202, JSON.parse(JSON.stringify({ action, results })) as JsonValue);
      return;
    }

    const managedActionMatch = /^\/api\/managed\/([^/]+)\/(start|stop|restart)$/.exec(pathname);
    if (request.method === 'POST' && managedActionMatch !== null) {
      const id = decodeURIComponent(managedActionMatch[1] ?? '');
      const action = managedActionMatch[2] === 'start' ? 'start' : managedActionMatch[2] === 'stop' ? 'stop' : 'restart';
      const result = await options.serviceAction(id, action);
      sendJson(response, result.accepted ? 202 : 409, JSON.parse(JSON.stringify({ receipt: result })) as JsonValue);
      return;
    }

    const managedItemMatch = /^\/api\/managed\/([^/]+)$/.exec(pathname);
    if (managedItemMatch !== null) {
      const id = decodeURIComponent(managedItemMatch[1] ?? '');
      if (request.method === 'DELETE') {
        const parsed = await readJsonObject(request);
        if (parsed === null) {
          sendError(response, 400, 'invalid_body', '请求体必须是 JSON 对象');
          return;
        }
        const decision = await options.deleteManaged(id, parsed['confirm'] === true);
        sendJson(response, decision.status, decision.body);
        return;
      }
      if (request.method === 'PUT') {
        const parsed = await readJsonObject(request);
        if (parsed === null) {
          sendError(response, 400, 'invalid_body', '请求体必须是 JSON 对象');
          return;
        }
        const decision = await options.updateManaged(parsed, parsed['confirm'] === true);
        sendJson(response, decision.status, decision.body);
        return;
      }
    }

    if (request.method === 'POST' && pathname === '/api/managed') {
      const parsed = await readJsonObject(request);
      if (parsed === null) {
        sendError(response, 400, 'invalid_body', '请求体必须是 JSON 对象');
        return;
      }
      const decision = await options.createManaged({ raw: parsed['item'], confirm: parsed['confirm'] === true });
      sendJson(response, decision.status, decision.body);
      return;
    }

    const processMatch = /^\/api\/items\/([^/]+)\/process$/.exec(pathname);
    if (request.method === 'POST' && processMatch !== null) {
      const id = decodeURIComponent(processMatch[1] ?? '');
      const parsed = await readJsonObject(request);
      if (parsed === null) {
        sendError(response, 400, 'invalid_body', '请求体必须是 JSON 对象');
        return;
      }
      const action = parsed['action'];
      if (action !== 'start' && action !== 'stop') {
        sendError(response, 400, 'invalid_action', 'action 必须是 "start" 或 "stop"');
        return;
      }
      const decision = await options.itemProcessAction(id, action, parsed['confirm'] === true);
      sendJson(response, decision.status, decision.body);
      return;
    }

    const actionMatch = /^\/api\/items\/([^/]+)\/autostart$/.exec(pathname);
    if (request.method === 'POST' && actionMatch !== null) {
      const id = decodeURIComponent(actionMatch[1] ?? '');
      const raw = await readBody(request);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        sendError(response, 400, 'invalid_body', '请求体必须是 JSON');
        return;
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        sendError(response, 400, 'invalid_body', '请求体必须是 JSON 对象');
        return;
      }
      const record = parsed as Record<string, unknown>;
      const action = record['action'];
      if (action !== 'enable' && action !== 'disable') {
        sendError(response, 400, 'invalid_action', 'action 必须是 "enable" 或 "disable"');
        return;
      }
      const item = options.snapshot('all').items.find((entry) => entry.id === id);
      if (item === undefined) {
        sendError(response, 404, 'not_found', `找不到标识为 ${id} 的条目`);
        return;
      }
      if (action === 'enable' && !item.capabilities.enable) {
        sendError(response, 409, 'capability_denied', '控制器不能启用这一项');
        return;
      }
      if (action === 'disable' && !item.capabilities.disable) {
        sendError(response, 409, 'capability_denied', '控制器不能停用这一项');
        return;
      }
      const result = await options.enableAutostart(id, action === 'enable', record['confirm'] === true);
      const receipt: JsonObject = {
        id,
        action,
        accepted: result.accepted,
        detail: result.detail,
        at: Date.now(),
        revision: options.snapshot(view).revision,
        code: result.code ?? null,
      };
      sendJson(response, result.accepted ? 202 : 409, { receipt });
      return;
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      await handleStatic(pathname, response);
      return;
    }

    sendError(response, 405, 'method_not_allowed', `路径 ${pathname} 不允许 ${request.method ?? 'unknown'} 方法`);
  };

  const server: Server = createServer((request, response) => {
    handleRequest(request, response).catch((error: unknown) => {
      if (error instanceof RequestError) {
        sendError(response, error.status, error.code, error.message);
        return;
      }
      logger.error('Unhandled API error', { message: error instanceof Error ? error.message : String(error) });
      if (!response.headersSent) {
        sendError(response, 500, 'internal_error', '服务器内部错误');
      } else {
        response.end();
      }
    });
  });

  server.on('clientError', (_error, socket) => {
    socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  });

  return {
    listen: () =>
      new Promise<{ port: number; host: string }>((resolvePromise, rejectPromise) => {
        server.once('error', (error: NodeJS.ErrnoException) => {
          if (error.code === 'EADDRINUSE') {
            rejectPromise(new PortInUseError(options.host, options.port));
            return;
          }
          rejectPromise(error);
        });
        server.listen(options.port, options.host, () => {
          const address = server.address();
          const boundPort = typeof address === 'object' && address !== null ? address.port : options.port;
          logger.info('HTTP API listening', { host: options.host, port: boundPort });
          resolvePromise({ port: boundPort, host: options.host });
        });
      }),
    close: () =>
      new Promise<void>((resolvePromise, rejectPromise) => {
        for (const subscriber of subscribers) {
          subscriber.response.end();
        }
        subscribers.clear();
        notifySubscribers();
        server.close((error) => {
          if (error) {
            rejectPromise(error);
            return;
          }
          resolvePromise();
        });
      }),
    broadcast: (frames: readonly IncrementalFrame[]) => {
      if (subscribers.size === 0) {
        return;
      }
      for (const subscriber of subscribers) {
        for (const frame of frames) {
          writeFrame(subscriber, frame, frame.view);
        }
      }
    },
    subscriberCount: () => subscribers.size,
  };
}
