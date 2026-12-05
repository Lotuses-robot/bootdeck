import { useEffect, useRef } from 'react';
import type { ConsoleStore } from './store';
import type { SamplePoint } from './types';

const PAD_X = 1;
const PAD_Y = 3;
const MIN_SCALE = 1;
const MAX_KEPT_POINTS = 2048;

export interface SparklineProps {
  readonly store: ConsoleStore;
  readonly itemId: string;
}

interface Geometry {
  readonly width: number;
  readonly height: number;
  readonly columns: number;
  readonly step: number;
}

function valueOf(point: SamplePoint): number | null {
  return point.gap ? null : point.cpuPercent;
}

function cssColor(element: HTMLElement, variable: string, fallback: string): string {
  const value = getComputedStyle(element).getPropertyValue(variable).trim();
  return value.length > 0 ? value : fallback;
}

export function Sparkline({ store, itemId }: SparklineProps): React.JSX.Element {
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

    const points: SamplePoint[] = [...store.getSeries(itemId)];
    let geometry: Geometry | null = null;
    let scale = MIN_SCALE;
    let stroke = '#5cc8a1';
    let gapColor = 'rgba(139, 146, 156, 0.55)';

    const computeGeometry = (): Geometry => {
      const rect = canvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
      const width = Math.max(1, Math.round(rect.width));
      const height = Math.max(1, Math.round(rect.height));
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      stroke = cssColor(canvas, '--spark-stroke', '#5cc8a1');
      gapColor = cssColor(canvas, '--spark-gap', 'rgba(139, 146, 156, 0.55)');
      const columns = Math.max(2, width - PAD_X * 2);
      return { width, height, columns, step: (width - PAD_X * 2) / (columns - 1) };
    };

    const drawGapMarker = (geom: Geometry, x: number): void => {
      context.save();
      context.strokeStyle = gapColor;
      context.lineWidth = 1;
      context.setLineDash([2, 2]);
      context.beginPath();
      context.moveTo(x, PAD_Y);
      context.lineTo(x, geom.height - PAD_Y);
      context.stroke();
      context.restore();
    };

    const peakOf = (slice: readonly SamplePoint[]): number => {
      let peak = MIN_SCALE;
      for (const point of slice) {
        const value = valueOf(point);
        if (value !== null && Number.isFinite(value) && value > peak) {
          peak = value;
        }
      }
      return peak;
    };

    const yAt = (geom: Geometry, value: number): number => {
      const plot = geom.height - PAD_Y * 2;
      return PAD_Y + plot * (1 - Math.min(1, value / scale));
    };

    const visible = (geom: Geometry): SamplePoint[] =>
      points.length > geom.columns ? points.slice(points.length - geom.columns) : points;

    const redraw = (): void => {
      const geom = geometry;
      if (geom === null) {
        return;
      }
      context.clearRect(0, 0, geom.width, geom.height);
      const slice = visible(geom);
      if (slice.length === 0) {
        return;
      }
      scale = peakOf(slice);
      context.strokeStyle = stroke;
      context.lineWidth = 1.25;
      context.lineJoin = 'round';
      context.lineCap = 'round';
      context.beginPath();
      const gapColumns: number[] = [];
      let penDown = false;
      for (let index = 0; index < slice.length; index += 1) {
        const point = slice[index];
        if (point === undefined) {
          continue;
        }
        const x = PAD_X + geom.step * index;
        const value = valueOf(point);
        if (value === null) {
          penDown = false;
          if (point.gap) {
            gapColumns.push(x);
          }
          continue;
        }
        const y = yAt(geom, value);
        if (penDown) {
          context.lineTo(x, y);
        } else {
          context.moveTo(x, y);
          penDown = true;
        }
      }
      context.stroke();
      for (const x of gapColumns) {
        drawGapMarker(geom, x);
      }
    };

    let framePending = false;
    const scheduleRedraw = (): void => {
      if (framePending) {
        return;
      }
      framePending = true;
      window.requestAnimationFrame(() => {
        framePending = false;
        redraw();
      });
    };

    geometry = computeGeometry();
    redraw();

    const onReset = (): void => {
      geometry = computeGeometry();
      points.length = 0;
      points.push(...store.getSeries(itemId));
      redraw();
    };

    const unsubscribeSeries = store.subscribeSeries(itemId, (appended) => {
      points.push(...appended);
      if (points.length > MAX_KEPT_POINTS) {
        points.splice(0, points.length - MAX_KEPT_POINTS);
      }
      scheduleRedraw();
    });
    const unsubscribeReset = store.subscribeReset(onReset);

    const observer = new ResizeObserver(() => {
      geometry = computeGeometry();
      redraw();
    });
    observer.observe(canvas);

    return () => {
      unsubscribeSeries();
      unsubscribeReset();
      observer.disconnect();
    };
  }, [store, itemId]);

  return <canvas ref={canvasRef} className="sparkline" aria-hidden="true" />;
}
