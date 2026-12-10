/**
 * High-Performance Zero-Allocation Telemetry Ring Buffer
 * Eliminates garbage collection pauses during high-rate 10 Hz telemetry streaming.
 */

export class TelemetryRingBuffer {
  private buffer: Float64Array;
  private timeBuffer: Float64Array;
  private capacity: number;
  private channels: number;
  private head: number = 0;
  private count: number = 0;

  constructor(capacity = 600, channels = 32) {
    this.capacity = capacity;
    this.channels = channels;
    this.buffer = new Float64Array(capacity * channels);
    this.timeBuffer = new Float64Array(capacity);
  }

  public push(timeSec: number, channelValues: number[]): void {
    const offset = this.head * this.channels;
    this.timeBuffer[this.head] = timeSec;
    const len = Math.min(channelValues.length, this.channels);
    for (let i = 0; i < len; i++) {
      // Absent (undefined/null/hole) is "no data" — NaN is the buffer's
      // existing encoding for it (twinStore ingest, CSV export empty cell,
      // ML guards skip non-finite). Coercing to 0 wrote plausible zeros.
      this.buffer[offset + i] = channelValues[i] ?? Number.NaN;
    }
    // Short pushes: channels beyond `len` were never written this frame.
    // Record NaN rather than leaving the previous frame's residue (or a
    // fresh slot's 0) masquerading as this frame's reading.
    for (let i = len; i < this.channels; i++) {
      this.buffer[offset + i] = Number.NaN;
    }
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }
  }

  public getCount(): number {
    return this.count;
  }

  public getCapacity(): number {
    return this.capacity;
  }

  public getFrame(index: number): { timeSec: number; values: Float64Array } | null {
    if (index < 0 || index >= this.count) return null;
    let actualIndex = 0;
    if (this.count < this.capacity) {
      actualIndex = index;
    } else {
      actualIndex = (this.head + index) % this.capacity;
    }
    const offset = actualIndex * this.channels;
    return {
      timeSec: this.timeBuffer[actualIndex],
      values: this.buffer.subarray(offset, offset + this.channels)
    };
  }

  public clear(): void {
    this.head = 0;
    this.count = 0;
    this.buffer.fill(0);
    this.timeBuffer.fill(0);
  }
}
