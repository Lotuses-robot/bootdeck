import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface BootInstallRecord {
  readonly installId: string;
  readonly taskPath: string;
  readonly taskName: string;
  readonly taskXmlHash: string;
  readonly controllerPath: string;
  readonly registeredAt: string;
  readonly registeredBy: string;
  readonly elevated: boolean;
  readonly launchExecutable?: string;
  readonly launchArguments?: string;
}

interface BootRecordFile {
  readonly schemaVersion: number;
  readonly install: BootInstallRecord;
}

const RECORD_SCHEMA_VERSION = 1;

export function defaultBootRecordPath(localAppData: string | undefined): string {
  const base = localAppData ?? process.env['LOCALAPPDATA'];
  if (base === undefined || base.length === 0) {
    throw new Error('未设置 LOCALAPPDATA，无法定位开机任务记录目录');
  }
  return join(base, 'StartupController', 'boot-task.json');
}

function isRecord(value: unknown): value is BootInstallRecord {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record['installId'] === 'string' &&
    typeof record['taskPath'] === 'string' &&
    typeof record['taskName'] === 'string' &&
    typeof record['taskXmlHash'] === 'string' &&
    typeof record['controllerPath'] === 'string' &&
    typeof record['registeredAt'] === 'string'
  );
}

export async function readBootRecord(filePath: string): Promise<BootInstallRecord | null> {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const install = (parsed as Record<string, unknown>)['install'];
  return isRecord(install) ? install : null;
}

export async function writeBootRecord(filePath: string, record: BootInstallRecord): Promise<void> {
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true });
  const body: BootRecordFile = { schemaVersion: RECORD_SCHEMA_VERSION, install: record };
  const temporary = join(directory, `.boot-task-${Date.now()}-${process.pid}.tmp`);
  await writeFile(temporary, `${JSON.stringify(body, null, 2)}\n`, { encoding: 'utf8' });
  try {
    await rename(temporary, filePath);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
