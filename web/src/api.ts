import type {
  ActionName,
  AutostartToggle,
  DecisionBody,
  ManagedDraft,
  ManagementResult,
  OutputPage,
  Receipt,
  ResolvedCommand,
  SnapshotResponse,
  SnapshotView,
} from './types';

const TOKEN_KEY = 'sc.token';

export function readStoredToken(): string | null {
  const url = new URL(window.location.href);
  const fromQuery = url.searchParams.get('token');
  if (fromQuery !== null && fromQuery.length > 0) {
    window.localStorage.setItem(TOKEN_KEY, fromQuery);
    url.searchParams.delete('token');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    return fromQuery;
  }
  return window.localStorage.getItem(TOKEN_KEY);
}

interface Failure {
  readonly kind: 'error';
  readonly status: number;
  readonly code: string | null;
  readonly message: string;
}

export type CallResult<T> = { readonly kind: 'ok'; readonly status: number; readonly body: T } | Failure;

function failure(status: number, code: string | null, message: string): Failure {
  return { kind: 'error', status, code, message };
}

async function call<T>(path: string, token: string, init?: RequestInit): Promise<CallResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
    });
  } catch (error) {
    return failure(0, 'network_error', error instanceof Error ? error.message : String(error));
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (body !== null && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    const error = record['error'];
    if (error !== null && typeof error === 'object') {
      const detail = error as Record<string, unknown>;
      const message = typeof detail['message'] === 'string' ? detail['message'] : `HTTP ${response.status}`;
      const code = typeof detail['code'] === 'string' ? detail['code'] : null;
      return failure(response.status, code, message);
    }
  }
  return { kind: 'ok', status: response.status, body: body as T };
}

export async function fetchSnapshot(token: string, view: SnapshotView): Promise<SnapshotResponse> {
  const result = await call<SnapshotResponse>(`/api/snapshot?view=${view}`, token);
  if (result.kind === 'error' || result.status !== 200) {
    const detail = result.kind === 'error' ? result.message : `HTTP ${result.status}`;
    throw new Error(`快照请求失败：${detail}`);
  }
  return result.body;
}

export interface OperationResult {
  readonly receipt: Receipt | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly status: number;
}

export async function postAutostart(
  token: string,
  itemId: string,
  action: AutostartToggle,
  confirm: boolean,
): Promise<OperationResult> {
  const result = await call<{ receipt?: Receipt }>(`/api/items/${encodeURIComponent(itemId)}/autostart`, token, {
    method: 'POST',
    body: JSON.stringify({ action, confirm }),
  });
  if (result.kind === 'error') {
    return { receipt: null, errorCode: result.code, errorMessage: result.message, status: result.status };
  }
  const receipt = result.body?.receipt ?? null;
  if (receipt !== null) {
    return { receipt, errorCode: null, errorMessage: null, status: result.status };
  }
  return { receipt: null, errorCode: 'unexpected_response', errorMessage: `HTTP ${result.status}`, status: result.status };
}

export interface ManagementCall {
  readonly result: ManagementResult | null;
  readonly errorMessage: string | null;
  readonly status: number;
}

function toManagementCall(result: CallResult<{ receipt?: ManagementResult }>): ManagementCall {
  if (result.kind === 'error') {
    return { result: null, errorMessage: result.message, status: result.status };
  }
  return { result: result.body?.receipt ?? null, errorMessage: null, status: result.status };
}

export async function postManagedAction(
  token: string,
  itemId: string,
  action: ActionName,
): Promise<ManagementCall> {
  const result = await call<{ receipt?: ManagementResult }>(
    `/api/managed/${encodeURIComponent(itemId)}/${action}`,
    token,
    { method: 'POST' },
  );
  return toManagementCall(result);
}

export async function fetchOutput(token: string, itemId: string, cursor: number): Promise<OutputPage | null> {
  const result = await call<OutputPage>(
    `/api/items/${encodeURIComponent(itemId)}/output?cursor=${cursor}`,
    token,
  );
  if (result.kind === 'error' || result.status !== 200) {
    return null;
  }
  return result.body;
}

export interface Decision {
  readonly status: number;
  readonly body: DecisionBody | null;
  readonly errorMessage: string | null;
}

export async function previewManaged(
  token: string,
  draft: ManagedDraft,
  mode: 'create' | 'update',
): Promise<{ readonly command: ResolvedCommand | null; readonly errors: readonly string[]; readonly status: number }> {
  const result = await call<{ command?: ResolvedCommand | null; errors?: readonly string[] }>(
    '/api/managed/preview',
    token,
    { method: 'POST', body: JSON.stringify({ item: draft, mode }) },
  );
  if (result.kind === 'error') {
    return { command: null, errors: [result.message], status: result.status };
  }
  return { command: result.body?.command ?? null, errors: result.body?.errors ?? [], status: result.status };
}

export async function createManaged(token: string, draft: ManagedDraft, confirm: boolean): Promise<Decision> {
  const result = await call<DecisionBody>('/api/managed', token, {
    method: 'POST',
    body: JSON.stringify(confirm ? { item: draft, confirm: true } : { item: draft }),
  });
  if (result.kind === 'error') {
    return { status: result.status, body: null, errorMessage: result.message };
  }
  return { status: result.status, body: result.body, errorMessage: null };
}

export async function updateManaged(token: string, draft: ManagedDraft, confirm: boolean): Promise<Decision> {
  const result = await call<DecisionBody>(`/api/managed/${encodeURIComponent(draft.id)}`, token, {
    method: 'PUT',
    body: JSON.stringify(confirm ? { ...draft, confirm: true } : { ...draft }),
  });
  if (result.kind === 'error') {
    return { status: result.status, body: null, errorMessage: result.message };
  }
  return { status: result.status, body: result.body, errorMessage: null };
}

export interface ItemProcessResult {
  readonly accepted: boolean;
  readonly code: string | null;
  readonly detail: string;
  readonly pids: readonly number[];
}

export interface ItemProcessDecision {
  readonly status: number;
  readonly result: ItemProcessResult | null;
  readonly confirmationRequired: boolean;
  readonly pids: readonly number[];
  readonly errors: readonly string[];
  readonly errorMessage: string | null;
}

export async function postItemProcess(
  token: string,
  itemId: string,
  action: 'start' | 'stop',
  confirm: boolean,
): Promise<ItemProcessDecision> {
  const result = await call<{
    result?: ItemProcessResult;
    confirmationRequired?: boolean;
    pids?: readonly number[];
    errors?: readonly string[];
  }>(`/api/items/${encodeURIComponent(itemId)}/process`, token, {
    method: 'POST',
    body: JSON.stringify(confirm ? { action, confirm: true } : { action }),
  });
  if (result.kind === 'error') {
    return {
      status: result.status,
      result: null,
      confirmationRequired: false,
      pids: [],
      errors: [],
      errorMessage: result.message,
    };
  }
  return {
    status: result.status,
    result: result.body?.result ?? null,
    confirmationRequired: result.body?.confirmationRequired === true,
    pids: result.body?.pids ?? [],
    errors: result.body?.errors ?? [],
    errorMessage: null,
  };
}

export async function deleteManaged(token: string, itemId: string, confirm: boolean): Promise<Decision> {
  const result = await call<DecisionBody>(`/api/managed/${encodeURIComponent(itemId)}`, token, {
    method: 'DELETE',
    body: JSON.stringify(confirm ? { confirm: true } : {}),
  });
  if (result.kind === 'error') {
    return { status: result.status, body: null, errorMessage: result.message };
  }
  return { status: result.status, body: result.body, errorMessage: null };
}
