import { discoveryCards, FluxDiscovery } from '../../modules/interface/flux-discovery.js';
import { VIDEO_ID, isRecord } from '../validation/media-input.js';
import { PLAYER_MENU_ACTIONS, PLAYER_MENU_CHOICES, PLAYER_SETTING_CHOICES, type PlayerMenuAction } from '../commands/tv-command-adapter.js';
import { FluxCommandDispatcher } from '../commands/flux-command.js';
import {
  ConfigurationStore,
  InMemoryStorageAdapter,
  MAX_HIDDEN_CHANNELS,
  MAX_SKIP_EXEMPTIONS,
  type StorageAdapter,
  type VideoCodecPreference,
  type VireoPlaySettings,
} from '../configuration/configuration-store.js';
import type { DisposeFn } from '../events/typed-event-bus.js';
import { FluxPlaybackQueue, type QueuedVideoItem } from '../lifecycle/flux-queue.js';
import { FluxDim } from '../../modules/display/flux-dim.js';
import { FluxSleep, SLEEP_CHOICES, type FluxSleepChoice } from '../../modules/display/flux-sleep.js';
import { FluxResume } from '../../modules/playback/flux-resume.js';
import { FluxSkipBar } from '../../modules/playback/flux-skip-bar.js';
import { findAdStateElement } from '../../modules/playback/stitched-ad-skipper.js';
import { FluxShareOverlay, RELEASE_URL, REPOSITORY_URL, SUPPORT_URL, type ShareDetails } from '../../modules/interface/flux-share.js';
import { ModuleRegistry } from '../lifecycle/module-registry.js';
import { PlaybackStateMachine, type PlaybackSessionSnapshot } from '../lifecycle/playback-state-machine.js';
import { redactSensitiveText, type BridgeCallContext } from '../security/bridge-guard.js';
import { FluxBridgeClient, type NativeBridgeTransport } from '../security/flux-bridge.js';
import { FluxDisplayModule } from '../../modules/display/flux-display.js';
import {
  FluxPictureInPicture,
  type EnterPictureInPicture,
} from '../../modules/display/flux-picture-in-picture.js';
import { ClearViewModule } from '../../modules/interface/clear-view.js';
import { findCardTitle } from '../../modules/interface/clear-view-observer.js';
import { localizeSkipCategory } from '../../modules/interface/flux-strings.js';
import { FluxUIModule, actionItem, choiceItem, formatClockText, infoItem, inRow, listItem } from '../../modules/interface/flux-ui.js';
import { FluxCaptionsModule } from '../../modules/playback/flux-captions.js';
import {
  SmartSkipModule,
  type FetchLike,
  type ManualSkipPrompt,
  type Scheduler,
} from '../../modules/playback/smart-skip.js';
import { SmartSpeedModule } from '../../modules/playback/smart-speed.js';
import { StitchedAdSkipper, type StitchedAdProgress } from '../../modules/playback/stitched-ad-skipper.js';
import { FluxUpdateModule, type SupportedAbi } from '../../modules/update/flux-update.js';

import { MediaSessionBinding } from './media-session-binding.js';
import { findPlayerApi, selectOriginalAudio, uniqueAudioLanguages, type OriginalAudioResult } from './player-api.js';

const featureKeys = [
  'smartSpeed',
  'smartSkip',
  'clearView',
  'display',
  'captions',
  'ui',
  'update',
] as const;
type FeatureKey = (typeof featureKeys)[number];
/** Speed and captions always run: with their default values they leave the player as it is. */
const isModuleOn = (settings: VireoPlaySettings, key: FeatureKey): boolean =>
  key === 'smartSpeed' || key === 'captions' || settings[key].enabled;

/** Native counters of work FluxShield left out, in the order the activity row names them. */
const SKIP_REASONS = [
  'requestsBeforeRules',
  'keptByOption',
  'skippedStatus',
  'skippedType',
  'skippedSize',
  'skippedUnreadable',
  'streamStartsAllowed',
  'unmarkedForm',
  'unmarkedContent',
  'streamsWithoutLength',
  'requestFormsRejected',
] as const;

/** Reads the native counters; null when this build has none or the text is not an object. */
function readEngineCounters(raw: unknown): ((name: string) => number) | null {
  if (typeof raw !== 'string' || raw === '') return null;
  let counters: unknown;
  try {
    counters = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof counters !== 'object' || counters === null) return null;
  const values = counters as Readonly<Record<string, unknown>>;
  return (name) => {
    const value = values[name];
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0;
  };
}

export interface VireoPlayRuntimeOptions {
  readonly storage?: StorageAdapter;
  readonly allowedOrigins?: readonly string[];
  readonly fetchFn?: FetchLike;
  /** Loads a replacement thumbnail as a URL the page may show, or null to keep the original. */
  readonly resolveThumbnail?: (url: string, signal?: AbortSignal) => Promise<string | null>;
  readonly scheduler?: Scheduler;
  readonly bridgeTransport?: NativeBridgeTransport;
  readonly getBridgeContext?: () => BridgeCallContext;
  readonly document?: Document | null;
  readonly appVersion?: string;
  readonly abi?: SupportedAbi;
  /** Android API level, as native reports it. */
  readonly androidApi?: number;
  readonly resumePendingUpdate?: () => boolean;
  readonly showUpdateDialog?: () => boolean;
  /** Codecs this TV decodes in hardware, as native reports them; the codec row offers only these. */
  readonly hardwareVideoCodecs?: readonly VideoCodecPreference[];
  readonly getPlaybackReport?: (video: HTMLVideoElement, videoId: string) => {
    video: string; decoder: string; offered: string; display: string; audio: string; output: string;
    speed: string; buffer: string; dropped: string;
  } | null;
  readonly getAudioFormats?: (videoId: string) => string[];
  /** The audio format the player reports for this video, or null when unknown. */
  readonly getPlayingAudio?: (video: HTMLVideoElement, videoId: string) => string | null;
  readonly getOutputLines?: () => number | undefined;
  /** Whether the display shows HDR now; FluxVideo then lists HDR qualities. */
  readonly getSupportsHdr?: () => boolean;
  /** Moves the app to Android's picture-in-picture window; absent when this TV has none. */
  readonly enterPictureInPicture?: EnterPictureInPicture;
  readonly onSeekTo?: (targetTimeSec: number, sessionId: number) => void;
  /** Opens a queued video; returns false when it could not be opened. */
  readonly onOpenQueuedVideo?: (item: QueuedVideoItem) => boolean;
  readonly onManualSkipPrompt?: (prompt: ManualSkipPrompt) => void;
  readonly onDiagnosticError?: (message: string) => void;
  /** What plays after FluxQueue: the rest of the channel the video was chosen from. */
  readonly continuation?: {
    readonly upcoming: (count: number) => readonly QueuedVideoItem[];
    readonly next: () => boolean;
    readonly clear: () => void;
  };
  /** An ad break reached the screen while FluxShield was on. */
  readonly onAdBreak?: () => void;
  /** Seconds the requested video lasts, by its own metadata, also while an ad is on screen. */
  readonly getContentLength?: () => number | undefined;
  /** The ad joined to the video that the player declares, with its position and length. */
  readonly getStitchedAd?: (video: HTMLVideoElement) => StitchedAdProgress | undefined;
}

/**
 * Rest after remote input before the HUD returns: a VireoPlayTV choice, not a value read from the
 * TV client, long enough for a short browse of the controls to pass without the HUD on top.
 */
export const PLAYER_HUD_REST_MS = 5000;

/** Android versions by API level, for the TVs this app runs on. */
const ANDROID_VERSIONS: Readonly<Record<number, string>> = {
  24: '7', 25: '7.1', 26: '8', 27: '8.1', 28: '9', 29: '10', 30: '11', 31: '12', 32: '12', 33: '13', 34: '14', 35: '15', 36: '16',
};

function androidName(api: number | undefined): string | undefined {
  if (api === undefined) return undefined;
  return `Android ${ANDROID_VERSIONS[api] ?? `API ${api}`}`;
}

/** The next video is named this long before the current one ends, in videos long enough for it. */
const UP_NEXT_SEC = 12;
const UP_NEXT_MIN_DURATION_SEC = 60;

/** Queued videos named in the menu; the rest are counted. */
const MAX_LISTED_QUEUE = 3;

/** Longest gap between a natural end and the next session for that session to count as autoplay. */
export const AUTOPLAY_WINDOW_MS = 60_000;

const DEFAULT_BRIDGE_CONTEXT: BridgeCallContext = {
  origin: 'https://www.youtube.com',
  isTopFrame: true,
  documentVisibilityState: 'visible',
};

/**
 * Whether a seek command can act: a playback session bound to a video. Unbinding keeps the session
 * id with the phase `idle`, and a failed load cannot seek.
 */
function isSeekable(snap: PlaybackSessionSnapshot): boolean {
  return snap.sessionId > 0 && snap.phase !== 'idle' && snap.phase !== 'error';
}

/**
 * Cohesive VireoPlayTV local runtime wiring single-owner configuration, security guard,
 * FluxBridge, FluxCommand, playback session state machine, and lifecycle-managed modules.
 */
export class VireoPlayRuntime {
  public readonly config: ConfigurationStore;
  public readonly bridge: FluxBridgeClient;
  public readonly commands: FluxCommandDispatcher;
  public readonly playback: PlaybackStateMachine;
  private readonly discovery: FluxDiscovery;
  private readonly resume: FluxResume;
  /** The video that starts again when it ends, until another one plays or the app closes. */
  private repeatedVideo: string | null = null;
  private readonly discoveryDocument: Document | undefined;
  private readonly openVideo: (item: QueuedVideoItem) => boolean;
  private readonly continuation: VireoPlayRuntimeOptions['continuation'];
  /** The video the card names and the session it was shown in. */
  private upNext: { readonly videoId: string; readonly sessionId: number } | null = null;
  // The last natural end that nothing else continued; the next session within the window is autoplay.
  private autoplayEnd: { readonly videoId: string; readonly at: number } | null = null;
  private readonly playingAudio: VireoPlayRuntimeOptions['getPlayingAudio'];
  public readonly queue: FluxPlaybackQueue;
  public readonly player: MediaSessionBinding;
  public readonly registry: ModuleRegistry;
  public readonly smartSpeed: SmartSpeedModule;
  public readonly stitchedAds: StitchedAdSkipper;
  public readonly smartSkip: SmartSkipModule;
  public readonly clearView: ClearViewModule;
  public readonly display: FluxDisplayModule;
  private readonly skipBar: FluxSkipBar;
  public readonly pictureInPicture: FluxPictureInPicture;
  public readonly dim: FluxDim;
  public readonly sleep: FluxSleep;
  public readonly share: FluxShareOverlay;
  private originalAudioSessionId = 0;
  public readonly captions: FluxCaptionsModule;
  public readonly ui: FluxUIModule;
  public readonly update: FluxUpdateModule;

  private configSub: DisposeFn | null = null;
  private hudSub: DisposeFn | null = null;
  // The HUD stays clear of the TV client's own screens: it shows only on the watch route, while
  // the video plays, and after the remote has rested (the client's controls and shelves are shown
  // by remote input). A host that never reports its route keeps the earlier behavior.
  private hudOnWatch = true;
  private hudInputTimer: ReturnType<typeof setTimeout> | null = null;
  private startup: Promise<void> | undefined;
  private shutdown: Promise<void> | undefined;
  private settingsQueue = Promise.resolve();

  public constructor(options?: VireoPlayRuntimeOptions) {
    this.playingAudio = options?.getPlayingAudio;
    const getContext = options?.getBridgeContext ?? (() => DEFAULT_BRIDGE_CONTEXT);

    const storage = options?.storage ?? new InMemoryStorageAdapter();
    this.config = new ConfigurationStore(storage);
    this.discovery = new FluxDiscovery(storage);
    this.openVideo = options?.onOpenQueuedVideo ?? (() => false);
    this.continuation = options?.continuation;
    this.bridge = new FluxBridgeClient({
      ...(options?.allowedOrigins !== undefined ? { allowedOrigins: options.allowedOrigins } : {}),
      ...(options?.bridgeTransport !== undefined ? { transport: options.bridgeTransport } : {}),
    });
    this.commands = new FluxCommandDispatcher();
    this.playback = new PlaybackStateMachine();
    this.queue = new FluxPlaybackQueue(this.playback, this.openVideo);
    this.registry = new ModuleRegistry({
      onModuleError: (moduleId, op, err) => {
        const msg = err instanceof Error ? err.message : String(err);
        options?.onDiagnosticError?.(
          redactSensitiveText(`[${moduleId}:${op}] ${msg}`),
        );
      },
    });

    this.smartSpeed = new SmartSpeedModule({
      config: this.config,
      playback: this.playback,
    });
    this.stitchedAds = new StitchedAdSkipper({
      isEnabled: () => {
        const filter = this.config.get().contentFilter;
        return filter.enabled && filter.fastForwardPlayerAds;
      },
      isCounting: () => this.config.get().contentFilter.enabled,
      ...(options?.onAdBreak ? { onAdBreak: options.onAdBreak } : {}),
      playerManaged: () => this.smartSpeed.isPlayerManaged,
      ...(options?.getContentLength ? { contentLength: options.getContentLength } : {}),
      ...(options?.getStitchedAd ? { stitchedAd: options.getStitchedAd } : {}),
      holdSpeed: (held) => {
        this.smartSpeed.setHeld(held);
        if (held) this.ui.clearSkipPrompt();
        this.syncPlayerHud();
      },
    });
    this.player = new MediaSessionBinding(this.playback, this.smartSpeed, this.stitchedAds, () => this.syncPlayerHud());
    this.smartSkip = new SmartSkipModule({
      deferForAd: () => this.stitchedAds.deferContentActions(),
      config: this.config,
      playback: this.playback,
      ...(options?.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
      ...(options?.scheduler !== undefined ? { scheduler: options.scheduler } : {}),
      readMediaTime: () => {
        const video = this.player.getActiveVideo();
        if (!video || video.paused || video.seeking || video.ended || video.error) return undefined;
        return video.currentTime;
      },
      onSeekTo: options?.onSeekTo ?? ((time, sessionId) => this.player.seek(time, sessionId)),
      ...(options?.onManualSkipPrompt !== undefined
        ? { onManualPrompt: options.onManualSkipPrompt }
        : {}),
      onHighlightPrompt: (sessionId) => {
        this.ui.showSkipPrompt(this.ui.text('menu.highlight'), () => {
          this.smartSkip.goToHighlight(sessionId);
        });
      },
      onWholeVideo: (label) => this.ui.showActionToast(this.ui.text(`whole.${label}`), 8000),
      onMarks: (marks) => this.skipBar.setMarks(marks),
      onAutoSkip: (category) => {
        this.ui.showActionToast(this.ui.text('toast.skipped', {
          category: localizeSkipCategory(this.ui.getLocale(), category),
        }));
      },
    });
    this.clearView = new ClearViewModule({
      config: this.config,
      ...(options?.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
      ...(options?.resolveThumbnail !== undefined ? { resolveThumbnail: options.resolveThumbnail } : {}),
    });
    this.display = new FluxDisplayModule({
      config: this.config,
      playback: this.playback,
      bridge: this.bridge,
      getContext,
      isWatching: () => this.hudOnWatch,
      onSwitchBlocked: (fps) => {
        this.ui.showActionToast(this.ui.text('toast.frameRateBlocked', { fps: Number(fps.toFixed(3)) }), 8000);
      },
      onSeamlessUnavailable: (fps) => {
        this.ui.showActionToast(this.ui.text('toast.frameRateNotSeamless', { fps: Number(fps.toFixed(3)) }), 8000);
      },
      onRateUnavailable: (fps) => {
        this.ui.showActionToast(this.ui.text('toast.frameRateNoMode', { fps: Number(fps.toFixed(3)) }), 8000);
      },
    });
    const doc =
      options?.document !== undefined
        ? options.document
        : typeof document !== 'undefined'
          ? document
          : null;
    this.discoveryDocument = doc ?? undefined;
    this.captions = new FluxCaptionsModule({ config: this.config, document: doc });
    this.pictureInPicture = new FluxPictureInPicture({
      getVideo: () => this.player.getActiveVideo(),
      enter: options?.enterPictureInPicture,
    });
    this.dim = new FluxDim({
      document: doc,
      playback: this.playback,
      getDimAfterMinutes: () => this.config.get().display.dimAfterMinutes,
    });
    const isAdShowing = (): boolean =>
      findAdStateElement(this.player.getActiveVideo())?.classList?.contains('ad-showing') ?? false;
    this.resume = new FluxResume({
      storage,
      isEnabled: () => this.config.get().ui.resumePosition,
      isHeld: () => this.smartSpeed.isPlayerManaged || this.stitchedAds.isActive() || isAdShowing(),
      getContentLength: options?.getContentLength ?? (() => undefined),
      seek: options?.onSeekTo ?? ((time, sessionId) => this.player.seek(time, sessionId)),
      onResume: (seconds) => this.ui.showActionToast(this.ui.text('resume.at', { time: formatPosition(seconds) })),
    });
    this.sleep = new FluxSleep({
      playback: this.playback,
      getVideo: () => this.player.getActiveVideo(),
      isAdShowing,
      darken: () => {
        if (doc?.visibilityState !== 'hidden') this.dim.showBlackScreen(true);
      },
      isDark: () => this.dim.getState() === 'black',
      brighten: () => this.dim.restore(),
      onWarning: () => this.ui.showActionToast(this.ui.text('sleep.warning'), 8000),
      onDone: () => this.ui.refreshDisplayChoices(),
    });
    this.share = new FluxShareOverlay(doc);
    this.skipBar = new FluxSkipBar({ document: doc, isAdShowing });
    this.ui = new FluxUIModule({
      getAudioLanguages: () => uniqueAudioLanguages(findPlayerApi(this.player.getActiveVideo())),
      getChoiceEnv: () => {
        const outputLines = options?.getOutputLines?.();
        return {
          ...(outputLines !== undefined ? { outputLines } : {}),
          supportsHdr: options?.getSupportsHdr?.() === true,
        };
      },
      getVersionLabel: () => {
        const available = this.availableVersion();
        return available ? this.ui.text('update.availableShort', { version: available }) : options?.appVersion ?? '';
      },
      isInputBlocked: () => this.share.isOpen() || this.dim.getState() !== 'off',
      config: this.config,
      bridge: this.bridge,
      getContext,
      ...(options?.document !== undefined ? { document: options.document } : {}),
      extraItems: [
        actionItem('discover.clear', 'Backup', 'Clear playback history',
          'Forget all local plays on this TV', async () => {
            try {
              await this.discovery.clear();
              await this.resume.clear();
              return this.ui.text('discover.cleared');
            } catch {
              return this.ui.text('discover.clearFailed');
            }
          }, { keepOpen: true, exclusive: true, confirm: true }),
        infoItem('playback.queue', 'PlaybackMore', 'Up next', 'Videos waiting to play', () => {
          const pending = [...this.queue.getPending(), ...(this.continuation?.upcoming(100) ?? [])];
          if (pending.length === 0) return this.ui.text('queue.empty');
          const shown = pending.slice(0, MAX_LISTED_QUEUE).map((item, index) => `${index + 1}. ${item.title ?? item.videoId}`);
          const more = pending.length - shown.length;
          return [...shown, ...(more > 0 ? [`+${more}`] : [])].join('  ·  ');
        }),
        actionItem('playback.playQueue', 'PlaybackMore', 'Play queue',
          'Starts the next queued video, also when nothing is playing', () => {
            const opened = this.playNext();
            this.syncPlayerHud();
            return Promise.resolve(opened ? null : this.ui.text('panel.actionFailed'));
          }, { unavailable: () => (this.hasNext() ? null : 'queue.empty') }),
        actionItem('playback.clearQueue', 'PlaybackMore', 'Clear queue',
          'Removes every queued video; the current one keeps playing', () => {
            this.queue.clear();
            this.continuation?.clear();
            this.clearUpNext();
            this.syncPlayerHud();
            return Promise.resolve(this.ui.text('queue.cleared'));
          }, {
            keepOpen: true,
            confirm: true,
            unavailable: () => (this.hasNext() ? null : 'queue.empty'),
          }),
        ...codecItems(options?.hardwareVideoCodecs ?? []),
        infoItem(
          'playback.videoState',
          'VideoMore',
          'Playing video',
          'What plays now: resolution, HDR and the qualities in this video',
          () => {
            const video = this.player.getActiveVideo();
            const { videoId } = this.playback.getSnapshot();
            const report = video && videoId && options?.getPlaybackReport?.(video, videoId);
            return report ? `${this.ui.text('playback.videoState', report)} · ${this.ui.text('playback.connection', report)}` : this.ui.text('playback.infoUnavailable');
          },
        ),
        infoItem(
          'playback.audioInfo',
          'AudioMore',
          'Audio in this video',
          'What plays now, how the sound goes out and the formats in this video',
          () => {
            const { videoId } = this.playback.getSnapshot();
            const formats = videoId ? options?.getAudioFormats?.(videoId) : undefined;
            const video = this.player.getActiveVideo();
            const report = video && videoId && options?.getPlaybackReport?.(video, videoId);
            if (report) return this.ui.text('playback.audioState', {
              audio: report.audio, output: report.output, offered: formats?.slice(0, 8).join(', ') || '—',
            });
            if (!formats?.length) return this.ui.text('audio.unknown');
            return this.ui.text('audio.available', { total: formats.length, formats: formats.join('  ·  ') });
          },
        ),
        infoItem('update.status', 'Updates', 'Installed version', 'The one you use, and whether a newer one is available', () => {
          const version = options?.appVersion;
          if (!version) return this.ui.text('update.unknownVersion');
          const { result, checkedAtMs, failed } = this.update.getState();
          const available = this.availableVersion() ?? result?.availableVersion;
          const time = formatClockText(new Date(checkedAtMs), this.config.get().ui.clock24Hour, this.ui.getLocale());
          return `${version}  ·  ${
            available ? this.ui.text('update.availableShort', { version: available })
              : failed ? this.ui.text('update.stateFailed')
                : result ? this.ui.text('update.stateCurrent', { time })
                  : this.ui.text('update.stateUnchecked')}`;
        }),
        actionItem(
          'update.checkNow',
          'Updates',
          'Check for updates',
          'Checks for a newer official release and offers to update',
          async (signal) => {
            if (options?.resumePendingUpdate?.()) return null;
            const version = options?.appVersion;
            if (version) this.ui.showActionToast(this.ui.text('update.checking'), 60_000);
            const result = await this.update.checkForUpdate(signal, true);
            if (signal?.aborted) return null;
            switch (result.status) {
              case 'update_available':
              case 'not_modified':
                if (result.update && this.ui.getView() === 'Updates' && options?.showUpdateDialog?.()) {
                  return this.ui.text('update.installOffered', { version: result.update.version });
                }
                return result.update
                  ? this.ui.text('update.available', { version: result.update.version, installed: version ?? '' })
                  : this.ui.text('update.upToDate', { version: version ?? '' });
              case 'no_compatible_apk':
                return this.ui.text('update.noCompatibleApk', { version: result.availableVersion ?? '' });
              case 'up_to_date':
                return this.ui.text('update.upToDate', { version: version ?? '' });
              case 'disabled':
                return this.ui.text('update.disabled');
              default:
                if (result.reason === 'Aborted') {
                  this.ui.clearActionToast();
                  return null;
                }
                return result.reason === 'Installed version unknown' || !version
                  ? this.ui.text('update.unknownVersion')
                  : this.ui.text('update.failed', { version });
            }
          },
          {
            keepOpen: true,
            exclusive: true,
            getCopy: () => {
              const version = options?.showUpdateDialog && this.availableVersion();
              return version
                ? { label: this.ui.text('update.install', { version }), description: this.ui.text('update.installHelp') }
                : null;
            },
          },
        ),
        actionItem(
          'display.pictureInPicture',
          'PlaybackMore',
          'Picture-in-picture',
          'Shrinks the app to a small window over the TV home screen',
          async () => {
            const result = await this.pictureInPicture.enter();
            return result === 'entered' ? null : this.ui.text(`pip.${result}`);
          },
          { unavailable: () => (this.pictureInPicture.isSupported() ? null : 'pip.unsupported') },
        ),
        actionItem(
          'display.blackScreen',
          'PlaybackMore',
          'Screen off',
          'Audio keeps playing; press any key to return',
          () => Promise.resolve(this.dim.showBlackScreen() ? null : this.ui.text('dim.unavailable')),
        ),
        inRow(choiceItem(
          'playback.sleep',
          'PlaybackMore',
          'Sleep timer',
          'Pauses the video and leaves the screen black. Lasts until the app closes',
          () => this.sleep.getChoice() !== 'off',
          () => sleepValue(this.sleep.getChoice()),
          () => SLEEP_CHOICES.map((choice) => ({
            value: sleepValue(choice),
            selected: choice === this.sleep.getChoice(),
            apply: (s) => s,
            run: () => this.setSleep(choice),
          })),
        ), 'all', true),
        actionItem(
          'smartSpeed.channelRate',
          'PlaybackMore',
          'Speed for this channel',
          'Remembers the current speed for this channel, or removes it',
          async () => {
            const { channelId, playbackRate } = this.playback.getSnapshot();
            if (!channelId) return this.ui.text('channel.unknown');
            if (await this.smartSpeed.clearChannelRate(channelId)) return this.ui.text('speed.channelCleared');
            const saved = await this.smartSpeed.setPlaybackRate(playbackRate, channelId);
            return this.ui.text('speed.channelSaved', { rate: saved });
          },
          {
            keepOpen: true,
            getSwitch: (s) => {
              const channelId = this.playback.getSnapshot().channelId?.trim();
              return channelId ? s.smartSpeed.channelRates[channelId] !== undefined : false;
            },
            unavailable: () => (this.playback.getSnapshot().channelId ? null : 'channel.unknown'),
          },
        ),
        actionItem(
          'playback.repeat',
          'PlaybackMore',
          'Repeat this video',
          'Starts it again when it ends, until you change video',
          () => {
            const { videoId } = this.playback.getSnapshot();
            if (!videoId) return Promise.resolve(this.ui.text('repeat.noVideo'));
            this.repeatedVideo = this.isRepeating() ? null : videoId;
            this.syncUpNext(this.playback.getSnapshot());
            return Promise.resolve(this.ui.text(this.repeatedVideo ? 'repeat.on' : 'repeat.off'));
          },
          {
            keepOpen: true,
            getSwitch: () => this.isRepeating(),
            unavailable: () => (this.playback.getSnapshot().videoId ? null : 'repeat.noVideo'),
          },
        ),
        actionItem(
          'playback.share',
          'PlaybackMore',
          'Share this video',
          'Shows a QR code to open it on your phone',
          () => {
            const videoId = this.playback.getSnapshot().videoId;
            if (!videoId) return Promise.resolve(this.ui.text('share.noVideo'));
            const shown = this.share.show(videoId, this.ui.text('share.caption'), { hint: this.ui.text('share.hint') });
            return Promise.resolve(shown ? null : this.ui.text('share.unavailable'));
          },
        ),
        actionItem(
          'support.report',
          'Support',
          'Report a problem',
          'Opens a report on your phone with the data of this TV',
          () => this.showSupportCode('support.report', (title, details) =>
            this.share.showReport({
              version: options?.appVersion, android: androidName(options?.androidApi), abi: options?.abi,
            }, title, details)),
        ),
        infoItem('support.device', 'Support', 'This TV', 'What support needs to know about it', () => {
          const lines = options?.getOutputLines?.();
          const codecs = options?.hardwareVideoCodecs ?? [];
          return [
            options?.appVersion,
            androidName(options?.androidApi),
            options?.abi,
            lines ? `${lines}p` : null,
            options?.getSupportsHdr?.() ? 'HDR' : null,
            codecs.length > 0 ? codecs.map((codec) => codec.toUpperCase()).join('/') : null,
          ].filter(Boolean).join('  ·  ') || this.ui.text('support.deviceUnknown');
        }),
        actionItem(
          'support.donate',
          'Support',
          'Donate with PayPal',
          'A voluntary contribution, from your phone',
          () => this.showSupportCode('support.donate', (title, details) =>
            this.share.showLink(SUPPORT_URL, title, details)),
        ),
        actionItem(
          'support.recommend',
          'Support',
          'Recommend the app',
          'A code with the official download, for another person or TV',
          () => this.showSupportCode('support.recommend', (title, details) =>
            this.share.showLink(RELEASE_URL, title, details)),
        ),
        actionItem(
          'support.repository',
          'Support',
          'Source code',
          'The official repository: code, licenses and releases',
          () => this.showSupportCode('support.repository', (title, details) =>
            this.share.showLink(REPOSITORY_URL, title, details)),
        ),
        actionItem(
          'contentFilter.hideChannel',
          'Hidden',
          'Hide this channel',
          'Removes its videos from home, search and suggestions, or shows them again',
          async () => {
            const { channelId } = this.playback.getSnapshot();
            if (!channelId) return this.ui.text('channel.unknown');
            // Decided inside the queued update, so repeated presses toggle from the stored list.
            let outcome: 'shown' | 'hidden' | 'full' = 'full';
            await this.config.update((current) => {
              const list = current.contentFilter.hiddenChannels;
              if (list.includes(channelId)) {
                outcome = 'shown';
                return {
                  ...current,
                  contentFilter: { ...current.contentFilter, hiddenChannels: list.filter((id) => id !== channelId) },
                };
              }
              if (list.length >= MAX_HIDDEN_CHANNELS) return current;
              outcome = 'hidden';
              return { ...current, contentFilter: { ...current.contentFilter, hiddenChannels: [...list, channelId] } };
            });
            if (outcome === 'full') return this.ui.text('channel.hiddenLimit', { max: MAX_HIDDEN_CHANNELS });
            if (outcome === 'shown') return this.ui.text('channel.shown');
            return this.ui.text('channel.hidden');
          },
          {
            keepOpen: true,
            getSwitch: (s) => {
              const { channelId } = this.playback.getSnapshot();
              return channelId ? s.contentFilter.hiddenChannels.includes(channelId) : false;
            },
            unavailable: () => (this.playback.getSnapshot().channelId ? null : 'channel.unknown'),
          },
        ),
        actionItem(
          'contentFilter.showHiddenChannels',
          'Hidden',
          'Show hidden channels',
          'Shows every hidden channel again',
          async () => {
            let count = 0;
            await this.config.update((current) => {
              count = current.contentFilter.hiddenChannels.length;
              return count === 0
                ? current
                : { ...current, contentFilter: { ...current.contentFilter, hiddenChannels: [] } };
            });
            return count === 0
              ? this.ui.text('channel.noneHidden')
              : this.ui.text(count === 1 ? 'channel.shown' : 'channel.hiddenCleared', { count });
          },
          {
            keepOpen: true,
            confirm: true,
            unavailable: (s) => (s.contentFilter.hiddenChannels.length === 0 ? 'channel.noneHidden' : null),
          },
        ),
        infoItem(
          'contentFilter.ruleVersion',
          'Activity',
          'Rule version',
          'Shows which FluxShield rule generation is active',
          async () => {
            // Lets a device round confirm the active rules from the TV itself, without a computer.
            const result = await this.bridge.readSettings(getContext());
            const generation = result.ok ? result.data['contentEngineGeneration'] : undefined;
            if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation <= 0) {
              return this.ui.text('rules.notLoaded');
            }
            return generation === 1
              ? this.ui.text('rules.packaged')
              : this.ui.text('rules.generation', { generation });
          },
        ),
        infoItem(
          'contentFilter.activity',
          'Activity',
          'Activity since start',
          'Counts what FluxShield did since the app started. The numbers stay on this TV',
          async () => {
            const result = await this.bridge.readSettings(getContext());
            const count = readEngineCounters(result.ok ? result.data['contentEngineCounters'] : undefined);
            if (!count) return this.ui.text('shield.unavailable');
            const skipped = SKIP_REASONS.filter((name) => count(name) > 0)
              .map((name) => this.ui.text(`shield.${name}`, { count: count(name) }));
            return this.ui.text('shield.activity', {
              examined: count('requestsExamined'),
              blocked: count('requestsBlocked'),
              marked: count('requestsMarked'),
              cleaned: count('responsesCleaned'),
              player: count('playerResponsesCleaned'),
              unmatched: count('responsesUnmatched'),
              capped: count('streamWaitsCapped'),
              servers: count('mediaHostChanges'),
              ads: this.stitchedAds.adBreaksShown,
              skipped: skipped.join(', ') || this.ui.text('shield.noneSkipped'),
            });
          },
        ),
        actionItem(
          'smartSkip.channelExemption',
          'SkipMore',
          'Skips on this channel',
          "Turns segment skipping on or off for the current video's channel",
          async () => {
            const { channelId } = this.playback.getSnapshot();
            if (!channelId) return this.ui.text('channel.unknown');
            // Decided inside the queued update, so repeated presses toggle from the stored list.
            let exempt = false;
            let full = false;
            await this.config.update((current) => {
              const list = current.smartSkip.channelAllowlist;
              exempt = list.includes(channelId);
              full = !exempt && list.length >= MAX_SKIP_EXEMPTIONS;
              if (full) return current;
              return {
                ...current,
                smartSkip: {
                  ...current.smartSkip,
                  channelAllowlist: exempt ? list.filter((id) => id !== channelId) : [...list, channelId],
                },
              };
            });
            if (full) return this.ui.text('skip.channelLimit', { max: MAX_SKIP_EXEMPTIONS });
            return this.ui.text(exempt ? 'skip.channelIncluded' : 'skip.channelExempt');
          },
          {
            keepOpen: true,
            // On while this channel's segments are skipped, as the row's name says.
            getSwitch: (s) => {
              const { channelId } = this.playback.getSnapshot();
              return channelId ? !s.smartSkip.channelAllowlist.includes(channelId) : false;
            },
            unavailable: () => (this.playback.getSnapshot().channelId ? null : 'channel.unknown'),
          },
        ),
        actionItem(
          'ui.restoreSettings',
          'Backup',
          'Restore previous settings',
          'Returns to the settings saved before the last full change',
          async () =>
            this.ui.text((await this.config.restoreBackup()) ? 'vault.restored' : 'vault.noBackup'),
          { keepOpen: true, confirm: true },
        ),
        actionItem(
          'ui.resetSettings',
          'Backup',
          'Reset settings',
          'Returns to the initial values; Restore undoes it',
          async () => {
            await this.config.reset();
            return this.ui.text('vault.reset');
          },
          { keepOpen: true, confirm: true },
        ),
      ],
    });
    this.update = new FluxUpdateModule({
      config: this.config,
      ...(options?.appVersion !== undefined ? { currentVersion: options.appVersion } : {}),
      ...(options?.abi !== undefined ? { abi: options.abi } : {}),
      ...(options?.fetchFn !== undefined ? { fetchFn: options.fetchFn } : {}),
    });

    for (const key of featureKeys) {
      this.registry.register(this[key]);
    }
    this.registerCoreCommands(options?.onSeekTo);
  }

  public async start(): Promise<void> {
    if (this.shutdown) {
      throw new Error('VireoPlayRuntime is disposed');
    }
    this.startup ??= this.initialize().catch((error: unknown) => {
      this.configSub?.();
      this.configSub = null;
      this.startup = undefined;
      throw error;
    });
    return this.startup;
  }

  public dispose(): Promise<void> {
    this.shutdown ??= this.releaseResources();
    return this.shutdown;
  }

  private registerCoreCommands(
    onSeekTo?: (targetTimeSec: number, sessionId: number) => void,
  ): void {
    const seekFn = onSeekTo ?? ((time, sessionId) => this.player.seek(time, sessionId));

    this.commands.register<number, boolean>({
      id: 'seek.toPercent',
      description: 'FluxSeek: jump to a percentage of the bound video when number keys are on',
      validateArgs: (args): args is number =>
        typeof args === 'number' && Number.isInteger(args) && args >= 0 && args <= 90,
      execute: (percent) => {
        const snap = this.playback.getSnapshot();
        const duration = snap.durationSec;
        if (
          !this.config.get().ui.numberKeySeek || !isSeekable(snap) ||
          duration === null || !Number.isFinite(duration) || duration <= 0
        ) {
          return false;
        }
        seekFn((duration * percent) / 100, snap.sessionId);
        this.ui.showActionToast(this.ui.text('toast.seekPercent', { percent }));
        return true;
      },
    });

    this.commands.register<number, boolean>({
      id: 'playback.seekBy',
      description: 'Seek active playback session by relative delta in seconds',
      validateArgs: (args): args is number => typeof args === 'number' && Number.isFinite(args),
      execute: (deltaSec) => {
        const snap = this.playback.getSnapshot();
        if (!isSeekable(snap)) return false;
        const target = Math.max(0, snap.currentTimeSec + deltaSec);
        seekFn(target, snap.sessionId);
        return true;
      },
    });

    this.commands.register<undefined, boolean>({
      id: 'skip.undo',
      description: 'Undo last automatic segment skip',
      execute: () => {
        const undone = this.smartSkip.undoLastSkip();
        if (undone) {
          this.ui.showActionToast(this.ui.text('toast.skipRestored'));
        }
        return undone;
      },
    });

    this.commands.register<undefined, boolean>({
      id: 'skip.highlight',
      description: 'Jump to the highlight of the playing video',
      execute: () => this.smartSkip.goToHighlight(),
    });

    this.commands.register<undefined, boolean>({
      id: 'ui.toggleSettings',
      description: 'Toggle VireoPlayTV settings overlay',
      execute: () => {
        this.ui.toggle();
        return this.ui.isOpen();
      },
    });

    this.commands.register<{ readonly item: string }, boolean>({
      id: 'ui.openChoice',
      description: 'Open the VireoPlayTV list of a quality or audio format row',
      validateArgs: (args): args is { readonly item: string } =>
        isRecord(args) && typeof args['item'] === 'string' && PLAYER_MENU_CHOICES.has(args['item']),
      execute: ({ item }) => this.ui.openChoiceList(item),
    });

    this.commands.register<{ readonly item: PlayerMenuAction }, Promise<boolean>>({
      id: 'ui.runAction',
      description: "Run a VireoPlayTV action chosen in the player's own settings",
      validateArgs: (args): args is { readonly item: PlayerMenuAction } =>
        isRecord(args) && PLAYER_MENU_ACTIONS.some((id) => id === args['item']),
      execute: ({ item }) => this.ui.runActionById(item),
    });

    this.commands.register<{ readonly item: string; readonly value: string }, boolean>({
      id: 'ui.setChoice',
      description: "Store a quality or audio format chosen in the player's own settings",
      validateArgs: (args): args is { readonly item: string; readonly value: string } =>
        isRecord(args) && typeof args['item'] === 'string' && PLAYER_SETTING_CHOICES.has(args['item']) &&
        typeof args['value'] === 'string' && args['value'].length <= 32,
      execute: ({ item, value }) => this.ui.applyChoice(item, value),
    });

    this.commands.register<undefined, boolean>({
      id: 'playback.next',
      description: 'Advance to next item in playback queue',
      execute: () => {
        const advanced = this.playNext();
        this.syncPlayerHud();
        return advanced;
      },
    });

    this.commands.register<undefined, boolean>({
      id: 'playback.previous',
      description: 'Return to previous item in playback queue',
      execute: () => {
        const moved = this.queue.previous();
        this.syncPlayerHud();
        return moved;
      },
    });

    const isValidQueuePayload = (
      args: unknown,
    ): args is { readonly videoId: string; readonly title?: string } => {
      if (typeof args !== 'object' || args === null || Array.isArray(args)) {
        return false;
      }
      const rec = args as Record<string, unknown>;
      if (typeof rec['videoId'] !== 'string' || !VIDEO_ID.test(rec['videoId'])) {
        return false;
      }
      if (rec['title'] !== undefined && (typeof rec['title'] !== 'string' || rec['title'].length > 200)) {
        return false;
      }
      return true;
    };

    this.commands.register<{ readonly videoId: string; readonly title?: string }, boolean>({
      id: 'queue.enqueue',
      description: 'Append video to Flux playback queue',
      validateArgs: isValidQueuePayload,
      execute: (item) => {
        const added = this.queue.add(this.withTitle(item));
        if (added) this.syncPlayerHud();
        this.ui.showActionToast(added
          ? this.ui.text('toast.queueAdded', { count: this.queue.getPending().length })
          : this.ui.text('toast.queueFull'));
        return added;
      },
    });

    this.commands.register<{ readonly videoId: string; readonly title?: string }, boolean>({
      id: 'queue.playNext',
      description: 'Insert video next in Flux playback queue',
      validateArgs: isValidQueuePayload,
      execute: (item) => {
        const added = this.queue.insertNext(this.withTitle(item));
        if (added) this.syncPlayerHud();
        this.ui.showActionToast(this.ui.text(added ? 'toast.queueNext' : 'toast.queueFull'));
        return added;
      },
    });

    this.commands.register<undefined, string>({
      id: 'update.check',
      description: 'Check official VireoPlayTV releases for updates',
      execute: async () => {
        const res = await this.update.checkForUpdate();
        if (res.status === 'update_available' && res.update?.version) {
          this.ui.showActionToast(this.ui.text('toast.update', { version: res.update.version }), 8000);
        }
        return res.status;
      },
    });
  }

  /**
   * Applies track preferences at most once per playback session, so a
   * track the user then chooses in the player is kept. Returns null when there is nothing to do.
   */
  public applyOriginalAudio(formats?: readonly unknown[]): OriginalAudioResult | null {
    const { audioLanguage, preferOriginalAudio } = this.config.get().smartSpeed;
    if (!preferOriginalAudio && audioLanguage === 'auto') return null;
    const sessionId = this.playback.getSnapshot().sessionId;
    if (sessionId === 0 || sessionId === this.originalAudioSessionId) return null;
    const result = selectOriginalAudio(findPlayerApi(this.player.getActiveVideo()), audioLanguage, preferOriginalAudio, formats);
    if (result !== 'pending') this.originalAudioSessionId = sessionId;
    if (result === 'switched' && audioLanguage === 'auto') this.ui.showActionToast(this.ui.text('toast.originalAudio'));
    return result;
  }

  private setSleep(choice: FluxSleepChoice): void {
    if (choice === this.sleep.getChoice()) return;
    this.sleep.set(choice);
    if (choice === 'off') {
      this.ui.clearActionToast();
      return;
    }
    const time = choice === 'end' ? '' : formatClockText(
      new Date(Date.now() + choice * 60_000), this.config.get().ui.clock24Hour, this.ui.getLocale());
    this.ui.showActionToast(time ? this.ui.text('sleep.at', { time }) : this.ui.text('sleep.atEnd'));
  }

  /** Reports whether the host shows the watch route; the HUD is hidden elsewhere. */
  public setPlayerHudRoute(onWatch: boolean): void {
    if (this.hudOnWatch === onWatch) return;
    this.hudOnWatch = onWatch;
    if (!onWatch) {
      this.resume.leave();
      this.display.leavePlayback();
      this.clearUpNext();
    }
    this.syncPlayerHud();
  }

  /** Whether the open video starts again when it ends. */
  public isRepeating(): boolean {
    return this.repeatedVideo !== null && this.repeatedVideo === this.playback.getSnapshot().videoId;
  }

  /** Whether FluxQueue or the channel has a video to play after this one. */
  public hasNext(): boolean {
    return this.queue.getPending().length > 0 || (this.continuation?.upcoming(1).length ?? 0) > 0;
  }

  /** Opens the next queued video, or the next one of the channel. */
  public playNext(): boolean {
    return this.queue.getPending().length > 0 ? this.queue.next() : this.continuation?.next() ?? false;
  }

  private clearUpNext(): void {
    if (!this.upNext) return;
    this.upNext = null;
    this.ui.clearUpNext();
  }

  /** Names the next video over the end of this one, and until that one plays. */
  private syncUpNext({ sessionId, phase, currentTimeSec, durationSec, playbackRate }: PlaybackSessionSnapshot): void {
    const shown = this.upNext;
    if (shown && shown.sessionId !== sessionId) {
      if (phase === 'playing' || phase === 'error') this.clearUpNext();
      return;
    }
    if (phase === 'idle' || phase === 'ended') return;
    const near = durationSec !== null && durationSec >= UP_NEXT_MIN_DURATION_SEC && currentTimeSec > 0 &&
      durationSec - currentTimeSec <= UP_NEXT_SEC * Math.max(1, playbackRate) && !this.stitchedAds.isActive() &&
      !this.isRepeating();
    if (!near) {
      this.clearUpNext();
      return;
    }
    const next = this.queue.getPending()[0] ?? this.continuation?.upcoming(1)[0];
    if (next?.videoId === shown?.videoId) return;
    this.clearUpNext();
    if (!next) return;
    this.upNext = { videoId: next.videoId, sessionId };
    this.ui.showUpNext(next);
  }

  /** The client's menu names only the video; its title comes from the card the menu was opened on. */
  private withTitle(item: QueuedVideoItem): QueuedVideoItem {
    const title = item.title ?? (this.discoveryDocument && findCardTitle(this.discoveryDocument, item.videoId));
    return title ? { ...item, title } : item;
  }

  /**
   * A video ended and the host will continue on its own (no queue, channel row or explicit playlist).
   * The next session within AUTOPLAY_WINDOW_MS without remote input is then the host's autoplay.
   */
  public noteAutoplayEnd(videoId: string): void {
    this.autoplayEnd = { videoId, at: Date.now() };
  }

  /** Remote input: a session that follows is the user's choice, never replaced. */
  public noteDiscoveryInput(): void {
    this.autoplayEnd = null;
  }

  /** A card was selected: keep that screen's cards as the source of fresh replacements. */
  public captureDiscoveryPool(): void {
    if (this.discoveryDocument) {
      this.discovery.capturePool(discoveryCards(this.discoveryDocument));
    }
  }

  // Host autoplay that lands on a video already played is replaced by a fresh card from the
  // current screen or the screen the user chose from. Otherwise the host's choice stands.
  private freshenAutoplay(videoId: string): void {
    const end = this.autoplayEnd;
    this.autoplayEnd = null;
    // Local history loads on the first session, well before any autoplay can follow it.
    void this.discovery.load();
    const automatic = end !== null && end.videoId !== videoId && Date.now() - end.at <= AUTOPLAY_WINDOW_MS;
    const repeat = automatic && this.discovery.isRepeat(videoId);
    this.discovery.notePlay(videoId);
    if (!repeat || this.queue.getCurrentIndex() + 1 < this.queue.getItems().length) return;
    const excluded = [videoId, end.videoId, ...this.queue.getItems().map((item) => item.videoId)];
    const cards = this.discoveryDocument ? discoveryCards(this.discoveryDocument) : [];
    const pick = this.discovery.pick(cards, excluded);
    if (pick) this.openVideo({ videoId: pick });
  }

  /** Remote input: hide the HUD until the remote has rested for PLAYER_HUD_REST_MS. */
  public notePlayerHudInput(): void {
    const resting = this.hudInputTimer === null;
    if (this.hudInputTimer !== null) clearTimeout(this.hudInputTimer);
    this.hudInputTimer = setTimeout(() => {
      this.hudInputTimer = null;
      this.syncPlayerHud();
    }, PLAYER_HUD_REST_MS);
    if (resting) this.syncPlayerHud();
  }

  /** The newer version the last check can offer for this installation. */
  private availableVersion(): string | undefined {
    return this.update.getState().result?.update?.version;
  }

  /** Shows a code of the Support page; closing it returns to its row. */
  private showSupportCode(
    row: 'support.report' | 'support.donate' | 'support.recommend' | 'support.repository',
    show: (title: string, details: ShareDetails) => boolean,
  ): Promise<string | null> {
    const shown = show(this.ui.itemLabel(row), {
      text: this.ui.text(`${row}.text`),
      hint: this.ui.text('share.hint'),
      onDismiss: () => this.ui.openAtRow(row),
    });
    return Promise.resolve(shown ? null : this.ui.text('share.unavailable'));
  }

  public syncPlayerHud(): void {
    const snap = this.playback.getSnapshot();
    const queueItems = this.queue.getItems();
    const { showResolution, showAudio } = this.config.get().ui;
    const video = showResolution || showAudio ? this.player.getActiveVideo() : null;
    const videoId = snap.videoId;
    this.ui.updatePlayerHud({
      active: !this.stitchedAds.isActive() && this.hudOnWatch && this.hudInputTimer === null && snap.sessionId > 0 &&
        snap.phase !== 'idle' && snap.phase !== 'ended' && snap.phase !== 'paused',
      playbackRate: snap.playbackRate,
      queueIndex: this.queue.getCurrentIndex(),
      queueTotal: queueItems.length,
      requestedFrameRate: this.display.getRequestedFps(),
      qualityLabel: showResolution && video && video.videoWidth > 0 && video.videoHeight > 0
        ? `${video.videoWidth}×${video.videoHeight}` : null,
      audioLabel: showAudio && video && videoId ? this.playingAudio?.(video, videoId) ?? null : null,
    });
  }

  private async initialize(): Promise<void> {
    await this.config.load();
    if (this.shutdown) {
      return;
    }
    await this.registry.initializeAll();
    if (this.shutdown) {
      return;
    }

    this.hudSub = this.playback.on('stateChanged', ({ previous, current }) => {
      this.discovery.observe(previous, current);
      this.resume.observe(previous, current);
      if (current.videoId && current.videoId !== this.repeatedVideo) this.repeatedVideo = null;
      this.skipBar.onPlayback(current);
      this.syncUpNext(current);
      if (previous.sessionId !== current.sessionId && current.videoId) this.freshenAutoplay(current.videoId);
      if (previous.sessionId !== current.sessionId || previous.phase !== current.phase ||
          previous.playbackRate !== current.playbackRate) {
        this.syncPlayerHud();
      }
    });

    this.configSub = this.config.onChange(({ previous, current }) => {
      const changed = featureKeys.filter((key) => isModuleOn(previous, key) !== isModuleOn(current, key));
      if (changed.length > 0) {
        this.queueModuleEnablement(current, changed);
      }
      if (previous.ui.showResolution !== current.ui.showResolution || previous.ui.showAudio !== current.ui.showAudio) {
        this.syncPlayerHud();
      }
      if (previous.display.dimAfterMinutes !== current.display.dimAfterMinutes) {
        this.dim.refresh();
      }
      if (
        previous.contentFilter.enabled !== current.contentFilter.enabled ||
        previous.contentFilter.fastForwardPlayerAds !== current.contentFilter.fastForwardPlayerAds
      ) {
        this.stitchedAds.syncVideo(this.player.getActiveVideo());
      }
    });
    await this.queueModuleEnablement(this.config.get());
  }

  private async releaseResources(): Promise<void> {
    this.player.unbind();
    this.hudSub?.();
    this.hudSub = null;
    if (this.hudInputTimer !== null) clearTimeout(this.hudInputTimer);
    this.hudInputTimer = null;
    this.configSub?.();
    this.configSub = null;
    await this.startup?.catch(() => undefined);
    await this.settingsQueue;
    try {
      await this.registry.disposeAll();
    } finally {
      this.skipBar.dispose();
      this.sleep.dispose();
      this.dim.dispose();
      this.share.dispose();
      this.queue.dispose();
      this.commands.dispose();
      this.playback.dispose();
      this.config.dispose();
    }
  }

  /** Resolves once module enablement queued by configuration changes so far has finished. */
  public async whenModulesSettled(): Promise<void> {
    // Configuration listeners run in order; let the runtime's own listener queue its transition first.
    await Promise.resolve();
    await this.settingsQueue;
  }

  private queueModuleEnablement(
    settings: VireoPlaySettings,
    keys: readonly FeatureKey[] = featureKeys,
  ): Promise<void> {
    const transition = this.settingsQueue.then(async () => {
      if (!this.shutdown) {
        for (const key of keys) {
          await this.registry.setEnabled(this[key].id, isModuleOn(settings, key));
        }
      }
    });
    // Keep the queue usable after a failed transition.
    this.settingsQueue = transition.catch(() => undefined);
    return transition;
  }
}

/** A position as the player's clock shows it. */
function formatPosition(seconds: number): string {
  const [hours, minutes, rest] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const tail = String(rest).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${tail}` : `${minutes}:${tail}`;
}

/** The name of a sleep choice in the menu. */
function sleepValue(choice: FluxSleepChoice): string {
  return choice === 'end' ? 'sleep-end' : choice === 'off' ? 'off' : `${choice} min`;
}

/** English names of the selectable codecs; the list shows these, and Auto is localized. */
const CODEC_LABELS: Readonly<Record<VideoCodecPreference, string>> = {
  auto: 'auto',
  av1: 'AV1',
  vp9: 'VP9',
  avc: 'AVC',
};

/**
 * The codec preference native should enforce on this TV: the stored choice when this TV decodes
 * it in hardware, otherwise automatic. A choice restored from another TV's backup, or one whose
 * hardware decoder is no longer reported, must not force a software decoder. AV1 is the player's
 * own first choice, so preferring it is automatic.
 */
export function effectiveVideoCodec(
  preference: VideoCodecPreference,
  hardware: readonly VideoCodecPreference[],
): VideoCodecPreference {
  return preference !== 'auto' && preference !== 'av1' && hardware.includes(preference) ? preference : 'auto';
}

/**
 * Codec row of the Video page's advanced settings. Always shown; its choices are Auto plus the hardware codecs native
 * reports other than AV1, so a TV that reports none offers only Auto. The stored choice is never
 * rewritten here.
 */
function codecItems(hardware: readonly VideoCodecPreference[]): ReturnType<typeof listItem>[] {
  const choices: readonly VideoCodecPreference[] = ['auto', ...hardware.filter((codec) => effectiveVideoCodec(codec, hardware) !== 'auto')];
  return [
    inRow(listItem(
      'smartSpeed.preferredCodec',
      'VideoMore',
      'Preferred codec',
      'From the next video, prefer a compatible format at the same resolution and frame rate',
      (s) => effectiveVideoCodec(s.smartSpeed.preferredCodec, hardware) !== 'auto',
      () => choices,
      (s) => effectiveVideoCodec(s.smartSpeed.preferredCodec, hardware),
      (codec) => CODEC_LABELS[codec],
      (s, preferredCodec) => ({ ...s, smartSpeed: { ...s.smartSpeed, preferredCodec } }),
    )),
  ];
}
