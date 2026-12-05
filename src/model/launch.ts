import { extname, isAbsolute } from 'node:path';

export const ADOPTED_START_EXTENSIONS: ReadonlySet<string> = new Set(['.exe', '.com', '.bat', '.cmd']);

export interface AdoptedStartSupport {
  readonly supported: boolean;
  readonly reason: string | null;
}

export function adoptedStartSupport(executablePath: string | null, executableResolved: boolean): AdoptedStartSupport {
  if (executablePath === null || executablePath.length === 0 || !executableResolved) {
    return { supported: false, reason: '没有找到可直接启动的可执行文件' };
  }
  if (!isAbsolute(executablePath)) {
    return { supported: false, reason: '可执行文件不是绝对路径，无法从这里启动' };
  }
  if (!ADOPTED_START_EXTENSIONS.has(extname(executablePath).toLowerCase())) {
    return { supported: false, reason: '这种命令类型不能由控制器直接启动' };
  }
  return { supported: true, reason: null };
}
