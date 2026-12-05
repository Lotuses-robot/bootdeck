const DOTNET_EPOCH_MS = 62135596800000;

function pad(value: number): string {
  return value.toString().padStart(2, '0');
}

export function formatClock(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(timestamp)) {
    return '—';
  }
  const date = new Date(timestamp);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatDateTime(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(timestamp)) {
    return '—';
  }
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatProcessStart(ticks: number | null): string {
  if (ticks === null || ticks <= 0) {
    return '未知';
  }
  const ms = ticks / 10000 - DOTNET_EPOCH_MS;
  if (!Number.isFinite(ms) || ms <= 0) {
    return '未知';
  }
  return formatDateTime(ms);
}

export function formatRelative(timestamp: number | null, now: number): string {
  if (timestamp === null || !Number.isFinite(timestamp)) {
    return '从未';
  }
  const deltaSeconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (deltaSeconds < 2) {
    return '刚刚';
  }
  if (deltaSeconds < 60) {
    return `${deltaSeconds} 秒前`;
  }
  const minutes = Math.floor(deltaSeconds / 60);
  if (minutes < 60) {
    return `${minutes} 分钟前`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${hours} 小时前`;
  }
  return `${Math.floor(hours / 24)} 天前`;
}

export function formatCpu(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  if (value >= 100) {
    return `${value.toFixed(0)}%`;
  }
  if (value >= 10) {
    return `${value.toFixed(1)}%`;
  }
  if (value >= 0.1) {
    return `${value.toFixed(2)}%`;
  }
  return value > 0 ? `${value.toFixed(3)}%` : '0%';
}

export function formatBytes(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value < 0) {
    return '—';
  }
  if (value === 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let scaled = value;
  let unit = 0;
  while (scaled >= 1024 && unit < units.length - 1) {
    scaled /= 1024;
    unit += 1;
  }
  const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  return `${scaled.toFixed(digits)} ${units[unit]}`;
}
