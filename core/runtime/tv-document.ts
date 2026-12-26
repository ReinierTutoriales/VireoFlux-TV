import { VIDEO_LEVELS, outputLevel } from '../configuration/video-quality.js';
import { ChannelSequence, type SequenceVideo } from './channel-sequence.js';
import { isDiscoveryCard } from '../../modules/interface/flux-discovery.js';
import { findAdStateElement, readStitchedAd, TV_PLAYER_ELEMENT_ID } from '../../modules/playback/stitched-ad-skipper.js';
import { CHANNEL_ID, isRecord, VIDEO_ID } from '../validation/media-input.js';
import { CosmeticShield } from '../../modules/content/cosmetic-shield.js';
import { brandingSourceChanged } from '../../modules/interface/clear-view.js';
import { ClearViewDomObserver } from '../../modules/interface/clear-view-observer.js';
import {
  effectiveAudioCodec,
  createSettingsStorage,
  MirroredSettingsStorage,
  type SettingsSnapshotMirror,
  type VideoCodecPreference,
} from '../configuration/configuration-store.js';
import type { SupportedAbi } from '../../modules/update/flux-update.js';
import type { FrameRateHintResult } from '../security/flux-bridge.js';
import { createNativeCommunityFetch, loadThumbnailDataUrl } from './native-community-fetch.js';
import { DocumentCommandAdapter } from '../commands/document-command-adapter.js';
import { TvCommandAdapter } from '../commands/tv-command-adapter.js';
import { localizeSkipCategory } from '../../modules/interface/flux-strings.js';
import { encodeResponseOptions } from '../../modules/content/response-options.js';
import { StreamStartGuard } from '../../modules/content/stream-start-guard.js';
import { effectiveVideoCodec, VireoPlayRuntime } from './vireoplay-runtime.js';
import { alternateAudioRole, currentAudioTrackId, findPlayerApi, findPlayerWith } from './player-api.js';
import { SharpThumbnails } from '../../modules/interface/sharp-thumbnails.js';
import { holdAccountQuestion, isHomeRoute, START_PAGE_BROWSE_IDS } from './startup-choices.js';
import { speedCeiling } from './speed-quality.js';
import { StallWatch } from './stall-watch.js';
import { latestValueSync } from './latest-value-sync.js';
import {
  disablePlayerResizeAnimation,
  readPlayerTransition,
  readResizeAnimationFlag,
  stopPlayerResizeTransition,
} from './client-environment.js';
import { createDiagnosticLog, type DiagnosticLog, type DiagnosticValue } from './diagnostics.js';

const FRAME_RATE_ANSWERS: ReadonlyMap<string, FrameRateHintResult> = new Map<string, FrameRateHintResult>([
  ['accepted', true],
  ['accepted-matching-mode', 'already-matched'],
  ['accepted-not-seamless', 'not-seamless'],
  ['accepted-mode-switch', 'mode-switch'],
  ['accepted-no-mode', 'no-mode'],
]);

function tvRoute(url: URL): URL {
  return url.hash.startsWith('#/')
    ? new URL(url.hash.slice(1), url.origin)
    : url;
}

function watchId(url: URL): string | null {
  const route = tvRoute(url);
  if (route.origin !== url.origin || !['/watch', '/tv/watch'].includes(route.pathname)) return null;
  const id = route.searchParams.get('v');
  return id && VIDEO_ID.test(id) ? id : null;
}

/** True on the watch page and in the Shorts player, where a page refresh would stop playback. */
function showsPlaybackRoute(href: string): boolean {
  const url = new URL(href);
  if (watchId(url) !== null) return true;
  const route = url.hash.startsWith('#/') ? url.hash.slice(1) : url.pathname;
  return /^\/(?:tv\/)?(?:watch|shorts|reel)\b/.test(route);
}

// During navigation the player can still expose the preceding title's response.
export function readPlayerMetadata(doc: Pick<Document, 'getElementById'>, videoId: string) {
  try {
    const player = doc.getElementById(TV_PLAYER_ELEMENT_ID) as unknown as
      | { getPlayerResponse?: () => unknown }
      | null;
    const response = typeof player?.getPlayerResponse === 'function' ? player.getPlayerResponse() : null;
    if (!isRecord(response)) return null;
    const details = response['videoDetails'];
    if (!isRecord(details) || details['videoId'] !== videoId) return null;
    const id = details['channelId'];
    return { channelId: typeof id === 'string' && CHANNEL_ID.test(id) ? id : null, response };
  } catch {
    return null;
  }
}

/**
 * Marks a document as owned by one runtime. The bundle can be evaluated twice in the same
 * document (registered at document start, then the load-time fallback), and each evaluation has
 * its own module scope, so the mark lives on the document itself.
 */
const ACTIVE_DOCUMENT_MARK = Symbol.for('vireoplay.tv.active-document');

function claimDocument(doc: Document): boolean {
  if (Object.prototype.hasOwnProperty.call(doc, ACTIVE_DOCUMENT_MARK)) return false;
  Object.defineProperty(doc, ACTIVE_DOCUMENT_MARK, { value: true, configurable: true });
  return true;
}

function releaseDocument(doc: Document): void {
  Reflect.deleteProperty(doc, ACTIVE_DOCUMENT_MARK);
}

interface WindowWithNativeBridge extends Window {
  readonly VireoPlayNativeBridge?: {
    getPlaybackOutputJson?: () => string;
    getDeviceCapabilitiesJson?: () => string;
    isContentEngineEnabled?: () => boolean;
    setContentEngineEnabled?: (enabled: boolean) => boolean;
    getContentEngineGeneration?: () => number;
    getContentEngineCounters?: () => string;
    setFrameRateHint?: (fps: number, seamlessOnly: boolean, token: number) => boolean;
    restoreFrameRate?: (token: number) => boolean;
    enterPictureInPicture?: (width: number, height: number, token: number) => boolean;
    getCosmeticSelectors?: () => string;
    setResponseOptions?: (options: string) => boolean;
    resumePendingUpdate?: () => boolean;
    showUpdateDialog?: () => boolean;
    requestCommunityData?: (token: string, url: string, etag: string) => boolean;
    cancelCommunityData?: (token: string) => boolean;
    setAudioPreference?: (preference: string) => boolean;
    setVideoCodecPreference?: (preference: string) => boolean;
    storeSettingsSnapshot?: (json: string) => boolean;
    readSettingsSnapshot?: () => string;
    logDiagnostic?: (line: string) => boolean;
  };
}

type NativeBridgeObject = NonNullable<WindowWithNativeBridge['VireoPlayNativeBridge']>;

const SUPPORTED_ABIS: readonly SupportedAbi[] = ['arm64-v8a', 'armeabi-v7a', 'x86'];
const HARDWARE_CODECS: readonly VideoCodecPreference[] = ['av1', 'vp9', 'avc'];
/** A video opened from the queue or the channel that has no metadata after this long is skipped. */
const ADVANCE_TIMEOUT_MS = 20_000;
/** Videos skipped in a row before playback is left as it is: the connection is the likely cause. */
const MAX_SKIPPED_VIDEOS = 3;
/** How often, and for how long, the start page waits for the client's own home. */
const START_PAGE_POLL_MS = 250;
const START_PAGE_WAIT_MS = 8000;
/** First automatic update check after start, once the TV client has settled. */
const STARTUP_UPDATE_CHECK_DELAY_MS = 60_000;

/** Facts native reports once per process: installed version, ABI and hardware video codecs. */
export function readStartupCapabilities(bridge: Pick<NativeBridgeObject, 'getDeviceCapabilitiesJson'> | undefined): {
  readonly appVersion?: string;
  readonly abi?: SupportedAbi;
  readonly androidApi?: number;
  readonly hardwareVideoCodecs: readonly VideoCodecPreference[];
  /** Short edge of the display mode the TV outputs now, in pixels (patch 0007). */
  readonly displayModeLines?: number;
  readonly supportsHdr?: boolean;
  /** Whether Android has picture-in-picture on this TV (patch 0021). */
  readonly pictureInPicture?: boolean;
  /** The TV's "match content frame rate" setting, as patch 0007 reports it. */
  readonly matchContentFrameRate?: string;
} {
  try {
    const raw: unknown = JSON.parse(bridge?.getDeviceCapabilitiesJson?.() ?? '{}');
    if (!isRecord(raw)) return { hardwareVideoCodecs: [] };
    const version = raw['appVersion'];
    const abi = SUPPORTED_ABIS.find((value) => value === raw['abi']);
    const api = raw['sdkInt'];
    const codecs = Array.isArray(raw['hardwareVideoCodecs']) ? raw['hardwareVideoCodecs'] : [];
    const lines = displayModeLines(raw['displayMode']);
    const match = raw['matchContentFrameRate'];
    return {
      ...(raw['supportsHdr'] === true ? { supportsHdr: true } : {}),
      ...(raw['pictureInPicture'] === true ? { pictureInPicture: true } : {}),
      ...(typeof match === 'string' && /^(never|seamless|always|unknown)$/.test(match) ? { matchContentFrameRate: match } : {}),
      ...(typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version) ? { appVersion: version } : {}),
      ...(abi ? { abi } : {}),
      ...(Number.isInteger(api) && (api as number) > 0 && (api as number) < 100 ? { androidApi: api as number } : {}),
      hardwareVideoCodecs: HARDWARE_CODECS.filter((codec) => codecs.includes(codec)),
      ...(lines !== undefined ? { displayModeLines: lines } : {}),
    };
  } catch {
    return { hardwareVideoCodecs: [] };
  }
}

function displayModeLines(value: unknown): number | undefined {
  if (!isRecord(value)) return undefined;
  const { width, height } = value;
  const valid = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0 && (n as number) <= 16384;
  return valid(width) && valid(height) ? Math.min(width, height) : undefined;
}

export function autoQualityCeiling(lines: number | undefined): string | undefined {
  return outputLevel(lines)?.[2];
}

// Only report bounded technical metadata, never the playback URL or a script-provided label.
const AUDIO_CODEC_NAMES: Readonly<Record<string, string>> = {
  opus: 'Opus', 'mp4a.40.2': 'AAC', 'ac-3': 'AC-3', 'ec-3': 'E-AC-3',
};

/** Short label of one audio format: codec, channel layout and DRC, or null when not audio. */
function audioFormatLabel(format: unknown, drc = true): string | null {
  if (!isRecord(format)) return null;
  const mime = format['mimeType'];
  const count = format['audioChannels'];
  if (typeof mime !== 'string' || !mime.startsWith('audio/') ||
      typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 32) return null;
  const codec = /codecs="(opus|mp4a\.40\.2|ac-3|ec-3)"/.exec(mime.slice(0, 100))?.[1];
  const name = codec ? AUDIO_CODEC_NAMES[codec] : undefined;
  const layout = count === 2 ? '2.0' : count === 6 ? '5.1' : count === 1 ? '1.0' : `${count} ch`;
  return [name, layout, drc && format['isDrc'] === true ? 'DRC' : undefined,
    alternateAudioRole(format)].filter(Boolean).join(' ');
}

// Matches the native filter bound. A clear title with many dubbed audio tracks can exceed 128 formats;
// only DRM markers leave a title to the player.
const MAX_FORMATS = 512;

function adaptiveFormats(streams: unknown): unknown[] {
  const formats = isRecord(streams) ? streams['adaptiveFormats'] : null;
  return Array.isArray(formats) && formats.length <= MAX_FORMATS ? formats : [];
}

function protectedStreams(streams: unknown): boolean {
  if (!isRecord(streams)) return false;
  if (streams['licenseInfos'] != null || streams['drmParams'] != null) return true;
  for (const key of ['formats', 'adaptiveFormats']) {
    const formats = streams[key];
    if (Array.isArray(formats) &&
        formats.some((format: unknown) => isRecord(format) && format['drmFamilies'] != null)) return true;
  }
  return false;
}

/** The distinct audio formats a title offers, as codec, layout and DRC. */
export function availableAudioFormats(streams: unknown): string[] {
  const offered = new Set<string>();
  for (const format of adaptiveFormats(streams)) {
    const label = audioFormatLabel(format);
    if (label) offered.add(label);
  }
  return [...offered];
}

/**
 * The audio format playing now: the audio itag the player's stats report (`codec (itag)` after
 * the slash), matched to this title's formats. One itag can repeat across languages and across
 * the normal and stable-volume (DRC) variants of one track: the player's current track narrows
 * the languages, and when only the DRC flag still differs the shared codec and layout are named
 * without it. Null when nothing identifies one label.
 */
export function playingAudioFormat(streams: unknown, statsCodecs: unknown, trackId?: string | null): string | null {
  const matches = activeFormats(streams, statsCodecs, false, trackId);
  for (const drc of [true, false]) {
    const labels = new Set(matches.map((format) => audioFormatLabel(format, drc)));
    const [only] = labels;
    if (labels.size === 1 && only) return only;
  }
  return null;
}

function activeFormats(streams: unknown, codecs: unknown, video: boolean,
  trackId?: string | null): Record<string, unknown>[] {
  if (typeof codecs !== 'string' || codecs.length > 200) return [];
  const id = (video ? /^\s*[\w.-]+\s*\((\d{1,4})\)/ : /\/\s*[\w.-]+\s*\((\d{1,4})\)/).exec(codecs)?.[1];
  if (!id) return [];
  const matches = adaptiveFormats(streams).filter((f): f is Record<string, unknown> =>
    isRecord(f) && String(f['itag']) === id);
  if (matches.length < 2 || !trackId) return matches;
  const track = matches.filter((f) => isRecord(f['audioTrack']) && f['audioTrack']['id'] === trackId);
  return track.length > 0 ? track : matches;
}

function activeFormat(streams: unknown, codecs: unknown, video: boolean,
  trackId?: string | null): Record<string, unknown> | null {
  const matches = activeFormats(streams, codecs, video, trackId);
  return matches.length === 1 ? matches[0] ?? null : null; // Still shared: no single format.
}

const TRANSFER = new Map([[3, 'SDR'], [6, 'HDR PQ'], [7, 'HDR HLG']]);
const ENCODING = new Map([[2, 'PCM'], [4, 'PCM float'], [5, 'AC-3'], [6, 'E-AC-3'], [18, 'E-AC-3 JOC']]);
const ROUTE = new Map([[2, 'Speaker'], [8, 'Bluetooth'], [9, 'HDMI'], [10, 'HDMI ARC'], [29, 'HDMI eARC']]);

function bounded(value: unknown, limit: number): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= limit ? value : 0;
}

/** Seconds already loaded after the current position. */
function bufferedAhead({ buffered, currentTime }: Partial<Pick<HTMLVideoElement, 'buffered' | 'currentTime'>>): string {
  if (!buffered || currentTime === undefined) return '—';
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= currentTime && currentTime <= buffered.end(i)) return `${Math.round(buffered.end(i) - currentTime)} s`;
  }
  return '0 s';
}

/** A point-in-time read. An offered format or a saved preference never establishes output. */
export function playbackReport(
  video: Pick<HTMLVideoElement, 'videoWidth' | 'videoHeight'> & Partial<Pick<HTMLVideoElement, 'buffered' | 'currentTime' | 'getVideoPlaybackQuality'>>,
  streams: unknown, codecs: unknown, native: unknown, lines: number | undefined, trackId?: string | null,
  bandwidth?: unknown) {
  const out = isRecord(native) ? native : {};
  const width = bounded(video.videoWidth, 16384);
  const height = bounded(video.videoHeight, 16384);
  const size = width && height ? `${width}×${height}` : '—';
  const transfer = TRANSFER.get(bounded(out['transfer'], 32)) ?? '—';
  const decoder = width && height && out['width'] === width && out['height'] === height ? `${size} · ${transfer}` : '—';
  const f = activeFormat(streams, codecs, true);
  const a = activeFormat(streams, codecs, false, trackId);
  const mime = f?.['mimeType'];
  const codec = typeof mime === 'string' && mime.startsWith('video/') ?
    /codecs="(vp09|vp9|av01|avc1|hvc1|hev1)(?:[."])/.exec(mime.slice(0, 100))?.[1] : undefined;
  const fps = bounded(f?.['fps'], 240);
  const details = f && f['width'] === width && f['height'] === height && codec
    ? [codec, fps ? `${fps} fps` : ''].filter(Boolean).join(' ') : '';
  const levels = new Set<number>();
  for (const format of adaptiveFormats(streams)) {
    if (!isRecord(format) || typeof format['mimeType'] !== 'string' || !format['mimeType'].startsWith('video/')) continue;
    const height = bounded(format['height'], 16384);
    if (height) levels.add(height);
  }
  const rate = bounded(a?.['bitrate'], 10000000);
  const track = a ? audioFormatLabel(a) : playingAudioFormat(streams, codecs, trackId);
  const channels = bounded(out['channels'], 32);
  const kbps = Number(/^\s*(\d{1,8})(?:\.\d+)?\s*(?:kbps)?\s*$/i.exec(String(bandwidth ?? ''))?.[1] ?? NaN);
  const frames = video.getVideoPlaybackQuality?.();
  const hz = bounded(out['rate'], 768000);
  return {
    video: [size, details].filter(Boolean).join(' '),
    decoder,
    speed: kbps > 0 ? `${(kbps / 1000).toFixed(1)} Mb/s` : '—',
    buffer: bufferedAhead(video),
    dropped: frames && frames.totalVideoFrames > 0 ? `${frames.droppedVideoFrames}/${frames.totalVideoFrames}` : '—',
    display: lines ? `${lines}p` : '—',
    offered: [...levels].sort((a, b) => b - a).slice(0, 12).map((n) => `${n}p`).join(', ') || '—',
    audio: track && rate ? `${track} · ${Math.round(rate / 1000)} kb/s` : track ?? '—',
    output: [ENCODING.get(bounded(out['encoding'], 64)), channels ? `${channels} ch` : '',
      hz ? `${hz} Hz` : '', ROUTE.get(bounded(out['route'], 64))].filter(Boolean).join(' ') || '—',
  };
}

// The range API can choose a level, never a transfer function within that level: the highest level
// up to the output whose video is all HDR, for Auto with Prefer HDR.
function offeredHdrLevel(response: Record<string, unknown> | undefined, lines: number | undefined): string | undefined {
  if (lines === undefined) return undefined;
  const formats = adaptiveFormats(response?.['streamingData']);
  if (!formats.length) return undefined;
  const levels = new Set<string>();
  const ambiguous = new Set<string>();
  for (const format of formats) {
    if (!isRecord(format)) continue;
    const label = format['qualityLabel'];
    const level = format['quality'];
    if (typeof level !== 'string') continue;
    const color = format['colorInfo'];
    const transfer = isRecord(color) ? color['transferCharacteristics'] : undefined;
    if (transfer === 'COLOR_TRANSFER_CHARACTERISTICS_SMPTEST2084' ||
        transfer === 'COLOR_TRANSFER_CHARACTERISTICS_ARIB_STD_B67' ||
        (transfer === undefined && typeof label === 'string' && label.length <= 32 && /\bHDR\b/.test(label))) {
      levels.add(level);
    } else {
      ambiguous.add(level);
    }
  }
  const best = VIDEO_LEVELS.find(([height, , level]) => height <= lines && levels.has(level))?.[2];
  // Never drop to an even lower level when the best HDR offer is mixed.
  return best && !ambiguous.has(best) ? best : undefined;
}

function snapshotMirror(bridge: NativeBridgeObject | undefined): SettingsSnapshotMirror | undefined {
  const read = bridge?.readSettingsSnapshot;
  const write = bridge?.storeSettingsSnapshot;
  if (typeof read !== 'function' || typeof write !== 'function') return undefined;
  return {
    read: () => {
      const value: unknown = read.call(bridge);
      return typeof value === 'string' ? value : '';
    },
    write: (json) => write.call(bridge, json) === true,
  };
}

interface PlayerStatsElement extends Element {
  getStatsForNerds?: () => { resolution?: string; codecs?: string; bandwidth_kbps?: unknown; debug_info?: unknown } | undefined;
  getProgressState?: () => unknown;
  getVideoData?: () => { video_id?: unknown } | undefined;
  getAvailableQualityLevels?: () => unknown;
  setPlaybackQualityRange?: (minQuality: string, maxQuality: string) => void;
  seekTo?: (seconds: number, allowSeekAhead: boolean) => void;
  loadVideoById?: (videoId: string, startSeconds: number) => void;
}

/** A speed held this long is the viewer's choice; steps on the way to it change nothing. */
const RATE_SETTLE_MS = 1200;
/** First observation of a fixed level, and the ones that follow it for the rest of the video. */
const FIRST_FRAME_WINDOW_MS = 8000;
const FRAME_WINDOW_MS = 30_000;
/** Long windows in a row that must lose frames: a scene change or a busy moment is not a reason. */
const LOSSY_WINDOWS = 2;

/** Regular frame intervals averaged when the player reports no frame rate. */
const FPS_PROBE_FRAMES = 12;
/** Frame callbacks one measurement may use before it gives up. */
const MAX_FPS_PROBE_CALLBACKS = 48;

/** Route video ids kept to recognize an element that still holds an earlier video. */
const MAX_RECENT_ROUTE_IDS = 8;

// Only a level whose known variants all fit can serve as an FPS ceiling.
// Never filter the player's list or infer that a missing rate is compatible.
function preferredFpsLevel(response: Record<string, unknown>, levels: unknown[], limit: number, cap: number) {
  const rates = new Map<string, number>();
  for (const format of adaptiveFormats(response['streamingData'])) {
    if (!isRecord(format) || typeof format['quality'] !== 'string' ||
        typeof format['mimeType'] !== 'string' || !format['mimeType'].startsWith('video/')) continue;
    const key = format['quality'];
    rates.set(key, Math.max(rates.get(key) ?? 0, bounded(format['fps'], 240) || Infinity));
  }
  return VIDEO_LEVELS.find(([height, , key]) => height <= cap && levels.includes(key) &&
    (rates.get(key) ?? Infinity) <= limit)?.[2];
}

const QUALITY_API_MAP = new Map<string, string>(VIDEO_LEVELS.map(([, label, api]) => [label, api]));

/** Start only inside the service's top-level TV surface. */
export function activateTvDocument(view: Window): void {
  const url = new URL(view.location.href);
  if (view !== view.top || url.origin !== 'https://www.youtube.com' ||
      (url.pathname !== '/tv' && !url.pathname.startsWith('/tv/'))) return;

  const doc = view.document;
  if (!claimDocument(doc)) return;
  try {
    holdAccountQuestion(view.localStorage);
  } catch {
    // No storage in this document.
  }
  // At document start the tree has no head or body yet; build the runtime once it is parsed.
  if (doc.readyState === 'loading') {
    let serverFlag: boolean | 'absent' | 'not-assigned' = 'not-assigned';
    const hooked = disablePlayerResizeAnimation(view, (flag) => {
      serverFlag = flag;
    });
    doc.addEventListener('DOMContentLoaded', () => startTvRuntime(view, doc, {
      injection: 'document-start',
      resizeFlagFromServer: () => (hooked ? serverFlag : 'set-before-hook'),
    }), { once: true });
    return;
  }
  startTvRuntime(view, doc, { injection: 'late', resizeFlagFromServer: () => 'not-hooked' });
}

/** How the bundle reached this document, for the start diagnostic line. */
interface DocumentArrival {
  readonly injection: 'document-start' | 'late';
  readonly resizeFlagFromServer: () => string | boolean;
}

/** Diagnostic lines through the native bridge; nothing when the bridge has no log method. */
function nativeDiagnosticLog(bridge: NativeBridgeObject | undefined): DiagnosticLog {
  const write = bridge?.logDiagnostic;
  return createDiagnosticLog(typeof write === 'function' ? (line) => write.call(bridge, line) : undefined);
}

function startTvRuntime(view: Window, doc: Document, arrival: DocumentArrival): void {

  const nativeBridge = (view as WindowWithNativeBridge).VireoPlayNativeBridge;
  const log = nativeDiagnosticLog(nativeBridge);
  const bridgeContext = (): {
    readonly origin: string;
    readonly isTopFrame: boolean;
    readonly documentVisibilityState: DocumentVisibilityState;
  } => ({
    origin: view.location.origin,
    isTopFrame: view === view.top,
    documentVisibilityState: doc.visibilityState,
  });

  let tvAdapter: TvCommandAdapter | null = null;
  const channel = new ChannelSequence();
  let clearViewObserver: ClearViewDomObserver | null = null;
  let sharpThumbnails: SharpThumbnails | null = null;
  const syncSharpThumbnails = (): void => {
    if (runtime.config.get().ui.sharpThumbnails) {
      sharpThumbnails ??= new SharpThumbnails(doc);
    } else {
      sharpThumbnails?.dispose();
      sharpThumbnails = null;
    }
  };
  const playerCss = stopPlayerResizeTransition(doc);
  log('runtime.start', {
    injection: arrival.injection,
    readyState: doc.readyState,
    resizeFlagFromServer: arrival.resizeFlagFromServer(),
    resizeFlagNow: readResizeAnimationFlag(view),
    playerCss: playerCss ? 'applied' : 'unavailable',
  });
  const cosmeticShield = new CosmeticShield(doc);
  let cosmeticGeneration = 0;
  let lastCosmeticUrl: string | null = null;
  let lastCosmeticGeneration: number | null = null;
  let fpsProbeController: AbortController | null = null;
  let lastFpsSessionId = 0;
  /** Session whose failed measurement was already allowed one more try. */
  let fpsRetriedSessionId = 0;
  let lastLoggedSession = 0;

  const lifetime = new AbortController();
  const { signal } = lifetime;
  let frameRateToken = 0;
  let pictureInPictureToken = 0;
  /**
   * Sends one frame-rate request and waits for the native answer. The diagnostic line carries the
   * native answer as is: "accepted" means Android took the hint, not that the display mode changed.
   */
  const requestFrameRate = (
    event: string,
    fields: Readonly<Record<string, DiagnosticValue>>,
    send: (token: number) => boolean | undefined,
  ): Promise<FrameRateHintResult> =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve(false);
        return;
      }
      const token = ++frameRateToken;
      const timer = setTimeout(() => finish(false, 'timeout'), 2500);
      function finish(result: FrameRateHintResult, answer: string): void {
        clearTimeout(timer);
        view.removeEventListener('vireoplay:frame-rate-result', onResult);
        signal.removeEventListener('abort', onAbort);
        log(event, { ...fields, answer });
        resolve(result);
      }
      function onAbort(): void { finish(false, 'aborted'); }
      function onResult(event: Event): void {
        const detail = (event as CustomEvent<{ token?: unknown; result?: unknown }>).detail;
        if (detail?.token !== token) return;
        const answer = typeof detail.result === 'string' ? detail.result : 'invalid';
        finish(
          FRAME_RATE_ANSWERS.get(answer) ?? false,
          answer,
        );
      }
      view.addEventListener('vireoplay:frame-rate-result', onResult);
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        if (!send(token)) finish(false, 'not-sent');
      } catch {
        finish(false, 'not-sent');
      }
    });
  /** Asks Android for its picture-in-picture window and waits for its answer (patch 0021). */
  const enterPictureInPicture = (width: number, height: number): Promise<boolean> =>
    new Promise((resolve) => {
      const token = ++pictureInPictureToken;
      const listening = new AbortController();
      const timer = setTimeout(() => finish(false, 'timeout'), 2500);
      function finish(entered: boolean, answer: string): void {
        clearTimeout(timer);
        listening.abort();
        signal.removeEventListener('abort', onAbort);
        log('display.picture-in-picture', { width, height, answer });
        resolve(entered);
      }
      function onAbort(): void { finish(false, 'aborted'); }
      view.addEventListener('vireoplay:picture-in-picture-result', (event) => {
        const detail = (event as CustomEvent<{ token?: unknown; entered?: unknown }>).detail;
        if (detail?.token === token) finish(detail.entered === true, detail.entered === true ? 'entered' : 'refused');
      }, { signal: listening.signal });
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted || nativeBridge?.enterPictureInPicture?.(width, height, token) !== true) finish(false, 'not-sent');
    });
  const startup = readStartupCapabilities(nativeBridge);
  // The output mode can change while the app is stopped (a resolution change in system settings,
  // another TV). The native side recomputes it after onStop, so it is read again on return.
  let outputLines = startup.displayModeLines;
  let supportsHdr = startup.supportsHdr;
  let autoCeiling = autoQualityCeiling(outputLines);
  let outputGeneration = 0;
  const communityFetch =
    nativeBridge && typeof nativeBridge.requestCommunityData === 'function'
      ? createNativeCommunityFetch(view, nativeBridge, signal)
      : undefined;

  const settingsStorage = createSettingsStorage(view, snapshotMirror(nativeBridge));
  // The native backup copy is written after changes settle; a hidden or unloaded page writes it now.
  const flushSettingsCopy = (): void => {
    if (settingsStorage instanceof MirroredSettingsStorage) settingsStorage.flush();
  };
  const runtime = new VireoPlayRuntime({
    document: doc,
    storage: settingsStorage,
    ...(startup.appVersion !== undefined ? { appVersion: startup.appVersion } : {}),
    ...(startup.abi !== undefined ? { abi: startup.abi } : {}),
    ...(startup.androidApi !== undefined ? { androidApi: startup.androidApi } : {}),
    hardwareVideoCodecs: startup.hardwareVideoCodecs,
    getOutputLines: () => outputLines,
    getSupportsHdr: () => supportsHdr === true,
    ...(startup.pictureInPicture ? { enterPictureInPicture } : {}),
    getPlaybackReport: (video, id) => {
      const response = readPlayerMetadata(doc, id)?.response;
      const playerId = readPlayerVideoId(video);
      if (!response || (playerId && id !== playerId) || !video.readyState || video.ended) return null;
      let output: unknown;
      try {
        const raw = nativeBridge?.getPlaybackOutputJson?.();
        if (raw && raw.length <= 512) output = JSON.parse(raw);
      } catch { /* Output can disappear during a route change. */ }
      const stats = readPlayer(video, 'getStatsForNerds', (player) => player.getStatsForNerds?.());
      return playbackReport(video, response['streamingData'], stats?.codecs, output, outputLines,
        currentAudioTrackId(findPlayerApi(video)), stats?.bandwidth_kbps);
    },
    getAudioFormats: (id) => availableAudioFormats(readPlayerMetadata(doc, id)?.response['streamingData']),
    getPlayingAudio: (video, id) => playingAudioFormat(
      readPlayerMetadata(doc, id)?.response['streamingData'],
      readPlayer(video, 'getStatsForNerds', (player) => player.getStatsForNerds?.()?.codecs),
      currentAudioTrackId(findPlayerApi(video)),
    ),
    ...(nativeBridge?.resumePendingUpdate
      ? { resumePendingUpdate: () => nativeBridge.resumePendingUpdate?.() === true }
      : {}),
    ...(nativeBridge?.showUpdateDialog
      ? { showUpdateDialog: () => nativeBridge.showUpdateDialog?.() === true }
      : {}),
    ...(communityFetch
      ? {
          fetchFn: communityFetch,
          resolveThumbnail: (url: string, thumbSignal?: AbortSignal) =>
            loadThumbnailDataUrl(communityFetch, url, thumbSignal),
        }
      : {}),
    getBridgeContext: bridgeContext,
    onDiagnosticError: (message) => log('module.error', { message }),
    onAdBreak: () => streamStart.noteAdBreak(),
    getContentLength: () => contentLength(),
    getStitchedAd: (video) => readPlayer(video, 'getProgressState', (player) =>
      readStitchedAd(player.getStatsForNerds?.(), player.getProgressState?.())) ?? undefined,
    onOpenQueuedVideo: (item) => {
      channel.noteQueued(item.videoId);
      return openVideo(item);
    },
    continuation: {
      upcoming: (count) => channel.upcoming(count),
      next: () => channel.next(currentTitle ?? '', openVideo),
      clear: () => channel.clear(),
    },
    onManualSkipPrompt: (prompt) => {
      const category = localizeSkipCategory(runtime.ui.getLocale(), prompt.segment.category);
      runtime.ui.showSkipPrompt(runtime.ui.text('skip.prompt', { category }), () => {
        // Through SmartSkip, so the skip can be undone like an automatic one.
        runtime.smartSkip.acceptManualSkip(prompt);
      });
    },
    ...(nativeBridge
      ? {
          bridgeTransport: {
            invoke: (operation, payloadJson) => {
              if (operation === 'capabilities.query') {
                const raw = nativeBridge.getDeviceCapabilitiesJson?.();
                if (raw) {
                  return JSON.parse(raw) as Record<string, unknown>;
                }
                return {
                  platform: 'android-tv',
                  supportsFrameRateHint: false,
                  supportsHdr: false,
                  contentEngineAvailable: typeof nativeBridge.isContentEngineEnabled === 'function',
                };
              }
              if (operation === 'settings.read') {
                return {
                  contentEngineEnabled: nativeBridge.isContentEngineEnabled?.() ?? false,
                  contentEngineGeneration: nativeBridge.getContentEngineGeneration?.() ?? 0,
                  contentEngineCounters: nativeBridge.getContentEngineCounters?.() ?? '',
                };
              }
              if (operation === 'settings.write') {
                const parsed = JSON.parse(payloadJson) as { contentEngineEnabled?: unknown };
                if (typeof parsed.contentEngineEnabled === 'boolean') {
                  return nativeBridge.setContentEngineEnabled?.(parsed.contentEngineEnabled) ?? false;
                }
                return false;
              }
              if (operation === 'display.setFrameRateHint') {
                const parsed = JSON.parse(payloadJson) as { fps?: unknown; seamlessOnly?: unknown };
                if (typeof parsed.fps === 'number') {
                  const fps = parsed.fps;
                  const seamlessOnly = parsed.seamlessOnly !== false;
                  return requestFrameRate('display.frame-rate', { fps, seamlessOnly }, (token) =>
                    nativeBridge.setFrameRateHint?.(fps, seamlessOnly, token));
                }
                return false;
              }
              if (operation === 'display.restoreFrameRate') {
                return requestFrameRate('display.frame-rate-restore', {}, (token) =>
                  nativeBridge.restoreFrameRate?.(token));
              }
              if (operation === 'content.getCosmeticSelectors') {
                const raw = nativeBridge.getCosmeticSelectors?.() ?? '';
                if (!raw) {
                  return { status: 'empty', generation: 0, selectors: [] };
                }
                return JSON.parse(raw) as Record<string, unknown>;
              }
              if (operation === 'playback.setAudioPreference') {
                const { channels, codec, bitrate } = JSON.parse(payloadJson) as Record<string, string>;
                return nativeBridge.setAudioPreference?.(`${channels}:${codec}:${bitrate}`) === true;
              }
              if (operation === 'playback.setVideoCodecPreference') {
                const parsed = JSON.parse(payloadJson) as { codec?: unknown; hdr?: unknown };
                if (typeof parsed.codec === 'string') {
                  const preference = parsed.hdr === true ? `${parsed.codec}:hdr` : parsed.codec;
                  return nativeBridge.setVideoCodecPreference?.(preference) ?? false;
                }
                return false;
              }
              if (operation === 'content.setResponseOptions') {
                const parsed = JSON.parse(payloadJson) as { options?: unknown };
                if (typeof parsed.options === 'string') {
                  return nativeBridge.setResponseOptions?.(parsed.options) ?? false;
                }
                return false;
              }
              return false;
            },
          },
        }
      : {}),
  });

  const qualityByPlayer = new WeakMap<PlayerStatsElement, {
    setter: NonNullable<PlayerStatsElement['setPlaybackQualityRange']>;
    sessionId: number;
    quality: string;
    fixed: boolean;
    outputGeneration: number;
    ceiling: string | undefined;
    slowed: boolean;
  }>();

  /**
   * The player that owns `video` and offers `method`: the class-marked player root when it has the
   * method, otherwise the nearest ancestor that has it. The TV client keeps its API on the
   * `#ytlr-player__player-container-player` element, which need not carry those markers.
   */
  const findPlayer = (video: HTMLVideoElement, method: keyof PlayerStatsElement): PlayerStatsElement | null => {
    const marked = video.closest?.<PlayerStatsElement>('#movie_player, .html5-video-player');
    if (marked && typeof marked[method] === 'function') return marked;
    return findPlayerWith(video, method) as PlayerStatsElement | null;
  };

  // Kept per title, not per session: on the TV client a range change reloads the media source of
  // the same title, which starts another session.
  let currentTitle: string | null = null;
  let adaptive = false;
  let adaptiveCeiling: string | undefined;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  const cancelRecovery = (): void => {
    clearTimeout(recoveryTimer);
    recoveryTimer = undefined;
  };
  // Refuses the client's combined video start only after an ad was seen, and gives it up on failure.
  let syncResponseOptions = (): Promise<void> => Promise.resolve();
  const streamStart = new StreamStartGuard({
    onChange: (state, reason) => {
      log('ads.streamStart', { state, reason });
      void syncResponseOptions();
    },
    hasStarted: () => currentTitle === null || (runtime.player.getBoundVideo(currentTitle)?.readyState ?? 0) > 0,
    isVisible: () => doc.visibilityState !== 'hidden',
  });
  const stall = new StallWatch({
    canRecover: (video) => currentTitle !== null && protectedTitle === null && !video.mediaKeys && video.isConnected &&
      !video.paused && !video.ended && video.error === null && doc.visibilityState !== 'hidden' &&
      view.navigator?.onLine !== false && !findAdStateElement(video)?.classList.contains('ad-showing') &&
      (video.readyState === 0 || runtime.player.getActiveVideo() === video),
    seek: (video) => {
      const player = findPlayer(video, 'seekTo');
      if (player?.seekTo) player.seekTo(video.currentTime, true);
      else video.currentTime = Number(video.currentTime);
    },
    reload: (video) => {
      if (currentTitle === null) return false;
      const position = Number.isFinite(video.duration) ? video.currentTime : 0;
      const player = findPlayer(video, 'loadVideoById');
      // A player without the method leaves the client's own command, the one a chosen card sends.
      if (!player?.loadVideoById) return tvAdapter?.dispatchWatchVideo(currentTitle, position) ?? false;
      player.loadVideoById(currentTitle, position);
      return true;
    },
    onStep: (step) => log('playback.stallRecovery', { step }),
  });
  let startTimer: ReturnType<typeof setTimeout> | undefined;
  let rateTimer: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener('abort', () => {
    cancelRecovery();
    streamStart.cancel();
    stall.settle();
    clearTimeout(startTimer);
    clearTimeout(rateTimer);
  }, { once: true });

  // Drop only a range we set on this player. Forget it before a possibly reentrant call.
  function releaseQuality(player: PlayerStatsElement): void {
    cancelRecovery();
    const last = qualityByPlayer.get(player);
    if (!last) return;
    qualityByPlayer.delete(player);
    if (last.quality !== 'auto..auto' && last.setter === player.setPlaybackQualityRange) {
      try { last.setter.call(player, 'auto', 'auto'); } catch { /* Leave the player in control. */ }
    }
  }

  /** Seconds of the title on screen, kept because an ad's own response replaces it during the ad. */
  let knownLength: { readonly title: string; readonly seconds: number } | undefined;
  function contentLength(): number | undefined {
    if (currentTitle === null) return undefined;
    if (knownLength?.title !== currentTitle) {
      const details = readPlayerMetadata(doc, currentTitle)?.response['videoDetails'];
      const seconds = isRecord(details) && details['isLive'] !== true ? Number(details['lengthSeconds']) : NaN;
      if (!(seconds > 0)) return undefined;
      knownLength = { title: currentTitle, seconds };
    }
    return knownLength.seconds;
  }

  /** The speed the title plays at, or will play at once it starts or its ad ends. */
  const viewingRate = (video: HTMLVideoElement): number => {
    if (video.readyState > 0 && !runtime.stitchedAds.isActive()) return video.playbackRate;
    return runtime.smartSpeed.resolveTargetRate();
  };
  const decodes = (type: string): boolean =>
    (view as Window & { readonly MediaSource?: typeof MediaSource }).MediaSource?.isTypeSupported(type) === true;

  // A protected title can replace its media element or temporarily lose its response during retries.
  let protectedTitle: string | null = null;
  let playerSelection: { title: string | null; level: string } | undefined;
  const applyPreferredVideoQuality = (
    video: HTMLVideoElement, sessionId: number, response: Record<string, unknown> | undefined,
  ): void => {
    const player = findPlayer(video, 'setPlaybackQualityRange');
    const setter = player?.setPlaybackQualityRange;
    if (!player || typeof setter !== 'function') return;

    const { preferredQuality: pref = 'auto', preferHdr, videoFpsLimit = 'auto' } = runtime.config.get().smartSpeed;
    // A native selection may specify a particular format at this level. Leave it in charge
    // for this title and apply only its portable resolution on subsequent titles.
    const chosenInPlayer = playerSelection?.title === currentTitle && playerSelection?.level === pref;
    if (!chosenInPlayer) playerSelection = undefined;
    const chosen = QUALITY_API_MAP.get(pref);
    let ceiling = chosen ?? autoCeiling;
    let requested: string | undefined;
    if (adaptive && adaptiveCeiling) ceiling = adaptiveCeiling;
    try {
      if (pref === 'auto' && supportsHdr && preferHdr) {
        ceiling = offeredHdrLevel(response, outputLines) ?? ceiling;
      }
      if (response && (videoFpsLimit !== 'auto' || (pref !== 'auto' && !adaptive))) {
        const offered = player.getAvailableQualityLevels?.();
        if (Array.isArray(offered) && offered.length <= 32) {
          const cap = VIDEO_LEVELS.find(([, , api]) => api === ceiling)?.[0] ?? Infinity;
          const withinRate = videoFpsLimit === 'auto' ? undefined
            : preferredFpsLevel(response, offered, Number(videoFpsLimit), cap);
          ceiling = withinRate ?? ceiling;
          if (pref !== 'auto' && !adaptive) {
            requested = withinRate ?? VIDEO_LEVELS.find(([height, , api]) => height <= cap && offered.includes(api))?.[2];
          }
        }
      }
    } catch {
      // Metadata can disappear during transitions. Keep the normal adaptive range.
    }
    let slowed = false;
    try {
      const rate = viewingRate(video);
      if (rate > 1 && currentTitle !== null) {
        const streams = (response ?? readPlayerMetadata(doc, currentTitle)?.response)?.['streamingData'];
        const level = speedCeiling(adaptiveFormats(streams), rate, requested ?? ceiling, decodes);
        if (level) {
          slowed = true;
          ceiling = level;
          if (requested) requested = level;
        }
      }
    } catch {
      // No answer from the engine: the range stays as chosen.
    }
    if (chosenInPlayer && !slowed && !qualityByPlayer.get(player)?.slowed) return;
    const [min, max] = requested ? [requested, requested] : ceiling ? ['tiny', ceiling] : ['auto', 'auto'];
    const quality = `${min}..${max}`;
    const previous = qualityByPlayer.get(player);
    if (quality === 'auto..auto' && (!previous || previous.quality === quality)) return;
    if (previous?.sessionId === sessionId && previous.quality === quality &&
        previous.setter === setter && previous.outputGeneration === outputGeneration) return;

    try {
      setter.call(player, min, max);
    } catch {
      // The player can refuse the range while it is still starting. Playback synchronization goes
      // on, and nothing is cached, so the next loadedmetadata or playing event tries again.
      return;
    }
    cancelRecovery();
    const fixed = requested !== undefined && min !== 'tiny';
    qualityByPlayer.set(player, { setter, sessionId, quality, fixed, ceiling, outputGeneration, slowed });
    if (fixed) watchFixedRange(video);
    log('playback.quality', { session: sessionId, preference: pref, range: quality, outputLines, ...(slowed ? { rate: viewingRate(video) } : {}) });
  };

  function frameCounters(video: HTMLVideoElement): VideoPlaybackQuality | undefined {
    try { return video.getVideoPlaybackQuality?.(); } catch { return undefined; }
  }

  // Session-bound observations of a fixed level: a short one first, then long ones, because a
  // decoder can fall behind minutes later, when it heats up or the scene gets harder. The player
  // adapts by itself in any other range. Frame counters move in bursts, so only shares count.
  function watchFixedRange(video: HTMLVideoElement, lossy?: number): void {
    if (recoveryTimer !== undefined || video.ended || video.paused || video.seeking || doc.visibilityState === 'hidden') return;
    const player = findPlayer(video, 'setPlaybackQualityRange');
    const range = player && qualityByPlayer.get(player);
    if (!player || !range?.fixed || adaptive) return;
    const time = video.currentTime;
    const start = frameCounters(video);
    recoveryTimer = setTimeout(() => {
      recoveryTimer = undefined;
      if (signal.aborted || doc.visibilityState === 'hidden' || video.paused || video.seeking || video.ended ||
          runtime.player.getActiveVideo() !== video || qualityByPlayer.get(player) !== range ||
          findPlayer(video, 'setPlaybackQualityRange') !== player ||
          runtime.playback.getSnapshot().sessionId !== range.sessionId) return;
      const now = frameCounters(video);
      const frames = now && start ? now.totalVideoFrames - start.totalVideoFrames : 0;
      const drops = now && start ? now.droppedVideoFrames - start.droppedVideoFrames : 0;
      if (lossy === undefined) {
        const stalled = video.currentTime === time ||
          (start && now && now.totalVideoFrames === 0 && video.readyState < 3);
        if (stalled || (frames >= 120 && drops > frames / 10)) relaxRange(video, stalled ? 'stall' : 'drops');
        else watchFixedRange(video, 0);
        return;
      }
      const windows = frames >= 300 && drops > frames / 10 ? lossy + 1 : 0;
      if (windows >= LOSSY_WINDOWS) relaxRange(video, 'drops');
      else watchFixedRange(video, windows);
    }, lossy === undefined ? FIRST_FRAME_WINDOW_MS : FRAME_WINDOW_MS);
  }

  function relaxRange(video: HTMLVideoElement, reason: string): void {
    const player = findPlayer(video, 'setPlaybackQualityRange');
    const range = player && qualityByPlayer.get(player);
    if (protectedTitle || video.mediaKeys || !range?.fixed || range.sessionId !== runtime.playback.getSnapshot().sessionId ||
        adaptive) return;
    requestAdaptive(video, range.sessionId, range.ceiling, reason);
  }

  function requestAdaptive(video: HTMLVideoElement, sessionId: number, ceiling: string | undefined, reason: string): void {
    adaptive = true;
    adaptiveCeiling = ceiling;
    cancelRecovery();
    log('playback.adaptiveRequested', { session: sessionId, reason });
    applyPreferredVideoQuality(video, sessionId, undefined);
  }

  // A fixed level can fail before the first metadata, when no session exists to observe. One check
  // per source load lets the player pick a lower level instead of retrying the fixed one.
  function watchStart(video: HTMLVideoElement): void {
    clearTimeout(startTimer);
    const title = currentTitle;
    if (!title || adaptive) return;
    startTimer = setTimeout(() => {
      const player = findPlayer(video, 'setPlaybackQualityRange');
      const range = player && qualityByPlayer.get(player);
      if (signal.aborted || currentTitle !== title || adaptive || protectedTitle || video.mediaKeys || !range?.fixed ||
          doc.visibilityState === 'hidden' || !video.isConnected || video.paused || video.readyState > 0) return;
      requestAdaptive(video, range.sessionId, range.ceiling, 'start');
    }, 8000);
  }

  /**
   * Calls an optional read of the player that owns `video` (not the first player in the document,
   * which can be a preview). The player API is the page's own code: a missing method or one that
   * throws yields null, so it can never stop VireoPlayTV.
   */
  const readPlayer = <T>(
    video: HTMLVideoElement,
    method: keyof PlayerStatsElement,
    read: (player: PlayerStatsElement) => T,
  ): T | null => {
    try {
      const player = findPlayer(video, method);
      return player ? read(player) : null;
    } catch {
      return null;
    }
  };

  /** The video id the player reports it holds, when its API offers one. */
  const readPlayerVideoId = (video: HTMLVideoElement): string | null => {
    const videoId = readPlayer(video, 'getVideoData', (player) => player.getVideoData?.()?.video_id);
    return typeof videoId === 'string' && videoId.length > 0 ? videoId : null;
  };

  const readPlayerStatsFps = (video: HTMLVideoElement): number | null => {
    const resolutionStr = readPlayer(video, 'getStatsForNerds', (player) => player.getStatsForNerds?.()?.resolution);
    const match = typeof resolutionStr === 'string' ? resolutionStr.match(/@([\d.]+)/) : null;
    if (!match?.[1]) return null;
    const parsedFps = Number.parseFloat(match[1]);
    return Number.isFinite(parsedFps) && parsedFps >= 23.9 && parsedFps <= 120 ? parsedFps : null;
  };

  const probeVideoFps = (video: HTMLVideoElement, sessionId: number): void => {
    // Left unmarked when frame rate matching is off, so a later sync measures it once enabled.
    if (sessionId <= 0 || sessionId === lastFpsSessionId || !runtime.display.wantsVideoFrameRate()) return;
    lastFpsSessionId = sessionId;
    fpsProbeController?.abort();
    // A measurement that ends without a value may run once more for the same video: at once when
    // its frame callbacks ran out (a start spent buffering), or on its next loadedmetadata or
    // playing event when the stats had no value yet and frame callbacks are not available.
    const allowRetry = (): boolean => {
      if (fpsRetriedSessionId === sessionId || lastFpsSessionId !== sessionId) return false;
      fpsRetriedSessionId = sessionId;
      lastFpsSessionId = 0;
      return true;
    };

    const statsFps = readPlayerStatsFps(video);
    if (statsFps !== null) {
      void runtime.display.applyVideoFrameRate(statsFps, video);
      return;
    }

    if (typeof video.requestVideoFrameCallback !== 'function') {
      allowRetry();
      return;
    }
    const probe = new AbortController();
    fpsProbeController = probe;
    const deltas: number[] = [];
    let prevMediaTime: number | null = null;
    let prevPresentedFrames: number | null = null;
    let totalCallbacks = 0;
    let handle = 0;
    probe.signal.addEventListener('abort', () => {
      if (handle !== 0) {
        video.cancelVideoFrameCallback(handle);
      }
    }, { once: true });

    const onFrame = (
      _now: number,
      meta: { mediaTime: number; presentedFrames?: number },
    ): void => {
      // Turning matching off stops the probe at its next frame instead of measuring on.
      if (
        probe.signal.aborted ||
        !runtime.display.wantsVideoFrameRate() ||
        runtime.playback.getSnapshot().sessionId !== sessionId
      ) {
        return;
      }
      totalCallbacks += 1;
      if (totalCallbacks > MAX_FPS_PROBE_CALLBACKS) {
        // A playing video may send no further event: measure again now instead of waiting.
        if (allowRetry()) probeVideoFps(video, sessionId);
        return;
      }
      if (video.seeking || video.paused || video.readyState < 3) {
        prevMediaTime = null;
        prevPresentedFrames = null;
        handle = video.requestVideoFrameCallback(onFrame);
        return;
      }
      const frames = meta.presentedFrames;
      const contiguous =
        frames === undefined ||
        prevPresentedFrames === null ||
        frames === prevPresentedFrames + 1;
      if (prevMediaTime !== null && contiguous) {
        // mediaTime is already in media-timeline seconds (independent of playbackRate).
        const delta = meta.mediaTime - prevMediaTime;
        if (delta > 0.005 && delta < 0.1) {
          deltas.push(delta);
        }
      }
      prevMediaTime = meta.mediaTime;
      prevPresentedFrames = frames ?? null;

      if (deltas.length < FPS_PROBE_FRAMES) {
        handle = video.requestVideoFrameCallback(onFrame);
        return;
      }
      // Media times can be rounded to the millisecond, so one interval reads 30 fps as 30.3. The
      // mean cancels the rounding; intervals far from the median span a skipped frame.
      const median = [...deltas].sort((a, b) => a - b)[Math.floor(deltas.length / 2)] ?? 0;
      const regular = deltas.filter((delta) => Math.abs(delta - median) <= median * 0.25);
      const total = regular.reduce((sum, delta) => sum + delta, 0);
      if (total > 0) void runtime.display.applyVideoFrameRate(regular.length / total, video);
    };
    handle = video.requestVideoFrameCallback(onFrame);
  };

  // The video the route asks for and the one the element holds can differ: the TV client can change
  // the route before it loads the next video into the same element, and quick changes (A, B, C) can
  // leave it on an intermediate one. Binding then would give the requested video another video's
  // playback, quality and frame rate. The route's recent video ids tell them apart: when the player
  // reports one of them and the route asks for another, the element still holds an earlier video and
  // is not bound until the player reports the requested one. An id the route never showed (for
  // example an ad's) or no report at all does not hold binding back, so it never waits on a signal
  // that might not come. A failed load belongs to the requested video, whatever the player reports.
  const recentRouteIds: string[] = [];
  const noteRouteId = (id: string): void => {
    if (recentRouteIds[recentRouteIds.length - 1] === id) return;
    const known = recentRouteIds.indexOf(id);
    if (known >= 0) recentRouteIds.splice(known, 1);
    recentRouteIds.push(id);
    if (recentRouteIds.length > MAX_RECENT_ROUTE_IDS) recentRouteIds.shift();
  };
  const holdsEarlierVideo = (video: HTMLVideoElement, id: string): boolean => {
    if (video.error !== null) return false;
    const reported = readPlayerVideoId(video);
    return reported !== null && reported !== id && recentRouteIds.includes(reported);
  };

  // Every event, route change and setting change runs this. A failure in it, for example from the
  // page's own code, must not stop VireoPlayTV: the next event tries again.
  const sync = (): void => {
    try {
      syncVideo();
    } catch {
      // Nothing to undo: the binding and the HUD are updated by the next successful run.
    }
  };

  // EME events can precede metadata and even settings restore. Keep only the route ID,
  // never the event payload. A preview must not affect another element on the same route.
  const encryptedElements = new WeakMap<EventTarget, string>();
  const noteEncryption = (event: Event): void => {
    const id = watchId(new URL(view.location.href));
    if (!id || !event.target) return;
    encryptedElements.set(event.target, id);
    if (protectedTitle !== id && runtime.player.getBoundVideo(id) === event.target) sync();
  };
  for (const event of ['encrypted', 'waitingforkey']) {
    doc.addEventListener(event, noteEncryption, { capture: true, signal });
  }

  // The TV player reports these once a title's response is ready, before its first media request.
  const PLAYER_DATA_EVENTS = ['onPlaybackQualityChange', 'videodatachange'] as const;
  let dataPlayer: HTMLElement | null = null;
  const watchPlayerData = (): void => {
    const player = doc.getElementById?.(TV_PLAYER_ELEMENT_ID) ?? null;
    if (player === dataPlayer || typeof player?.addEventListener !== 'function') return;
    unwatchPlayerData();
    dataPlayer = player;
    for (const event of PLAYER_DATA_EVENTS) player.addEventListener(event, onPlayerData);
  };
  const unwatchPlayerData = (): void => {
    for (const event of PLAYER_DATA_EVENTS) dataPlayer?.removeEventListener(event, onPlayerData);
  };
  const onPlayerData = (): void => {
    if (signal.aborted) return;
    const id = watchId(new URL(view.location.href));
    if (!id || protectedTitle === id) return;
    const response = readPlayerMetadata(doc, id)?.response;
    if (!response) return;
    if (protectedStreams(response['streamingData'])) {
      sync();
      return;
    }
    // A player without our range yet gets it now; after the metadata it would reload the source.
    const video = dataPlayer?.querySelector('video');
    const player = video && video.readyState === 0 && !video.mediaKeys && findPlayer(video, 'setPlaybackQualityRange');
    if (player && currentTitle === id && !qualityByPlayer.has(player)) {
      applyPreferredVideoQuality(video, runtime.playback.getSnapshot().sessionId, response);
    }
  };
  signal.addEventListener('abort', unwatchPlayerData, { once: true });

  // An unavailable video shows the client's error page and sends no media event, so a queue or
  // channel would stop there for good.
  let advanceTimer: ReturnType<typeof setTimeout> | undefined;
  let skippedVideos = 0;
  const openVideo = (video: SequenceVideo): boolean => {
    clearTimeout(advanceTimer);
    if (!(tvAdapter?.dispatchWatchVideo(video.videoId) ?? false)) return false;
    advanceTimer = setTimeout(() => {
      if (signal.aborted || doc.visibilityState === 'hidden' || watchId(new URL(view.location.href)) !== video.videoId) return;
      if ((runtime.player.getBoundVideo(video.videoId)?.readyState ?? 0) > 0) {
        skippedVideos = 0;
        return;
      }
      if (skippedVideos >= MAX_SKIPPED_VIDEOS) return;
      skippedVideos += 1;
      log('playback.skipUnavailable', { count: skippedVideos });
      runtime.playNext();
    }, ADVANCE_TIMEOUT_MS);
    return true;
  };
  signal.addEventListener('abort', () => clearTimeout(advanceTimer), { once: true });
  const followChannel = (route: URL, id: string | null): void => {
    if (!channel.follow(route, id) || !id) return;
    // The client is still inside its own navigation: a second one now would be mixed with it.
    setTimeout(() => {
      if (!signal.aborted && watchId(new URL(view.location.href)) === id) channel.next(id, openVideo);
    }, 0);
  };

  const syncVideo = (): void => {
    const current = new URL(view.location.href);
    const id = current.pathname === '/tv' || current.pathname.startsWith('/tv/')
      ? watchId(current) : null;
    if (protectedTitle !== id) protectedTitle = null;
    if (currentTitle !== id) {
      currentTitle = id;
      streamStart.watch(id);
      stall.newTitle();
      adaptive = false;
      adaptiveCeiling = undefined;
    }
    watchPlayerData();
    runtime.setPlayerHudRoute(id !== null);
    if (id) {
      followChannel(tvRoute(current), id);
      noteRouteId(id);
    }
    const videos = doc.getElementsByTagName('video');
    let video = videos.length === 1 ? videos.item(0) : null;
    if (id && videos.length > 1) {
      const boundVideo = runtime.player.getBoundVideo(id);
      // A preview can coexist with the active player. Keep that player only
      // while it remains in this document and belongs to the current route.
      for (let index = 0; boundVideo && index < videos.length; index += 1) {
        if (videos.item(index) === boundVideo) {
          video = boundVideo;
          break;
        }
      }
      if (!video) {
        const playerVideos = doc.querySelectorAll?.<HTMLVideoElement>(
          '#movie_player video, .html5-video-player video',
        );
        // Without an existing binding, only a unique player-scoped match is safe.
        if (playerVideos?.length === 1) video = playerVideos.item(0);
      }
    }
    if (id && video && holdsEarlierVideo(video, id)) video = null;
    // A route-matched response can disappear before the new element has metadata.
    const metadata = id ? readPlayerMetadata(doc, id) : null;
    const streams = metadata?.response['streamingData'];
    if (id && protectedTitle !== id && (video?.mediaKeys || (video && encryptedElements.get(video) === id) ||
        protectedStreams(streams))) {
      protectedTitle = id;
      cancelRecovery();
      // Before its first media request, so the previous title's range never picks its format.
      const player = video && findPlayer(video, 'setPlaybackQualityRange');
      if (player) releaseQuality(player);
    }
    // On a DRM title only the blocker acts: format, speed and display rate stay with the player.
    runtime.smartSpeed.setPlayerManaged(protectedTitle !== null);
    if (id && video && (video.readyState > 0 || video.error !== null)) {
      runtime.player.bind(video, { videoId: id, channelId: metadata?.channelId ?? null });
      const nextSession = runtime.playback.getSnapshot().sessionId;
      if (nextSession !== lastLoggedSession) {
        lastLoggedSession = nextSession;
        const transition = readPlayerTransition(doc);
        log('playback.session', {
          session: nextSession,
          playerTransition: transition?.host ?? 'no-player',
          playerChildTransition: transition?.child,
        });
      }
      if (protectedTitle === id) {
        const player = findPlayer(video, 'setPlaybackQualityRange');
        if (player) releaseQuality(player);
        else cancelRecovery();
        fpsProbeController?.abort();
        fpsProbeController = null;
      } else {
        applyPreferredVideoQuality(video, nextSession, metadata?.response);
        runtime.applyOriginalAudio(adaptiveFormats(streams));
        probeVideoFps(video, nextSession);
      }
    } else {
      fpsProbeController?.abort();
      fpsProbeController = null;
      lastFpsSessionId = 0;
      cancelRecovery();
      runtime.player.unbind();
      runtime.ui.clearSkipPrompt();
    }
    runtime.syncPlayerHud();
  };

  // Opens the chosen page over the client's own home, once per document. A link, a video or a key
  // pressed meanwhile wins: the viewer already chose.
  const openStartPage = (): void => {
    const { startPage } = runtime.config.get().ui;
    if (startPage === 'home' || !isHomeRoute(view.location.href)) return;
    const waiting = new AbortController();
    let waited = 0;
    const timer = setInterval(() => {
      waited += START_PAGE_POLL_MS;
      if (!isHomeRoute(view.location.href)) {
        waiting.abort();
        return;
      }
      const ready = doc.querySelector('ytlr-tile-renderer, yt-lockup-view-model') !== null || waited >= START_PAGE_WAIT_MS;
      if (!ready || !tvAdapter?.isAttached()) {
        if (waited >= 2 * START_PAGE_WAIT_MS) waiting.abort();
        return;
      }
      waiting.abort();
      log('start.page', { page: startPage, opened: tvAdapter.dispatchBrowse(START_PAGE_BROWSE_IDS[startPage]) });
    }, START_PAGE_POLL_MS);
    waiting.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
    signal.addEventListener('abort', () => waiting.abort(), { once: true, signal: waiting.signal });
    doc.addEventListener('keydown', () => waiting.abort(), { capture: true, signal: waiting.signal });
  };

  const syncClearViewObserver = (presentationChanged = false): void => {
    const settings = runtime.config.get();
    const { enabled, replaceTitles, replaceThumbnails } = settings.clearView;
    const active = enabled && (replaceTitles || replaceThumbnails);
    if (!active || presentationChanged) {
      clearViewObserver?.dispose();
      clearViewObserver = null;
    }
    if (active && !clearViewObserver) {
      clearViewObserver = new ClearViewDomObserver(doc, runtime.clearView);
    }

    const cosmeticActive =
      settings.contentFilter.enabled && settings.contentFilter.cosmeticFiltering;
    if (!cosmeticActive) {
      cosmeticGeneration += 1;
      lastCosmeticUrl = null;
      lastCosmeticGeneration = null;
      cosmeticShield.setEnabled(false);
      return;
    }

    const currentUrl = view.location.href;
    const liveNativeGen = nativeBridge?.getContentEngineGeneration?.();
    const generationStillValid =
      lastCosmeticGeneration !== null &&
      (liveNativeGen === undefined ||
        (liveNativeGen > 0 && liveNativeGen === lastCosmeticGeneration));

    // Back can hit the cache while a different route still has a lookup in flight.
    const gen = ++cosmeticGeneration;
    if (lastCosmeticUrl === currentUrl && generationStillValid) {
      return;
    }

    void runtime.bridge.getCosmeticSelectors(bridgeContext()).then((res) => {
      if (signal.aborted || gen !== cosmeticGeneration || currentUrl !== view.location.href) return;
      const latest = runtime.config.get().contentFilter;
      if (!latest.enabled || !latest.cosmeticFiltering || !res.ok || res.data.status === 'error') {
        lastCosmeticUrl = null;
        lastCosmeticGeneration = null;
        cosmeticShield.setSelectors([]);
        cosmeticShield.setEnabled(false);
        return;
      }
      // An empty list is a valid answer for this page and generation: remember it too, so the
      // page is not asked again until it navigates or the rules change.
      lastCosmeticUrl = currentUrl;
      lastCosmeticGeneration = res.data.generation;
      cosmeticShield.setSelectors(res.data.status === 'ok' ? res.data.selectors : []);
      cosmeticShield.setEnabled(true);
    });
  };

  view.addEventListener('pagehide', (event) => {
    log('runtime.stop', { persisted: event.persisted });
    flushSettingsCopy();
    releaseDocument(doc);
    if (event.persisted) {
      view.addEventListener('pageshow', () => activateTvDocument(view), { once: true });
    }
    fpsProbeController?.abort();
    clearViewObserver?.dispose();
    clearViewObserver = null;
    cosmeticShield.dispose();
    lifetime.abort();
    void runtime.dispose();
  }, { once: true });

  void runtime.start().then(async () => {
    if (signal.aborted) return;
    const settings = runtime.config.get();
    log('runtime.ready', {
      version: startup.appVersion,
      abi: startup.abi,
      outputLines,
      tvFrameRateSetting: startup.matchContentFrameRate,
      reduceMotion: settings.ui.reduceMotion,
      frameRateMatching: settings.display.enabled && settings.display.autoFrameRate,
      seamlessOnly: settings.display.seamlessOnly,
      quality: settings.smartSpeed.preferredQuality ?? 'auto',
    });
    if (nativeBridge) {
      const nativeSettings = await runtime.bridge.readSettings(bridgeContext());
      if (!signal.aborted && nativeSettings.ok && typeof nativeSettings.data['contentEngineEnabled'] === 'boolean') {
        const nativeEnabled = nativeSettings.data['contentEngineEnabled'];
        if (runtime.config.get().contentFilter.enabled !== nativeEnabled) {
          await runtime.config.update((curr) => ({
            ...curr,
            contentFilter: { ...curr.contentFilter, enabled: nativeEnabled },
          }));
        }
      }
    }
    if (signal.aborted) return;
    runtime.commands.resolveAdapter(doc, 'document', (d) => new DocumentCommandAdapter(d as Document, runtime.commands));
    tvAdapter = runtime.commands.resolveAdapter(doc, 'tv-ui', (d) =>
      new TvCommandAdapter(d as Document, runtime.commands, (key) => runtime.ui.text(key),
        (playlistId) => channel.notePlaylist(playlistId), {
          playerManaged: () => protectedTitle !== null || Boolean(runtime.player.getActiveVideo()?.mediaKeys),
          available: (command) => command === 'skip.undo' ? runtime.smartSkip.canUndoSkip()
            : command === 'skip.highlight' ? runtime.smartSkip.canGoToHighlight()
            : command === 'playback.share' ? runtime.playback.getSnapshot().videoId !== null
            : command === 'display.pictureInPicture' ? runtime.pictureInPicture.isSupported()
            : command === 'display.blackScreen' ? true
            : runtime.hasNext(),
          actionLabel: (item) => runtime.ui.itemLabel(item),
          onPlayerLevel: (level) => {
            const video = runtime.player.getActiveVideo();
            const player = video && findPlayer(video, 'setPlaybackQualityRange');
            if (!player) return;
            releaseQuality(player);
            playerSelection = { title: currentTitle, level };
          },
          value: (item) => runtime.ui.choiceValue(item),
          text: (item) => runtime.ui.choiceValueText(item),
          surround: () => {
            const { audioChannels } = runtime.config.get().smartSpeed;
            return audioChannels === 'auto' ? null : audioChannels === '5.1';
          },
        }),
    );
    syncClearViewObserver();
    // Each sends only changed values, and the latest one even if it changes while native answers.
    const noSync = (): Promise<void> => Promise.resolve();
    syncResponseOptions = nativeBridge
      ? latestValueSync(
          () => encodeResponseOptions(runtime.config.get().contentFilter, streamStart.state === 'closed'),
          async (options) => {
            const result = await runtime.bridge.setResponseOptions(bridgeContext(), options);
            return result.ok && result.data === true;
          },
          signal,
        )
      : noSync;
    void syncResponseOptions();
    syncSharpThumbnails();
    signal.addEventListener('abort', () => sharpThumbnails?.dispose(), { once: true });
    openStartPage();
    // FluxShield edits apply to responses fetched afterwards. When they changed while the panel was
    // open, closing it refreshes the page and side menu, unless a video or Short is on screen.
    let pageContentChanged = false;
    const refreshOnClose = runtime.ui.onClose(() => {
      if (!pageContentChanged) return;
      pageContentChanged = false;
      if (!showsPlaybackRoute(view.location.href)) {
        void runtime.ui.settled().then(syncResponseOptions).then(() => {
          if (!signal.aborted && !runtime.ui.isOpen()) tvAdapter?.refreshPage();
        });
      }
    });
    signal.addEventListener('abort', refreshOnClose, { once: true });
    const syncAudio = nativeBridge?.setAudioPreference
      ? latestValueSync(
          () => {
            const settings = runtime.config.get().smartSpeed;
            return `${settings.audioChannels}:${effectiveAudioCodec(settings)}:${settings.audioBitrate}`;
          },
          async () => {
            const result = await runtime.bridge.setAudioPreference(bridgeContext(), runtime.config.get().smartSpeed);
            return result.ok && result.data === true;
          },
          signal,
        )
      : noSync;
    const syncVideoCodec = nativeBridge?.setVideoCodecPreference
      ? latestValueSync(
          () => {
            const settings = runtime.config.get().smartSpeed;
            const codec = effectiveVideoCodec(settings.preferredCodec, startup.hardwareVideoCodecs);
            // Native drops SDR video only where this TV decodes an HDR format of the same size and
            // rate, so Prefer HDR keeps the chosen quality, or Auto's range, and adds HDR to it.
            return settings.preferHdr && supportsHdr ? `${codec}:hdr` : codec;
          },
          async (value) => {
            const [codec = 'auto', hdr] = value.split(':') as [VideoCodecPreference, string | undefined];
            const result = await runtime.bridge.setVideoCodecPreference(bridgeContext(), codec, hdr === 'hdr');
            return result.ok && result.data === true;
          },
          signal,
        )
      : noSync;
    syncVideoCodec();
    syncAudio();
    runtime.config.onChange(({ previous, current }) => {
      syncClearViewObserver(
        brandingSourceChanged(previous.clearView, current.clearView) ||
        previous.clearView.replaceTitles !== current.clearView.replaceTitles ||
        previous.clearView.replaceThumbnails !== current.clearView.replaceThumbnails ||
        previous.clearView.thumbnailBaseUrl !== current.clearView.thumbnailBaseUrl,
      );
      const matchingWas = previous.display.enabled && previous.display.autoFrameRate;
      const matchingIs = current.display.enabled && current.display.autoFrameRate;
      if (matchingWas !== matchingIs) {
        // A probe cut short by turning matching off left no result: measure the video again once
        // it is turned back on, instead of waiting for the next video.
        fpsProbeController?.abort();
        fpsProbeController = null;
        lastFpsSessionId = 0;
      }
      if (previous.smartSpeed.preferredQuality !== current.smartSpeed.preferredQuality ||
          previous.smartSpeed.videoFpsLimit !== current.smartSpeed.videoFpsLimit ||
          previous.smartSpeed.preferHdr !== current.smartSpeed.preferHdr) {
        // A new FPS cap must supersede a native selection even at the same resolution.
        if (previous.smartSpeed.videoFpsLimit !== current.smartSpeed.videoFpsLimit) playerSelection = undefined;
        adaptive = false;
        adaptiveCeiling = undefined;
        sync();
      }
      if (matchingIs && !matchingWas) {
        // Turning Display on enables its module asynchronously; probe once the module accepts requests.
        void runtime.whenModulesSettled().then(() => {
          if (!signal.aborted) sync();
        });
      }
      if (
        runtime.ui.isOpen() &&
        (previous.contentFilter.enabled !== current.contentFilter.enabled ||
          encodeResponseOptions(previous.contentFilter) !== encodeResponseOptions(current.contentFilter))
      ) {
        pageContentChanged = true;
      }
      syncSharpThumbnails();
      if (previous.ui.skipAccountQuestion !== current.ui.skipAccountQuestion) holdAccountQuestion(view.localStorage);
      // Deduplicated by value; unrelated changes send nothing.
      void syncResponseOptions();
      syncVideoCodec();
      syncAudio();
    });
    // One automatic update check per document; FluxUpdate itself caches results for hours.
    const updateTimer = setTimeout(() => {
      const update = runtime.config.get().update;
      if (!signal.aborted && update.enabled && update.autoCheck) void runtime.commands.execute('update.check');
    }, STARTUP_UPDATE_CHECK_DELAY_MS);
    signal.addEventListener('abort', () => clearTimeout(updateTimer), { once: true });
    for (const event of ['loadedmetadata', 'playing']) {
      doc.addEventListener(event, sync, { capture: true, signal });
    }
    doc.addEventListener('loadstart', (event) => {
      const video = event.target as HTMLVideoElement | null;
      if (video?.tagName === 'VIDEO' && findPlayer(video, 'setPlaybackQualityRange')) {
        watchStart(video);
        if (currentTitle !== null) stall.noteWaiting(video);
      }
    }, { capture: true, signal });
    const handleBuffering = (event: Event): void => {
      const video = runtime.player.getActiveVideo();
      if (!video || event.target !== video || video.seeking || video.paused || video.ended ||
          doc.visibilityState === 'hidden') return;
      if (event.type === 'waiting' && video.currentTime > 0) relaxRange(video, 'waiting');
      else watchFixedRange(video);
    };
    for (const event of ['waiting', 'stalled', 'play', 'playing', 'ratechange']) {
      doc.addEventListener(event, handleBuffering, { capture: true, signal });
    }
    // The player's own menu and SmartSpeed both end in this event.
    doc.addEventListener('ratechange', (event) => {
      if (event.target !== runtime.player.getActiveVideo()) return;
      clearTimeout(rateTimer);
      rateTimer = setTimeout(sync, RATE_SETTLE_MS);
    }, { capture: true, signal });
    const noteWaiting = (): void => {
      const video = runtime.player.getActiveVideo();
      if (video && !video.paused && !video.ended && (video.readyState < 3 || video.seeking)) stall.noteWaiting(video);
    };
    for (const event of ['waiting', 'stalled', 'seeking', 'play']) {
      doc.addEventListener(event, (e) => {
        if (e.target === runtime.player.getActiveVideo()) noteWaiting();
      }, { capture: true, signal });
    }
    for (const event of ['playing', 'pause', 'ended']) {
      doc.addEventListener(event, (e) => {
        if (e.target === runtime.player.getActiveVideo()) stall.settle();
      }, { capture: true, signal });
    }
    view.addEventListener('online', noteWaiting, { signal });
    for (const event of ['pause', 'seeking', 'ended']) {
      doc.addEventListener(event, (e) => {
        if (e.target === runtime.player.getActiveVideo()) cancelRecovery();
      }, { capture: true, signal });
    }
    // A load that fails before its metadata still reaches the playback state. Other elements'
    // errors (images, scripts) are ignored.
    doc.addEventListener(
      'error',
      (event) => {
        const target = event.target as { readonly readyState?: unknown; readonly error?: unknown } | null;
        if (target && typeof target.readyState === 'number' && 'error' in target) {
          if (target.error) streamStart.noteError();
          sync();
        }
      },
      { capture: true, signal },
    );
    doc.addEventListener(
      'visibilitychange',
      () => {
        runtime.ui.syncClock();
        if (doc.visibilityState === 'hidden') {
          cancelRecovery();
          // The app stays in memory behind Home: a panel left open would be there on return.
          runtime.ui.close();
          flushSettingsCopy();
        }
        if (doc.visibilityState === 'visible') {
          noteWaiting();
          const capabilities = readStartupCapabilities(nativeBridge);
          outputLines = capabilities.displayModeLines;
          const ceiling = autoQualityCeiling(outputLines);
          const { preferredQuality = 'auto', preferHdr } = runtime.config.get().smartSpeed;
          // A resumed surface can lose the requested range without starting a new session.
          const restore = preferredQuality !== 'auto' || (preferHdr && capabilities.supportsHdr);
          const changed = ceiling !== autoCeiling || supportsHdr !== capabilities.supportsHdr;
          supportsHdr = capabilities.supportsHdr;
          autoCeiling = ceiling;
          if (changed) runtime.ui.refreshDisplayChoices();
          syncVideoCodec();
          if (restore) outputGeneration += 1;
          if (restore || changed) sync();
          syncClearViewObserver();
          void runtime.display.reapplyAfterResume();
        }
      },
      { signal },
    );
    const selectCard = (event: Event): void => {
      const target = event.target as Element | null;
      const url = new URL(view.location.href);
      const route = tvRoute(url);
      if (route.origin !== url.origin) return;
      const focused = target?.closest && target !== doc.body ? target : doc.activeElement;
      channel.capture(route, focused);
      if (isDiscoveryCard(focused)) runtime.captureDiscoveryPool();
    };
    doc.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.repeat) selectCard(event);
    }, { capture: true, signal });
    doc.addEventListener('click', selectCard, { capture: true, signal });
    // The remote's next-track key would start a recommendation even with a video waiting.
    doc.addEventListener('keydown', (event) => {
      if (event.key !== 'MediaTrackNext' || event.repeat || watchId(new URL(view.location.href)) === null ||
          !runtime.hasNext() || !runtime.playNext()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, { capture: true, signal });
    // The client shows its controls, shelves and menus on remote input; the HUD steps aside.
    doc.addEventListener('keydown', () => {
      runtime.notePlayerHudInput();
      runtime.noteDiscoveryInput();
      channel.noteInput();
    }, { capture: true, signal });
    doc.addEventListener('ended', (event) => {
      const video = runtime.player.getActiveVideo();
      if (!video || event.target !== video || !video.ended ||
          findAdStateElement(video)?.classList.contains('ad-showing')) return;
      const { videoId, sessionId } = runtime.playback.getSnapshot();
      const url = new URL(view.location.href);
      if (!videoId || watchId(url) !== videoId) return;
      if (runtime.isRepeating()) {
        // The player never sees the end, so it starts nothing else.
        event.stopPropagation();
        const player = findPlayer(video, 'seekTo');
        if (player?.seekTo) player.seekTo(0, true);
        else video.currentTime = 0;
        void video.play()?.catch(() => undefined);
        return;
      }
      channel.follow(tvRoute(url), videoId);
      const waiting = runtime.queue.getPending().length;
      if (waiting > 0) {
        runtime.playback.updateSession({ sessionId, phase: 'ended', currentTimeSec: video.currentTime });
        // The queue opened its next video: the host must not start a recommendation over it.
        if (runtime.queue.getPending().length < waiting) event.stopPropagation();
        return;
      }
      if (!channel.finish(videoId, openVideo)) {
        // The host continues on its own. An explicit playlist is the user's order; a generated mix
        // (list IDs starting with RD) is autoplay like any other recommendation.
        const route = tvRoute(url);
        const list = route.searchParams.get('list') ?? route.searchParams.get('playlistId');
        if (list === null || list.startsWith('RD')) runtime.noteAutoplayEnd(videoId);
        return;
      }
      // The host's ended listener would start an unrelated recommendation. Deliver the
      // consumed event to our session explicitly, including the final card of the row.
      event.stopPropagation();
      runtime.playback.updateSession({ sessionId, phase: 'ended', currentTimeSec: video.currentTime });
    }, { capture: true, signal });
    const onRouteChange = (): void => {
      const url = new URL(view.location.href);
      followChannel(tvRoute(url), watchId(url));
      sync();
      syncClearViewObserver();
    };
    view.addEventListener('hashchange', onRouteChange, { signal });
    view.addEventListener('popstate', onRouteChange, { signal });
    sync();
  }).catch(() => {
    fpsProbeController?.abort();
    clearViewObserver?.dispose();
    clearViewObserver = null;
    cosmeticShield.dispose();
    lifetime.abort();
    void runtime.dispose();
  });
}

if (typeof window !== 'undefined') activateTvDocument(window);
