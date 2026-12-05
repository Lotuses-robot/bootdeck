export class ConfigError extends Error {
  readonly errors: readonly string[];
  constructor(errors: readonly string[], filePath: string) {
    super(
      `配置文件无效：${filePath}\n` +
        errors.map((entry) => `  - ${entry}`).join('\n') +
        `\n原文件未被改动。`,
    );
    this.name = 'ConfigError';
    this.errors = errors;
  }
}

export class HostUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HostUnavailableError';
  }
}

export class PortInUseError extends Error {
  readonly host: string;
  readonly port: number;
  constructor(host: string, port: number) {
    super(
      `启动控制器无法启动：${host}:${port} 已被占用。\n` +
        `可能已有另一个实例在运行。请先停止它再启动第二个，\n` +
        `如果端口被无关程序占用，请修改配置文件中的 settings.apiPort。`,
    );
    this.name = 'PortInUseError';
    this.host = host;
    this.port = port;
  }
}

export class RequestError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
    this.code = code;
  }
}
