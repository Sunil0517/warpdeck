export interface ReconnectOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  multiplier?: number;
  jitterRatio?: number;
  maxAttempts?: number; // 0 = infinite
  random?: () => number;
}

export type ReconnectState = 'idle' | 'connecting' | 'connected' | 'waiting' | 'stopped';

export interface ReconnectSnapshot {
  state: ReconnectState;
  attempt: number;
  totalReconnects: number;
  nextDelayMs: number;
  lastError?: string;
}

/**
 * Jittered exponential backoff reconnect controller designed for persistent
 * office-to-home sessions that recover automatically from Wi-Fi drops,
 * laptop sleep/wake, or relay restarts without forcing manual reconnects.
 */
export class ReconnectController {
  private readonly initialDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly multiplier: number;
  private readonly jitterRatio: number;
  private readonly maxAttempts: number;
  private readonly random: () => number;

  private state: ReconnectState = 'idle';
  private attempt = 0;
  private totalReconnects = 0;
  private nextDelayMs = 0;
  private lastError?: string;
  private hasEverConnected = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: ReconnectOptions = {}) {
    this.initialDelayMs = options.initialDelayMs ?? 400;
    this.maxDelayMs = options.maxDelayMs ?? 15_000;
    this.multiplier = options.multiplier ?? 1.7;
    this.jitterRatio = options.jitterRatio ?? 0.25;
    this.maxAttempts = options.maxAttempts ?? 0;
    this.random = options.random ?? Math.random;
  }

  getSnapshot(): ReconnectSnapshot {
    return {
      state: this.state,
      attempt: this.attempt,
      totalReconnects: this.totalReconnects,
      nextDelayMs: this.nextDelayMs,
      lastError: this.lastError,
    };
  }

  computeNextDelay(): number {
    const exponent = Math.max(0, this.attempt - 1);
    const raw = Math.min(this.maxDelayMs, this.initialDelayMs * Math.pow(this.multiplier, exponent));
    const jitter = raw * this.jitterRatio * (this.random() * 2 - 1);
    return Math.max(100, Math.round(raw + jitter));
  }

  markConnecting(): void {
    this.clearTimer();
    this.state = 'connecting';
  }

  markConnected(): void {
    this.clearTimer();
    if (this.hasEverConnected) {
      this.totalReconnects += 1;
    }
    this.hasEverConnected = true;
    this.attempt = 0;
    this.nextDelayMs = 0;
    this.lastError = undefined;
    this.state = 'connected';
  }

  scheduleRetry(onRetry: () => void, error?: string): number | null {
    if (this.state === 'stopped') return null;
    this.clearTimer();
    this.attempt += 1;
    this.lastError = error;

    if (this.maxAttempts > 0 && this.attempt > this.maxAttempts) {
      this.state = 'stopped';
      this.nextDelayMs = 0;
      return null;
    }

    this.nextDelayMs = this.computeNextDelay();
    this.state = 'waiting';
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.state !== 'stopped') {
        this.state = 'connecting';
        onRetry();
      }
    }, this.nextDelayMs);

    return this.nextDelayMs;
  }

  triggerImmediateRetry(onRetry: () => void): void {
    if (this.state === 'stopped' || this.state === 'connected') return;
    this.clearTimer();
    this.attempt = 0;
    this.nextDelayMs = 0;
    this.state = 'connecting';
    onRetry();
  }

  stop(): void {
    this.clearTimer();
    this.state = 'stopped';
    this.nextDelayMs = 0;
  }

  reset(): void {
    this.clearTimer();
    this.state = 'idle';
    this.attempt = 0;
    this.nextDelayMs = 0;
    this.lastError = undefined;
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
