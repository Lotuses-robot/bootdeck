import { useEffect, useRef } from 'react';
import type { ConsoleStore } from './store';

export type HostMetric = 'cpuPercent' | 'memoryBytes';

const PAD_X = 1;
const PAD_Y = 4;

interface PlotPoint {
  readonly x: number;
  readonly y: number;
}

export function HostSparkline({ store, metric }: { readonly store: ConsoleStore; readonly metric: HostMetric }): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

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

      const allPoints = store.getHost().series;
      const columns = Math.max(2, width - PAD_X * 2);
      const points = allPoints.length > columns ? allPoints.slice(allPoints.length - columns) : allPoints;
      let min = 0;
      let max = 1;
      let any = false;
      let first = true;
      for (const point of points) {
        const value = point.gap ? null : point[metric];
        if (value === null || !Number.isFinite(value)) {
          continue;
        }
        any = true;
        if (metric === 'cpuPercent') {
          max = Math.max(max, value);
        } else if (first) {
          min = value;
          max = value;
          first = false;
        } else {
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
      }
      if (!any) {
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

      const styles = getComputedStyle(canvas);
      const stroke = styles.getPropertyValue('--spark-stroke').trim() || '#5cc8a1';
      const gapColor = styles.getPropertyValue('--spark-gap').trim() || 'rgba(136, 145, 156, 0.55)';
      const plot = height - PAD_Y * 2;
      const step = (width - PAD_X * 2) / (columns - 1);
      const yAt = (value: number): number => PAD_Y + plot * (1 - Math.min(1, Math.max(0, (value - min) / (max - min))));

      const segments: PlotPoint[][] = [];
      let segment: PlotPoint[] = [];
      for (let index = 0; index < points.length; index += 1) {
        const point = points[index];
        if (point === undefined) {
          continue;
        }
        const x = PAD_X + step * index;
        const value = point.gap ? null : point[metric];
        if (value === null || !Number.isFinite(value)) {
          if (segment.length > 0) {
            segments.push(segment);
            segment = [];
          }
          if (point.gap) {
            context.save();
            context.strokeStyle = gapColor;
            context.lineWidth = 1;
            context.setLineDash([2, 2]);
            context.beginPath();
            context.moveTo(x, PAD_Y);
            context.lineTo(x, height - PAD_Y);
            context.stroke();
            context.restore();
          }
          continue;
        }
        segment.push({ x, y: yAt(value) });
      }
      if (segment.length > 0) {
        segments.push(segment);
      }

      context.strokeStyle = stroke;
      context.lineWidth = 1.25;
      context.lineJoin = 'round';
      context.lineCap = 'round';
      for (const piece of segments) {
        if (piece.length === 1) {
          const only = piece[0];
          if (only !== undefined) {
            context.beginPath();
            context.arc(only.x, only.y, 1, 0, Math.PI * 2);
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

  return <canvas ref={canvasRef} className="card-spark" aria-hidden="true" />;
}
