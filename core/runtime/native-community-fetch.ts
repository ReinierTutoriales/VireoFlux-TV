import type { FetchLike } from '../../modules/playback/smart-skip.js';

/** Event the native bridge dispatches on the TV window when a community data request ends. */
export const COMMUNITY_DATA_EVENT = 'vireoflux:community-data';
/** Native rejects more requests than this at once; the client keeps the same bound. */
const MAX_PENDING = 8;
/** Upper bound for one request, above the native connect and read timeouts. */
const REQUEST_TIMEOUT_MS = 30_000;
const TOKEN_RE = /^[A-Za-z0-9-]{1,40}$/;
const ETAG_RE = /^[\x21-\x7e]{1,256}$/;
const DATA_IMAGE_RE = /^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/;

export interface CommunityDataBridge {
  requestCommunityData?: (token: string, url: string, etag: string) => boolean;
  /** Frees the native slot of a request the page no longer waits for (queued or in flight). */
  cancelCommunityData?: (token: string) => boolean;
}

interface Pending {
  readonly resolve: (response: Response) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cleanup: () => void;
}

/**
 * Fetch for the community data and release endpoints, carried by the native bridge.
 *
 * The TV page's Content-Security-Policy does not list these hosts, so a page fetch is refused.
 * Native performs a cookie-free GET only to an allowlisted destination and answers with the
 * {@link COMMUNITY_DATA_EVENT} event. Requests made before native answers are matched by a
 * token unique to this document, so a result for an earlier document is ignored.
 */
export function createNativeCommunityFetch(
  view: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  bridge: CommunityDataBridge,
  signal: AbortSignal,
  randomToken: () => string = defaultToken,
): FetchLike {
  const pending = new Map<string, Pending>();
  const prefix = randomToken();
  let counter = 0;

  const settle = (token: string): Pending | undefined => {
    const entry = pending.get(token);
    if (!entry) return undefined;
    pending.delete(token);
    clearTimeout(entry.timer);
    entry.cleanup();
    return entry;
  };

  /** Ends a request the page gave up on, here and in native, which then delivers nothing. */
  const abandon = (token: string, error: Error): void => {
    const entry = settle(token);
    if (!entry) return;
    try {
      bridge.cancelCommunityData?.(token);
    } catch {
      // Native ends the request at its own timeouts.
    }
    entry.reject(error);
  };

  const onResult = (event: Event): void => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (typeof detail !== 'object' || detail === null) return;
    const { token, status, body, etag } = detail as Record<string, unknown>;
    if (typeof token !== 'string' || !pending.has(token)) return;
    const entry = settle(token);
    if (!entry) return;
    if (typeof status !== 'number' || !Number.isInteger(status) || status < 0 || status > 599) {
      entry.reject(new TypeError('Invalid native response'));
      return;
    }
    if (status < 200) {
      // 0: no response (network error, timeout or a refused redirect target).
      entry.reject(new TypeError('Network request failed'));
      return;
    }
    const headers = new Headers();
    if (typeof etag === 'string' && ETAG_RE.test(etag)) headers.set('etag', etag);
    // Null-body statuses must not carry a body.
    const hasBody = status !== 204 && status !== 304 && typeof body === 'string';
    entry.resolve(new Response(hasBody ? body : null, { status, headers }));
  };
  view.addEventListener(COMMUNITY_DATA_EVENT, onResult, { signal });
  signal.addEventListener(
    'abort',
    () => {
      for (const token of [...pending.keys()]) abandon(token, abortError());
    },
    { once: true },
  );

  return (url, init) =>
    new Promise<Response>((resolve, reject) => {
      const callerSignal = init?.signal ?? undefined;
      if (signal.aborted || callerSignal?.aborted) {
        reject(abortError());
        return;
      }
      if ((init?.method ?? 'GET').toUpperCase() !== 'GET' || pending.size >= MAX_PENDING) {
        reject(new TypeError('Request not allowed'));
        return;
      }
      counter += 1;
      const token = `${prefix}-${counter}`;
      const ifNoneMatch = new Headers(init?.headers).get('if-none-match') ?? '';
      const onAbort = (): void => abandon(token, abortError());
      const timer = setTimeout(() => abandon(token, new TypeError('Request timed out')), REQUEST_TIMEOUT_MS);
      pending.set(token, {
        resolve,
        reject,
        timer,
        cleanup: () => callerSignal?.removeEventListener('abort', onAbort),
      });
      callerSignal?.addEventListener('abort', onAbort, { once: true });
      let accepted: boolean;
      try {
        accepted =
          bridge.requestCommunityData?.(token, url, ETAG_RE.test(ifNoneMatch) ? ifNoneMatch : '') === true;
      } catch {
        accepted = false;
      }
      if (!accepted) settle(token)?.reject(new TypeError('Request refused by native'));
    });
}

/**
 * Loads a thumbnail through `fetchFn` and returns it as a `data:` URL, which the TV page's
 * `img-src` allows, or null so the caller keeps the original artwork.
 */
export async function loadThumbnailDataUrl(
  fetchFn: FetchLike,
  url: string,
  signal?: AbortSignal,
): Promise<string | null> {
  try {
    const response = await fetchFn(url, { method: 'GET', ...(signal ? { signal } : {}) });
    if (response.status !== 200) return null;
    const text = await response.text();
    return DATA_IMAGE_RE.test(text) ? text : null;
  } catch {
    return null;
  }
}

function abortError(): Error {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function defaultToken(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  const token = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return TOKEN_RE.test(token) ? token : 'vf';
}
