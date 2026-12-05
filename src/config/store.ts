import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ConfigError } from '../util/errors.ts';
import type { Logger } from '../util/log.ts';
import { generateApiToken } from '../util/token.ts';
import type { ControllerConfig, ManagedItemDefinition, ProjectDefinition, SettingsDefinition } from './schema.ts';
import { defaultConfig } from './schema.ts';
import { validateConfig } from './validate.ts';

export interface ConfigStoreOptions {
  readonly filePath: string;
  readonly logger: Logger;
}

export interface LoadedConfig {
  readonly config: ControllerConfig;
  readonly created: boolean;
}

async function writeAtomic(filePath: string, contents: string): Promise<void> {
  const directory = dirname(filePath);
  await mkdir(directory, { recursive: true });
  const tempPath = join(directory, `.${Date.now()}-${process.pid}-${Math.random().toString(16).slice(2)}.tmp`);
  await writeFile(tempPath, contents, { encoding: 'utf8' });
  try {
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}

export class ConfigStore {
  readonly filePath: string;
  private readonly logger: Logger;
  private current: ControllerConfig | null;

  constructor(options: ConfigStoreOptions) {
    this.filePath = options.filePath;
    this.logger = options.logger;
    this.current = null;
  }

  get config(): ControllerConfig {
    if (this.current === null) {
      throw new Error('配置尚未加载');
    }
    return this.current;
  }

  async load(): Promise<LoadedConfig> {
    let text: string;
    let existed = true;
    try {
      text = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      existed = false;
      text = '';
    }

    if (!existed) {
      const created = defaultConfig(generateApiToken());
      await writeAtomic(this.filePath, `${JSON.stringify(created, null, 2)}\n`);
      this.current = created;
      this.logger.info('Created new configuration file', { path: this.filePath });
      return { config: created, created: true };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error) {
      throw new ConfigError([`文件不是合法的 JSON：${(error as Error).message}`], this.filePath);
    }

    const result = validateConfig(parsed);
    if (result.config === null) {
      throw new ConfigError(result.errors, this.filePath);
    }
    this.current = result.config;
    this.logger.info('Loaded configuration', { path: this.filePath, managed: result.config.managed.length });
    return { config: result.config, created: false };
  }

  async updateSettings(settings: SettingsDefinition): Promise<ControllerConfig> {
    return this.replace({ ...this.config, settings });
  }

  async updateProjects(projects: readonly ProjectDefinition[]): Promise<ControllerConfig> {
    return this.replace({ ...this.config, projects });
  }

  async updateManaged(managed: readonly ManagedItemDefinition[]): Promise<ControllerConfig> {
    return this.replace({ ...this.config, managed });
  }

  async replace(next: ControllerConfig): Promise<ControllerConfig> {
    const result = validateConfig(JSON.parse(JSON.stringify(next)) as unknown);
    if (result.config === null) {
      throw new ConfigError(result.errors, this.filePath);
    }
    await writeAtomic(this.filePath, `${JSON.stringify(result.config, null, 2)}\n`);
    this.current = result.config;
    return result.config;
  }
}

export function defaultConfigPath(localAppData: string | undefined): string {
  const base = localAppData ?? process.env['LOCALAPPDATA'];
  if (base === undefined || base.length === 0) {
    throw new Error('未设置 LOCALAPPDATA，无法定位配置目录');
  }
  return join(base, 'StartupController', 'config.json');
}
