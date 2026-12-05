import { readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { PortEntry, ProcessTreeEntry } from '../collect/types.ts';
import type { ItemSource, ProcessIdentity } from './types.ts';

export type AttributionKind =
  | 'direct'
  | 'service-host'
  | 'shared-host'
  | 'launcher'
  | 'port-unverified'
  | 'unavailable'
  | 'external'
  | 'none';

export interface Attribution {
  readonly kind: AttributionKind;
  readonly pids: readonly number[];
  readonly detail: string | null;
}

export interface IndexedProcess {
  readonly pid: number;
  readonly parentPid: number | null;
  readonly startedAtTicks: number | null;
  readonly imagePath: string | null;
  readonly normalizedPath: string | null;
  readonly commandText: string | null;
  readonly name: string;
  readonly cpuSeconds: number | null;
  readonly workingSetBytes: number;
}

export interface AttributableProcess {
  readonly pid: number;
  readonly name: string;
  readonly cpuSeconds: number | null;
  readonly workingSetBytes: number;
  readonly startedAtTicks: number | null;
}

export interface LauncherTarget {
  readonly directory: string | null;
  readonly executablePath: string | null;
  readonly scriptPath: string | null;
}

export interface AttributionTarget {
  readonly source: ItemSource;
  readonly processPath: string | null;
  readonly commandLine: string | null;
  readonly launcherTargets: readonly LauncherTarget[];
  readonly servicePid: number | null;
  readonly serviceRunning: boolean;
  readonly serviceImagePath: string | null;
}

export const EMPTY_ATTRIBUTION: Attribution = { kind: 'none', pids: [], detail: null };

export function isEmptyAttribution(attribution: Attribution): boolean {
  return attribution.kind === 'none' || attribution.kind === 'unavailable' || attribution.pids.length === 0;
}

const LAUNCHER_SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set(['.bat', '.cmd', '.ps1', '.vbs']);
const SCRIPT_TARGET_EXTENSIONS: ReadonlySet<string> = new Set([
  '.bat',
  '.cmd',
  '.ps1',
  '.vbs',
  '.vbe',
  '.js',
  '.mjs',
  '.cjs',
  '.py',
  '.pyw',
  '.sh',
]);
const EXECUTABLE_EXTENSIONS: ReadonlySet<string> = new Set(['.exe', '.com']);
const INTERPRETER_IMAGES: ReadonlySet<string> = new Set([
  'node.exe',
  'nodejs.exe',
  'python.exe',
  'pythonw.exe',
  'py.exe',
  'pyw.exe',
  'wsl.exe',
  'wslhost.exe',
  'cmd.exe',
  'pwsh.exe',
  'powershell.exe',
  'wscript.exe',
  'cscript.exe',
  'mshta.exe',
  'java.exe',
  'javaw.exe',
  'dotnet.exe',
  'ruby.exe',
  'perl.exe',
  'php.exe',
  'deno.exe',
  'bun.exe',
  'sh.exe',
  'bash.exe',
]);
const MAX_LAUNCHER_BYTES = 8192;
const MIN_ANCHOR_LENGTH = 6;
const SHARED_HOST_IMAGE = 'svchost.exe';
const SCRIPT_TIE_DETAIL =
  '通过命令行里的脚本路径对应到它，启动脚本本身已不在进程列表中';

export function fileExtension(path: string): string {
  const dot = path.lastIndexOf('.');
  return dot > 0 ? path.slice(dot).toLowerCase() : '';
}

export function baseName(path: string): string {
  const segments = path.split(/[\\/]/);
  return (segments[segments.length - 1] ?? '').toLowerCase();
}

function normalizePath(value: string): string {
  return value.replace(/"/g, '').replace(/\//g, '\\').toLowerCase();
}

function expandEnvironment(text: string): string {
  return text.replace(/%([A-Za-z0-9_()]+)%/g, (whole, name: string) => {
    const value = process.env[name] ?? process.env[name.toUpperCase()];
    return value === undefined ? whole : value;
  });
}

function normalizeImagePath(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  let text = value.trim();
  text = text.replace(/^"+/, '').replace(/"+$/, '').trim();
  if (text.startsWith('\\\\?\\')) {
    text = text.slice(4);
  } else if (text.startsWith('\\??\\')) {
    text = text.slice(4);
  }
  text = text.replace(/\//g, '\\').replace(/\s+$/, '').trim();
  return text.length === 0 ? null : text.toLowerCase();
}

function absoluteImagePath(value: string | null): string | null {
  const normalized = normalizeImagePath(value);
  if (normalized === null) {
    return null;
  }
  if (/^[a-z]:\\/.test(normalized)) {
    return normalized;
  }
  if (normalized.startsWith('\\\\')) {
    return normalized;
  }
  return null;
}

function normalizeCommandText(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const text = value.replace(/"/g, '').replace(/\//g, '\\').replace(/\s+/g, ' ').trim().toLowerCase();
  return text.length === 0 ? null : text;
}

function fileModifiedAt(path: string): number | null {
  try {
    const stat = statSync(path, { throwIfNoEntry: false });
    return stat?.isFile() === true ? stat.mtimeMs : null;
  } catch {
    return null;
  }
}

function insideDirectory(path: string, directory: string): boolean {
  const normalizedPath = normalizePath(path);
  const normalizedDirectory = normalizePath(directory).replace(/\\+$/, '');
  if (normalizedDirectory.length === 0) {
    return false;
  }
  return normalizedPath.startsWith(`${normalizedDirectory}\\`);
}

function systemDirectories(): readonly string[] {
  const directories: string[] = [];
  for (const variable of ['SystemRoot', 'ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)', 'ProgramData']) {
    const value = process.env[variable];
    if (value !== undefined && value.length > 0) {
      directories.push(normalizePath(value).replace(/\\+$/, ''));
    }
  }
  return directories;
}

function isSystemDirectory(directory: string): boolean {
  const normalized = normalizePath(directory).replace(/\\+$/, '');
  return systemDirectories().some((root) => normalized === root || normalized.startsWith(`${root}\\`));
}

function quotedOrTokenPaths(text: string): readonly string[] {
  const found: string[] = [];
  const quoted = /"([^"\r\n]+)"/g;
  let match = quoted.exec(text);
  while (match !== null) {
    const value = match[1];
    if (value !== undefined) {
      found.push(value);
    }
    match = quoted.exec(text);
  }
  for (const token of text.split(/[\s,=()]+/)) {
    const trimmed = token.replace(/^["']|["']$/g, '').replace(/^@/, '');
    if (trimmed.length > 3) {
      found.push(trimmed);
    }
  }
  return found;
}

export function readLauncherTargets(launcherPath: string | null): readonly LauncherTarget[] {
  if (launcherPath === null || !LAUNCHER_SCRIPT_EXTENSIONS.has(fileExtension(launcherPath))) {
    return [];
  }
  if (fileModifiedAt(launcherPath) === null) {
    return [];
  }
  let text: string;
  try {
    text = readFileSync(launcherPath, 'utf8').slice(0, MAX_LAUNCHER_BYTES);
  } catch {
    return [];
  }
  if (text.includes('�')) {
    return [];
  }
  const targets: LauncherTarget[] = [];
  const seen = new Set<string>();
  for (const candidate of quotedOrTokenPaths(text)) {
    const extension = fileExtension(candidate);
    const isScript = LAUNCHER_SCRIPT_EXTENSIONS.has(extension);
    if (!isScript && !EXECUTABLE_EXTENSIONS.has(extension)) {
      continue;
    }
    if (fileModifiedAt(candidate) === null) {
      continue;
    }
    const key = candidate.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    if (isScript) {
      const directory = dirname(candidate);
      targets.push({
        directory: isSystemDirectory(directory) ? null : directory,
        executablePath: null,
        scriptPath: normalizeImagePath(candidate),
      });
    } else {
      targets.push({ directory: null, executablePath: candidate, scriptPath: null });
    }
  }
  return targets;
}

export function buildProcessIndex(
  processes: Iterable<AttributableProcess>,
  tree: readonly ProcessTreeEntry[],
): Map<number, IndexedProcess> {
  const treeByPid = new Map<number, ProcessTreeEntry>();
  for (const entry of tree) {
    treeByPid.set(entry.pid, entry);
  }
  const index = new Map<number, IndexedProcess>();
  for (const process of processes) {
    const treeEntry = treeByPid.get(process.pid);
    const imagePath = treeEntry?.imagePath ?? null;
    index.set(process.pid, {
      pid: process.pid,
      parentPid: treeEntry?.parentPid ?? null,
      startedAtTicks: process.startedAtTicks ?? treeEntry?.startedAtTicks ?? null,
      imagePath,
      normalizedPath: absoluteImagePath(imagePath),
      commandText: normalizeCommandText(treeEntry?.commandLine ?? null),
      name: process.name,
      cpuSeconds: process.cpuSeconds,
      workingSetBytes: process.workingSetBytes,
    });
  }
  return index;
}

export function buildPortOwners(ports: readonly PortEntry[]): Map<number, readonly number[]> {
  const owners = new Map<number, number[]>();
  for (const port of ports) {
    const bucket = owners.get(port.port);
    if (bucket === undefined) {
      owners.set(port.port, [port.pid]);
    } else if (!bucket.includes(port.pid)) {
      bucket.push(port.pid);
    }
  }
  return owners;
}

function childrenIndex(index: ReadonlyMap<number, ParentedProcess>): Map<number, readonly number[]> {
  const children = new Map<number, number[]>();
  for (const process of index.values()) {
    const parent = process.parentPid;
    if (parent === null) {
      continue;
    }
    const bucket = children.get(parent);
    if (bucket === undefined) {
      children.set(parent, [process.pid]);
    } else {
      bucket.push(process.pid);
    }
  }
  return children;
}

interface ParentedProcess {
  readonly pid: number;
  readonly parentPid: number | null;
}

function descendantsOf(roots: readonly number[], index: ReadonlyMap<number, ParentedProcess>): number[] {
  const children = childrenIndex(index);
  const visited = new Set<number>();
  const queue = [...roots];
  while (queue.length > 0) {
    const pid = queue.pop();
    if (pid === undefined || visited.has(pid) || !index.has(pid)) {
      continue;
    }
    visited.add(pid);
    for (const child of children.get(pid) ?? []) {
      queue.push(child);
    }
  }
  return [...visited];
}

function imageFile(imageOrCommand: string | null): string | null {
  if (imageOrCommand === null) {
    return null;
  }
  const lastSegment = baseName(imageOrCommand);
  const withoutArguments = lastSegment.split(/\s+/)[0] ?? '';
  const file = withoutArguments.replace(/"+$/, '');
  return file.length === 0 ? null : file;
}

function imageStem(path: string | null): string | null {
  const file = imageFile(path);
  if (file === null) {
    return null;
  }
  const dot = file.lastIndexOf('.');
  const stem = dot > 0 ? file.slice(0, dot) : file;
  return stem.length === 0 ? null : stem;
}

interface TargetIdentity {
  readonly imagePath: string | null;
  readonly stem: string | null;
  readonly interpreter: boolean;
  readonly script: boolean;
  readonly tieText: string | null;
}

function longestScriptPathInCommand(commandLine: string | null): string | null {
  const commandText = normalizeCommandText(commandLine);
  if (commandText === null) {
    return null;
  }
  let longest: string | null = null;
  for (const token of commandText.split(/\s+/)) {
    const candidate = normalizeImagePath(token);
    if (candidate === null || absoluteImagePath(candidate) === null) {
      continue;
    }
    if (!SCRIPT_TARGET_EXTENSIONS.has(fileExtension(candidate))) {
      continue;
    }
    if (longest === null || candidate.length > longest.length) {
      longest = candidate;
    }
  }
  return longest;
}

function commandArguments(commandLine: string | null, executableText: string | null): string | null {
  const commandText = normalizeCommandText(commandLine);
  if (commandText === null || executableText === null) {
    return null;
  }
  const rest = commandText.startsWith(executableText)
    ? commandText.slice(executableText.length).trim()
    : commandText.slice(Math.max(0, commandText.indexOf(' '))).trim();
  return rest.length >= MIN_ANCHOR_LENGTH ? rest : null;
}

function targetIdentity(target: AttributionTarget): TargetIdentity {
  const processPath = target.processPath === null ? null : expandEnvironment(target.processPath);
  const commandLine = target.commandLine === null ? null : expandEnvironment(target.commandLine);
  const fileName = imageFile(processPath);
  const script = fileName !== null && SCRIPT_TARGET_EXTENSIONS.has(fileExtension(fileName));
  const interpreter = fileName !== null && INTERPRETER_IMAGES.has(fileName);
  const imagePath = absoluteImagePath(processPath);
  const tieText = script
    ? imagePath
    : (longestScriptPathInCommand(commandLine) ?? commandArguments(commandLine, normalizeCommandText(processPath)));
  return {
    imagePath,
    stem: imageStem(processPath),
    interpreter,
    script,
    tieText,
  };
}

type MatchBasis = 'path' | 'command' | 'name';

function processStem(process: IndexedProcess): string {
  const image = process.normalizedPath ?? process.imagePath;
  const stem = image === null ? null : imageStem(image);
  return stem ?? process.name.toLowerCase();
}

function matchBasis(identity: TargetIdentity, process: IndexedProcess): MatchBasis | null {
  const commandText = process.commandText;
  const tie = identity.tieText;
  const tied = tie !== null && commandText !== null && commandText.includes(tie);

  if (identity.script) {
    return tied ? 'command' : null;
  }
  if (identity.imagePath !== null && process.normalizedPath === identity.imagePath) {
    return identity.interpreter && !tied ? null : 'path';
  }
  if (identity.stem !== null && processStem(process) === identity.stem && tied) {
    return 'command';
  }
  if (identity.imagePath === null && process.normalizedPath === null && identity.stem !== null) {
    if (processStem(process) === identity.stem) {
      return 'name';
    }
  }
  return null;
}

interface DirectMatches {
  readonly pids: readonly number[];
  readonly detail: string | null;
  readonly verified: boolean;
}

function directMatches(identity: TargetIdentity, index: ReadonlyMap<number, IndexedProcess>): DirectMatches {
  const pids: number[] = [];
  let nameOnly = false;
  let commandOnly = false;
  for (const process of index.values()) {
    const basis = matchBasis(identity, process);
    if (basis === null) {
      continue;
    }
    if (basis === 'name') {
      nameOnly = true;
    } else if (basis === 'command') {
      commandOnly = true;
    }
    pids.push(process.pid);
  }
  if (pids.length === 0 || (!nameOnly && !commandOnly)) {
    return { pids, detail: null, verified: true };
  }
  const detail = nameOnly
    ? '仅凭程序文件名判断，双方都没有可用的完整路径'
    : '按匹配的命令行判断，程序映像无法解析到声明的路径';
  return { pids, detail, verified: false };
}

function rootsOf(pids: readonly number[], index: ReadonlyMap<number, IndexedProcess>): number[] {
  const members = new Set(pids);
  const roots: number[] = [];
  for (const pid of members) {
    const parent = index.get(pid)?.parentPid ?? null;
    if (parent === null || !members.has(parent)) {
      roots.push(pid);
    }
  }
  return roots;
}

function independentTrees(pids: readonly number[], index: ReadonlyMap<number, IndexedProcess>): number {
  const parentsKnown = pids.some((pid) => (index.get(pid)?.parentPid ?? null) !== null);
  if (!parentsKnown) {
    return 1;
  }
  return rootsOf(pids, index).length;
}

function launcherRoots(targets: readonly LauncherTarget[], index: ReadonlyMap<number, IndexedProcess>): number[] {
  if (targets.length === 0) {
    return [];
  }
  const roots: number[] = [];
  for (const process of index.values()) {
    const image = process.imagePath;
    const commandText = process.commandText;
    for (const target of targets) {
      if (target.scriptPath !== null && commandText !== null && commandText.includes(target.scriptPath)) {
        roots.push(process.pid);
        break;
      }
      if (image === null) {
        continue;
      }
      if (target.executablePath !== null && normalizePath(image) === normalizePath(target.executablePath)) {
        roots.push(process.pid);
        break;
      }
      if (target.directory !== null && insideDirectory(image, target.directory)) {
        roots.push(process.pid);
        break;
      }
    }
  }
  return roots;
}

function isSharedHost(imagePath: string | null): boolean {
  return imageFile(imagePath) === SHARED_HOST_IMAGE;
}

function attributeService(target: AttributionTarget, index: ReadonlyMap<number, IndexedProcess>): Attribution {
  const shared = isSharedHost(target.serviceImagePath);
  const hostPid = target.servicePid;
  if (hostPid !== null && hostPid > 0) {
    const host = index.get(hostPid);
    if (host !== undefined) {
      return shared
        ? {
            kind: 'shared-host',
            pids: [hostPid],
            detail: `与其他服务共用系统进程 ${hostPid}，资源数值也包含它承载的其他服务`,
          }
        : { kind: 'service-host', pids: [hostPid], detail: null };
    }
    if (target.serviceRunning && !shared) {
      return {
        kind: 'unavailable',
        pids: [],
        detail: `系统说服务正在运行，但它的宿主进程 ${hostPid} 不在进程列表里`,
      };
    }
  }
  if (shared) {
    return {
      kind: 'shared-host',
      pids: [],
      detail: '服务运行在共用的 svchost 宿主里，该进程在进程列表中不可见',
    };
  }
  if (!target.serviceRunning) {
    return EMPTY_ATTRIBUTION;
  }
  const matches = directMatches(targetIdentity(target), index);
  const trees = independentTrees(matches.pids, index);
  if (trees > 1) {
    return {
      kind: 'unavailable',
      pids: [],
      detail: `未确认：有 ${trees} 组互不相干的进程树共用该服务的映像路径，单个服务实例不可能同时拥有它们`,
    };
  }
  if (matches.pids.length === 1 && matches.verified) {
    return { kind: 'service-host', pids: [...matches.pids], detail: null };
  }
  if (matches.pids.length === 1) {
    return { kind: 'unavailable', pids: [], detail: matches.detail };
  }
  return {
    kind: 'unavailable',
    pids: [],
    detail: '系统说服务正在运行，但它的宿主进程在进程列表中不可见',
  };
}

export function attributeProcesses(
  target: AttributionTarget,
  index: ReadonlyMap<number, IndexedProcess>,
): Attribution {
  if (target.source === 'auto-service') {
    return attributeService(target, index);
  }

  const identity = targetIdentity(target);
  const matches = directMatches(identity, index);
  if (matches.pids.length > 0) {
    const trees = independentTrees(matches.pids, index);
    if (trees > 1) {
      return {
        kind: 'none',
        pids: [],
        detail: `未确认：有 ${trees} 组互不相干的进程树带有这一条目的身份，因此不把任何一组认定为它的进程`,
      };
    }
  }

  const roots = launcherRoots(target.launcherTargets, index);
  const launched = descendantsOf(roots, index);
  if (launched.length > 0) {
    return { kind: 'launcher', pids: launched, detail: null };
  }

  if (matches.pids.length > 0) {
    if (identity.script) {
      return { kind: 'launcher', pids: descendantsOf(rootsOf(matches.pids, index), index), detail: SCRIPT_TIE_DETAIL };
    }
    if (matches.verified) {
      return { kind: 'direct', pids: [...matches.pids], detail: null };
    }
    return { kind: 'unavailable', pids: [], detail: matches.detail };
  }

  return EMPTY_ATTRIBUTION;
}

export function attributeSupervised(
  identity: ProcessIdentity | null,
  index: ReadonlyMap<number, IndexedProcess>,
): Attribution {
  if (identity === null) {
    return EMPTY_ATTRIBUTION;
  }
  const root = index.get(identity.pid);
  if (root === undefined) {
    return {
      kind: 'unavailable',
      pids: [],
      detail: `受监督的子进程 ${identity.pid} 不在当前进程采样中`,
    };
  }
  if (identity.startedAtTicks <= 0) {
    return {
      kind: 'unavailable',
      pids: [],
      detail: `进程 ${identity.pid} 没有记录启动时间，无法确认受监督的子进程`,
    };
  }
  if (root.startedAtTicks === null || root.startedAtTicks !== identity.startedAtTicks) {
    return {
      kind: 'unavailable',
      pids: [],
      detail: `进程 ${identity.pid} 的启动时间已与受监督子进程记录的不一致`,
    };
  }
  return { kind: 'direct', pids: descendantsOf([identity.pid], index), detail: null };
}

export interface InstanceScanEntry {
  readonly pid: number;
  readonly parentPid: number | null;
  readonly imagePath: string | null;
  readonly commandLine: string | null;
}

export interface DeclaredInstanceMatch {
  readonly pids: readonly number[];
  readonly roots: readonly number[];
  readonly scriptPath: string | null;
}

function absoluteScriptArgument(args: readonly string[]): string | null {
  let longest: string | null = null;
  for (const argument of args) {
    const trimmed = argument.trim();
    if (!/^[A-Za-z]:\\/.test(trimmed) && !trimmed.startsWith('\\\\')) {
      continue;
    }
    if (!SCRIPT_TARGET_EXTENSIONS.has(fileExtension(trimmed))) {
      continue;
    }
    const normalized = normalizeImagePath(trimmed);
    if (normalized === null) {
      continue;
    }
    if (longest === null || normalized.length > longest.length) {
      longest = normalized;
    }
  }
  return longest;
}

export function declaredScriptPath(executablePath: string, args: readonly string[]): string | null {
  const extension = fileExtension(executablePath);
  if (extension.length > 0 && SCRIPT_TARGET_EXTENSIONS.has(extension)) {
    return normalizeImagePath(executablePath);
  }
  const fileName = imageFile(executablePath);
  if (fileName !== null && INTERPRETER_IMAGES.has(fileName)) {
    return absoluteScriptArgument(args);
  }
  return null;
}

export function scanDeclaredInstances(
  executablePath: string,
  args: readonly string[],
  processes: Iterable<InstanceScanEntry>,
): DeclaredInstanceMatch {
  const scriptPath = declaredScriptPath(executablePath, args);
  const imagePath = absoluteImagePath(executablePath);
  const byPid = new Map<number, ParentedProcess>();
  const normalized = new Map<number, { readonly image: string | null; readonly command: string | null }>();
  for (const process of processes) {
    byPid.set(process.pid, { pid: process.pid, parentPid: process.parentPid });
    normalized.set(process.pid, {
      image: absoluteImagePath(process.imagePath),
      command: normalizeCommandText(process.commandLine),
    });
  }
  const roots: number[] = [];
  for (const [pid, entry] of normalized) {
    if (scriptPath !== null) {
      if (entry.image === scriptPath || (entry.command !== null && entry.command.includes(scriptPath))) {
        roots.push(pid);
      }
      continue;
    }
    if (imagePath !== null && entry.image === imagePath) {
      roots.push(pid);
    }
  }
  const pids = scriptPath === null ? roots : descendantsOf(roots, byPid);
  return { pids, roots, scriptPath };
}

export function instanceEntriesFromIndex(index: ReadonlyMap<number, IndexedProcess>): InstanceScanEntry[] {
  const entries: InstanceScanEntry[] = [];
  for (const process of index.values()) {
    entries.push({
      pid: process.pid,
      parentPid: process.parentPid,
      imagePath: process.imagePath,
      commandLine: process.commandText,
    });
  }
  return entries;
}

export function instanceEntriesFromTree(tree: readonly ProcessTreeEntry[]): InstanceScanEntry[] {
  const entries: InstanceScanEntry[] = [];
  for (const process of tree) {
    entries.push({
      pid: process.pid,
      parentPid: process.parentPid,
      imagePath: process.imagePath,
      commandLine: process.commandLine,
    });
  }
  return entries;
}
