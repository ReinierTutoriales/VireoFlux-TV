import { TypedEventBus, type DisposeFn } from '../events/typed-event-bus.js';

export type PlaybackPhase =
  | 'idle'
  | 'loading'
  | 'playing'
  | 'paused'
  | 'buffering'
  | 'seeking'
  | 'ended'
  | 'error';

export interface PlaybackSessionSnapshot {
  readonly sessionId: number;
  readonly videoId: string | null;
  readonly channelId: string | null;
  readonly phase: PlaybackPhase;
  readonly currentTimeSec: number;
  readonly durationSec: number | null;
  readonly playbackRate: number;
  readonly errorCode: string | null;
}

export interface PlaybackEvents {
  readonly sessionStarted: {
    readonly snapshot: PlaybackSessionSnapshot;
    readonly signal: AbortSignal;
    readonly previousSessionId: number;
  };
  readonly stateChanged: {
    readonly previous: PlaybackSessionSnapshot;
    readonly current: PlaybackSessionSnapshot;
  };
  readonly sessionEnded: {
    readonly sessionId: number;
    readonly reason: 'replaced' | 'reset' | 'disposed';
  };
}

const VALID_TRANSITIONS: Readonly<Record<PlaybackPhase, ReadonlySet<PlaybackPhase>>> = {
  idle: new Set(['loading']),
  loading: new Set(['playing', 'paused', 'buffering', 'seeking', 'ended', 'error', 'idle']),
  playing: new Set(['paused', 'buffering', 'seeking', 'ended', 'error', 'loading', 'idle']),
  paused: new Set(['playing', 'buffering', 'seeking', 'ended', 'error', 'loading', 'idle']),
  buffering: new Set(['playing', 'paused', 'seeking', 'ended', 'error', 'loading', 'idle']),
  seeking: new Set(['playing', 'paused', 'buffering', 'ended', 'error', 'loading', 'idle']),
  ended: new Set(['playing', 'seeking', 'loading', 'idle']),
  // A player can recover in place, on the same element and video, without a new load.
  error: new Set(['playing', 'paused', 'buffering', 'seeking', 'loading', 'idle']),
};

export interface StartSessionInput {
  readonly videoId: string;
  readonly channelId?: string | null;
  readonly durationSec?: number | null;
  readonly initialRate?: number;
}

export interface StateUpdateInput {
  readonly sessionId: number;
  readonly channelId?: string | null;
  readonly phase?: PlaybackPhase;
  readonly currentTimeSec?: number;
  readonly durationSec?: number | null;
  readonly playbackRate?: number;
  readonly errorCode?: string | null;
}

/**
 * Single owner of playback state and active media session identity.
 * Starting or resetting a session aborts the previous session's AbortSignal so stale work cannot alter current playback.
 */
export class PlaybackStateMachine {
  private readonly bus: TypedEventBus<PlaybackEvents>;
  private sessionController: AbortController | null = null;
  private disposed = false;
  private state: PlaybackSessionSnapshot = {
    sessionId: 0,
    videoId: null,
    channelId: null,
    phase: 'idle',
    currentTimeSec: 0,
    durationSec: null,
    playbackRate: 1,
    errorCode: null,
  };

  public constructor(bus?: TypedEventBus<PlaybackEvents>) {
    this.bus = bus ?? new TypedEventBus<PlaybackEvents>();
  }

  public getSnapshot(): PlaybackSessionSnapshot {
    return this.state;
  }

  public getActiveSignal(): AbortSignal | null {
    return this.sessionController?.signal ?? null;
  }

  public on<K extends keyof PlaybackEvents>(
    event: K,
    listener: (payload: PlaybackEvents[K]) => void,
  ): DisposeFn {
    return this.bus.subscribe(event, listener);
  }

  public startSession(input: StartSessionInput): {
    readonly snapshot: PlaybackSessionSnapshot;
    readonly signal: AbortSignal;
  } {
    this.assertNotDisposed();
    const videoId = input.videoId.trim();
    if (videoId.length === 0 || videoId.length > 64) {
      throw new RangeError('Invalid videoId length');
    }

    const previous = this.state;
    if (this.sessionController && previous.sessionId > 0) {
      this.sessionController.abort(new Error('Session replaced'));
      this.bus.emit('sessionEnded', {
        sessionId: previous.sessionId,
        reason: 'replaced',
      });
    }

    const controller = new AbortController();
    this.sessionController = controller;

    const nextSessionId = previous.sessionId + 1;
    const durationSec = sanitizeNullableDuration(input.durationSec ?? null);
    const playbackRate = sanitizeRate(input.initialRate ?? 1);

    const next: PlaybackSessionSnapshot = {
      sessionId: nextSessionId,
      videoId,
      channelId: input.channelId?.trim() || null,
      phase: 'loading',
      currentTimeSec: 0,
      durationSec,
      playbackRate,
      errorCode: null,
    };
    this.state = next;

    this.bus.emit('sessionStarted', {
      snapshot: next,
      signal: controller.signal,
      previousSessionId: previous.sessionId,
    });
    this.bus.emit('stateChanged', { previous, current: next });
    return { snapshot: next, signal: controller.signal };
  }

  /**
   * Applies an update only if `input.sessionId` matches the active session.
   * Returns `false` if the update comes from a stale or superseded session.
   */
  public updateSession(input: StateUpdateInput): boolean {
    if (this.disposed || !this.sessionController || this.sessionController.signal.aborted ||
        input.sessionId !== this.state.sessionId) {
      return false;
    }

    const previous = this.state;
    const nextPhase = input.phase ?? previous.phase;
    if (nextPhase !== previous.phase && !VALID_TRANSITIONS[previous.phase].has(nextPhase)) {
      return false;
    }

    const nextTime =
      input.currentTimeSec !== undefined
        ? sanitizeNonNegative(input.currentTimeSec, previous.currentTimeSec)
        : previous.currentTimeSec;
    const nextDuration =
      input.durationSec !== undefined
        ? sanitizeNullableDuration(input.durationSec)
        : previous.durationSec;
    const nextRate =
      input.playbackRate !== undefined
        ? sanitizeRate(input.playbackRate)
        : previous.playbackRate;
    const nextError =
      nextPhase === 'error'
        ? (input.errorCode ?? previous.errorCode ?? 'UNKNOWN_PLAYBACK_ERROR')
        : null;

    const next: PlaybackSessionSnapshot = {
      ...previous,
      channelId: input.channelId === undefined ? previous.channelId : input.channelId?.trim() || null,
      phase: nextPhase,
      currentTimeSec:
        nextDuration !== null ? Math.min(nextTime, nextDuration) : nextTime,
      durationSec: nextDuration,
      playbackRate: nextRate,
      errorCode: nextError,
    };

    if (shallowEqualSnapshot(previous, next)) {
      return true;
    }

    this.state = next;
    this.bus.emit('stateChanged', { previous, current: next });
    return true;
  }

  public resetToIdle(): void {
    if (this.disposed) {
      return;
    }
    const previous = this.state;
    if (this.sessionController && previous.sessionId > 0) {
      this.sessionController.abort(new Error('Session reset'));
      this.sessionController = null;
      this.bus.emit('sessionEnded', {
        sessionId: previous.sessionId,
        reason: 'reset',
      });
    }
    if (previous.phase === 'idle' && previous.videoId === null) {
      return;
    }
    const next: PlaybackSessionSnapshot = {
      sessionId: previous.sessionId,
      videoId: null,
      channelId: null,
      phase: 'idle',
      currentTimeSec: 0,
      durationSec: null,
      playbackRate: 1,
      errorCode: null,
    };
    this.state = next;
    this.bus.emit('stateChanged', { previous, current: next });
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    if (this.sessionController && this.state.sessionId > 0) {
      this.sessionController.abort(new Error('PlaybackStateMachine disposed'));
      this.bus.emit('sessionEnded', {
        sessionId: this.state.sessionId,
        reason: 'disposed',
      });
    }
    this.sessionController = null;
    this.disposed = true;
    this.bus.dispose();
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new Error('PlaybackStateMachine is disposed');
    }
  }
}

function sanitizeNonNegative(value: number, fallback: number): number {
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function sanitizeNullableDuration(value: number | null): number | null {
  if (value === null) {
    return null;
  }
  return Number.isFinite(value) && value > 0 ? value : null;
}

function sanitizeRate(value: number): number {
  if (!Number.isFinite(value) || value < 0.25 || value > 4) {
    return 1;
  }
  return Math.round(value * 100) / 100;
}

function shallowEqualSnapshot(a: PlaybackSessionSnapshot, b: PlaybackSessionSnapshot): boolean {
  return (
    a.sessionId === b.sessionId &&
    a.videoId === b.videoId &&
    a.channelId === b.channelId &&
    a.phase === b.phase &&
    a.currentTimeSec === b.currentTimeSec &&
    a.durationSec === b.durationSec &&
    a.playbackRate === b.playbackRate &&
    a.errorCode === b.errorCode
  );
}
