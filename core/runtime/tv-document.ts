import type { CaptionTrackInfo } from '../../modules/playback/flux-captions.js';
import { VireoFluxRuntime } from './vireoflux-runtime.js';

export * from './vireoflux-runtime.js';

function watchId(url: URL): string | null {
  const route = url.hash.startsWith('#/')
    ? new URL(url.hash.slice(1), url.origin)
    : url;
  if (route.origin !== url.origin || !['/watch', '/tv/watch'].includes(route.pathname)) return null;
  const id = route.searchParams.get('v');
  return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
}

const activeDocuments = new WeakSet<Document>();

interface WindowWithNativeBridge extends Window {
  readonly VireoFluxNativeBridge?: {
    isContentEngineEnabled?: () => boolean;
    setContentEngineEnabled?: (enabled: boolean) => void;
  };
}

/** Start only inside the service's top-level TV surface. */
export function activateTvDocument(view: Window): void {
  const url = new URL(view.location.href);
  if (view !== view.top || url.origin !== 'https://www.youtube.com' ||
      (url.pathname !== '/tv' && !url.pathname.startsWith('/tv/'))) return;

  const doc = view.document;
  if (activeDocuments.has(doc)) return;
  activeDocuments.add(doc);

  const nativeBridge = (view as WindowWithNativeBridge).VireoFluxNativeBridge;
  const runtime = new VireoFluxRuntime({
    document: doc,
    getBridgeContext: () => ({
      origin: view.location.origin,
      isTopFrame: view === view.top,
      documentVisibilityState: doc.visibilityState,
    }),
    ...(nativeBridge
      ? {
          bridgeTransport: {
            invoke: (operation, payloadJson) => {
              if (operation === 'settings.read') {
                return {
                  contentEngineEnabled: nativeBridge.isContentEngineEnabled?.() ?? false,
                };
              }
              if (operation === 'settings.write') {
                const parsed = JSON.parse(payloadJson) as { contentEngineEnabled?: unknown };
                if (typeof parsed.contentEngineEnabled === 'boolean') {
                  nativeBridge.setContentEngineEnabled?.(parsed.contentEngineEnabled);
                  return true;
                }
                return false;
              }
              if (operation === 'capabilities.query') {
                return {
                  platform: 'android-tv',
                  supportsFrameRateHint: false,
                  supportsSeamlessFrameRate: false,
                  supportsHdr: false,
                  contentEngineAvailable: typeof nativeBridge.isContentEngineEnabled === 'function',
                };
              }
              return false;
            },
          },
        }
      : {}),
  });
  const lifetime = new AbortController();
  const { signal } = lifetime;

  const sync = (): void => {
    const current = new URL(view.location.href);
    const id = current.pathname === '/tv' || current.pathname.startsWith('/tv/')
      ? watchId(current) : null;
    const videos = doc.getElementsByTagName('video');
    const video = videos.length === 1 ? videos.item(0) : null;
    if (id && video && video.readyState > 0) {
      runtime.player.bind(video, { videoId: id });
      const tracks = Array.from(video.textTracks ?? []) as unknown as CaptionTrackInfo[];
      runtime.captions.attachTarget({ tracks });
    } else {
      runtime.player.unbind();
      runtime.captions.attachTarget(null);
    }
  };

  view.addEventListener('pagehide', (event) => {
    activeDocuments.delete(doc);
    if (event.persisted) {
      view.addEventListener('pageshow', () => activateTvDocument(view), { once: true });
    }
    lifetime.abort();
    void runtime.dispose();
  }, { once: true });

  void runtime.start().then(() => {
    if (signal.aborted) return;
    for (const event of ['loadedmetadata', 'playing']) {
      doc.addEventListener(event, sync, { capture: true, signal });
    }
    view.addEventListener('hashchange', sync, { signal });
    view.addEventListener('popstate', sync, { signal });
    view.addEventListener('online', () => runtime.connect.handleNetworkChange(true), { signal });
    view.addEventListener('offline', () => runtime.connect.handleNetworkChange(false), { signal });
    sync();
  }).catch(() => {
    lifetime.abort();
    void runtime.dispose();
  });
}

if (typeof window !== 'undefined') activateTvDocument(window);
