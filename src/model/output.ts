import type { OutputLine, OutputPage } from './types.ts';

export interface OutputRingOptions {
  readonly capacity: number;
}

interface StoredLine {
  readonly seq: number;
  readonly stream: 'stdout' | 'stderr';
  readonly text: string;
  readonly at: number;
}

export class OutputRing {
  private readonly capacity: number;
  private lines: StoredLine[] = [];
  private nextSeq = 1;
  private droppedTotal = 0;
  private markerSeq = 0;
  private markerCount = 0;

  constructor(options: OutputRingOptions) {
    this.capacity = Math.max(8, options.capacity);
  }

  get size(): number {
    return this.lines.length;
  }

  get dropped(): number {
    return this.droppedTotal;
  }

  get cursor(): number {
    return this.nextSeq - 1;
  }

  append(stream: 'stdout' | 'stderr', texts: readonly string[], at: number): void {
    for (const text of texts) {
      const trimmed = text.length > 4096 ? `${text.slice(0, 4096)}…` : text;
      this.lines.push({ seq: this.nextSeq, stream, text: trimmed, at });
      this.nextSeq += 1;
    }
    this.trim();
  }

  private trim(): void {
    const overflow = this.lines.length - this.capacity;
    if (overflow <= 0) {
      return;
    }
    const removed = this.lines.splice(0, overflow);
    this.droppedTotal += removed.length;
    const firstDropped = removed[0];
    if (firstDropped === undefined) {
      return;
    }
    this.markerSeq = firstDropped.seq;
    this.markerCount += removed.length;
  }

  page(cursor: number): OutputPage {
    const lines: OutputLine[] = [];
    if (this.markerCount > 0 && this.markerSeq > cursor) {
      lines.push({
        seq: this.markerSeq,
        stream: 'marker',
        text: `[${this.markerCount} earlier line${this.markerCount === 1 ? '' : 's'} dropped]`,
        at: Date.now(),
      });
    }
    for (const line of this.lines) {
      if (line.seq > cursor) {
        lines.push({ seq: line.seq, stream: line.stream, text: line.text, at: line.at });
      }
    }
    return {
      id: '',
      lines,
      cursor: this.cursor,
      dropped: this.droppedTotal,
      capacity: this.capacity,
    };
  }

  tail(count: number): readonly string[] {
    return this.lines.slice(Math.max(0, this.lines.length - count)).map((line) => line.text);
  }

  clear(): void {
    this.lines = [];
    this.droppedTotal = 0;
    this.markerSeq = 0;
    this.markerCount = 0;
  }
}

export class OutputRingRegistry {
  private readonly rings = new Map<string, OutputRing>();
  private readonly options: OutputRingOptions;

  constructor(options: OutputRingOptions) {
    this.options = options;
  }

  ring(id: string): OutputRing {
    let existing = this.rings.get(id);
    if (existing === undefined) {
      existing = new OutputRing(this.options);
      this.rings.set(id, existing);
    }
    return existing;
  }

  has(id: string): boolean {
    return this.rings.has(id);
  }

  drop(id: string): void {
    this.rings.delete(id);
  }
}
