import { useEffect, useRef } from 'react';
import { formatBytes, formatClock, formatCpu } from './format';
import type { HostMetric } from './HostSparkline';
import { useHost } from './hooks';
import { CloseButton } from './icons';
import type { ConsoleStore } from './store';

const PAD_LEFT = 64;
const PAD_RIGHT = 14;
const PAD_TOP = 14;
const PAD_BOTTOM = 26;
const Y_TICKS = 4;

interface PlotPoint {
  readonly x: number;
  readonly y: number;
}

function metricLabel(metric: HostMetric): string {
  return metric === 'cpuPercent' ? '关注项合计 CPU' : '关注项合计内存';
}

function spanLabel(first: number | null, last: number | null): string {
  if (first === null || last === null || last <= first) {
    return '暂无足够样本';
  }
  const seconds = Math.max(1, Math.round((last - first) / 1000));
  if (seconds < 60) {
    return `最近 ${seconds} 秒`;
  }
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) {
    return `最近 ${minutes} 分钟`;
  }
  const hours = minutes / 60;
  return `最近 ${hours >= 10 ? hours.toFixed(0) : hours.toFixed(1)} 小时`;
}

export function HostChartModal({
  store,
  metric,
  onClose,
}: {
  readonly store: ConsoleStore;
  readonly metric: HostMetric;
  readonly onClose: () => void;
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const host = useHost(store);
  const series = host.series;
  const first = series.length > 0 ? (series[0]?.t ?? null) : null;
  const last = series.length > 0 ? (series[series.length - 1]?.t ?? null) : null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      return;
    }
    const context = canvas.getContext('2d');
    if (context === null) {
      return;
    }
    let frame = 0;

    const draw = (): void => {
      const rect = canvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);

      const styles = getComputedStyle(canvas);
      const stroke = styles.getPropertyValue('--spark-stroke').trim() || '#5cc8a1';
      const gapColor = styles.getPropertyValue('--spark-gap').trim() || 'rgba(136, 145, 156, 0.55)';
      const textColor = styles.getPropertyValue('--muted').trim() || '#8d97a4';
      const gridColor = styles.getPropertyValue('--border-soft').trim() || '#20252c';

      const plotW = width - PAD_LEFT - PAD_RIGHT;
      const plotH = height - PAD_TOP - PAD_BOTTOM;
      if (plotW <= 4 || plotH <= 4) {
        return;
      }

      const points = store.getHost().series;
      let min = 0;
      let max = 1;
      let any = false;
      let firstValue = true;
      for (const point of points) {
        const value = point.gap ? null : point[metric];
        if (value === null || !Number.isFinite(value)) {
          continue;
        }
        any = true;
        if (metric === 'cpuPercent') {
          max = Math.max(max, value);
        } else if (firstValue) {
          min = value;
          max = value;
          firstValue = false;
        } else {
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
      }

      context.textBaseline = 'middle';
      context.font = '11px "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif';

      if (!any || points.length === 0) {
        context.fillStyle = textColor;
        context.textAlign = 'center';
        context.fillText('还没有样本', width / 2, height / 2);
        return;
      }

      if (metric === 'memoryBytes') {
        const padding = Math.max(1, (max - min) * 0.15);
        min = Math.max(0, min - padding);
        max = max + padding;
        if (max - min < 1) {
          max = min + 1;
        }
      }
      const span = max - min;

      context.textAlign = 'right';
      for (let tick = 0; tick <= Y_TICKS; tick += 1) {
        const value = min + (span * tick) / Y_TICKS;
        const y = PAD_TOP + plotH * (1 - tick / Y_TICKS);
        context.strokeStyle = gridColor;
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(PAD_LEFT, y);
        context.lineTo(width - PAD_RIGHT, y);
        context.stroke();
        context.fillStyle = textColor;
        context.fillText(metric === 'cpuPercent' ? formatCpu(value) : formatBytes(value), PAD_LEFT - 8, y);
      }

      const xAt = (index: number): number => PAD_LEFT + (points.length > 1 ? (plotW * index) / (points.length - 1) : 0);
      const yAt = (value: number): number => PAD_TOP + plotH * (1 - Math.min(1, Math.max(0, (value - min) / span)));

      context.textBaseline = 'alphabetic';
      context.fillStyle = textColor;
      const ticks = points.length > 1 ? [0, Math.floor((points.length - 1) / 2), points.length - 1] : [0];
      ticks.forEach((index, tick) => {
        const point = points[index];
        if (point === undefined) {
          return;
        }
        context.textAlign = tick === 0 ? 'left' : tick === ticks.length - 1 ? 'right' : 'center';
        context.fillText(formatClock(point.t), xAt(index), height - 8);
      });

      const segments: PlotPoint[][] = [];
      const gapColumns: number[] = [];
      let segment: PlotPoint[] = [];
      for (let index = 0; index < points.length; index += 1) {
        const point = points[index];
        if (point === undefined) {
          continue;
        }
        const x = xAt(index);
        const value = point.gap ? null : point[metric];
        if (value === null || !Number.isFinite(value)) {
          if (segment.length > 0) {
            segments.push(segment);
            segment = [];
          }
          if (point.gap) {
            gapColumns.push(x);
          }
          continue;
        }
        segment.push({ x, y: yAt(value) });
      }
      if (segment.length > 0) {
        segments.push(segment);
      }

      context.strokeStyle = stroke;
      context.lineWidth = 1.5;
      context.lineJoin = 'round';
      context.lineCap = 'round';
      for (const piece of segments) {
        if (piece.length === 1) {
          const only = piece[0];
          if (only !== undefined) {
            context.beginPath();
            context.arc(only.x, only.y, 1.5, 0, Math.PI * 2);
            context.fillStyle = stroke;
            context.fill();
          }
          continue;
        }
        context.beginPath();
        piece.forEach((entry, index) => {
          if (index === 0) {
            context.moveTo(entry.x, entry.y);
          } else {
            context.lineTo(entry.x, entry.y);
          }
        });
        context.stroke();
      }

      context.strokeStyle = gapColor;
      context.lineWidth = 1;
      context.setLineDash([3, 3]);
      for (const x of gapColumns) {
        context.beginPath();
        context.moveTo(x, PAD_TOP);
        context.lineTo(x, PAD_TOP + plotH);
        context.stroke();
      }
      context.setLineDash([]);
    };

    const schedule = (): void => {
      if (frame !== 0) {
        return;
      }
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
    };

    draw();
    const unsubscribe = store.subscribeHost(schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(canvas);
    return () => {
      if (frame !== 0) {
        window.cancelAnimationFrame(frame);
      }
      unsubscribe();
      observer.disconnect();
    };
  }, [store, metric]);

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={`${metricLabel(metric)} 趋势`}>
      <div className="chart-modal">
        <header className="chart-head">
          <div>
            <h2>{metricLabel(metric)}</h2>
            <span className="muted small">{spanLabel(first, last)}</span>
          </div>
          <CloseButton label="关闭趋势图" onClick={onClose} />
        </header>
        <canvas ref={canvasRef} className="chart-canvas" aria-label={`${metricLabel(metric)} 趋势图`} />
      </div>
    </div>
  );
}
