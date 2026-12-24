import { ChannelSequence } from '../../core/runtime/channel-sequence.js';
import { discoveryCards, isDiscoveryCard } from '../../modules/interface/flux-discovery.js';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import { ClearViewModule } from '../../modules/interface/clear-view.js';
import {
  CLEAR_VIEW_CARD_SELECTOR,
  ClearViewDomObserver,
  extractVideoIdFromElement,
} from '../../modules/interface/clear-view-observer.js';

const readFixture = (name: string): string =>
  readFileSync(new URL(`../fixtures/tv-client/${name}`, import.meta.url), 'utf8');

class MiniElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public id = '';
  public className = '';
  public readonly attributes = new Map<string, string>();
  public readonly children: MiniElement[] = [];
  public parentElement: MiniElement | null = null;
  public isConnected = true;
  public readonly style: { backgroundImage: string };
  private textLeaf = '';

  public constructor(tag: string, attrs: ReadonlyMap<string, string> = new Map()) {
    this.tagName = tag.toUpperCase();
    for (const [k, v] of attrs) {
      this.attributes.set(k, v);
      if (k === 'id') this.id = v;
      if (k === 'class') this.className = v;
    }
    const rawStyle = attrs.get('style') ?? '';
    const bgMatch = rawStyle.match(/background-image\s*:\s*([^;]+)/i);
    const attrMap = this.attributes;
    let bgValue = bgMatch?.[1]?.trim() ?? '';
    this.style = {
      get backgroundImage(): string {
        return bgValue;
      },
      set backgroundImage(next: string) {
        bgValue = next;
        attrMap.set('style', `background-image: ${next};`);
      },
    };
  }

  public get textContent(): string {
    if (this.children.length === 0) return this.textLeaf;
    return this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this.children.length = 0;
    this.textLeaf = value;
  }

  public get src(): string {
    return this.attributes.get('src') ?? '';
  }

  public set src(value: string) {
    this.attributes.set('src', value);
  }

  public appendChild(child: MiniElement): MiniElement {
    child.parentElement = this;
    child.setConnected(this.isConnected);
    this.children.push(child);
    return child;
  }

  public setConnected(connected: boolean): void {
    this.isConnected = connected;
    for (const c of this.children) c.setConnected(connected);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public contains(other: unknown): boolean {
    let cur = other as MiniElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  public matches(selectorList: string): boolean {
    return splitSelectors(selectorList).some((sel) => matchesCompoundChain(this, sel));
  }

  public closest(selectorList: string): MiniElement | null {
    if (this.matches(selectorList)) return this;
    let cur = this.parentElement;
    while (cur) {
      if (cur.matches(selectorList)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelector(selectorList: string): MiniElement | null {
    for (const child of this.children) {
      if (child.matches(selectorList)) return child;
      const hit = child.querySelector(selectorList);
      if (hit) return hit;
    }
    return null;
  }

  public querySelectorAll(selectorList: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniElement): void => {
      for (const child of node.children) {
        if (child.matches(selectorList)) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

function splitSelectors(selectorList: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selectorList.length; i += 1) {
    const ch = selectorList[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      parts.push(selectorList.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(selectorList.slice(start).trim());
  return parts.filter(Boolean);
}

function matchesSimple(el: MiniElement, simple: string): boolean {
  let rem = simple.trim();
  if (!rem) return false;
  const tagMatch = rem.match(/^[A-Za-z0-9-]+/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rem = rem.slice(tagMatch[0].length);
  }
  while (rem.length > 0) {
    if (rem.startsWith('#')) {
      const m = rem.match(/^#([A-Za-z0-9_-]+)/);
      if (!m || el.id !== m[1]) return false;
      rem = rem.slice(m[0].length);
    } else if (rem.startsWith('.')) {
      const m = rem.match(/^\.([A-Za-z0-9_-]+)/);
      if (!m || !el.className.split(/\s+/).includes(m[1] ?? '')) return false;
      rem = rem.slice(m[0].length);
    } else if (rem.startsWith('[')) {
      const close = rem.indexOf(']');
      if (close < 0) return false;
      const expr = rem.slice(1, close);
      rem = rem.slice(close + 1);
      const starIdx = expr.indexOf('*=');
      const eqIdx = expr.indexOf('=');
      if (starIdx > 0) {
        const attr = expr.slice(0, starIdx).trim();
        const needle = expr
          .slice(starIdx + 2)
          .trim()
          .replace(/^['"]|['"]$/g, '');
        const val = el.getAttribute(attr);
        if (val === null || !val.includes(needle)) return false;
      } else if (eqIdx > 0) {
        const attr = expr.slice(0, eqIdx).trim();
        const expected = expr
          .slice(eqIdx + 1)
          .trim()
          .replace(/^['"]|['"]$/g, '');
        if (el.getAttribute(attr) !== expected) return false;
      } else if (el.getAttribute(expr.trim()) === null) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

function matchesCompoundChain(el: MiniElement, chain: string): boolean {
  const tokens = chain
    .replace(/\s*>\s*/g, ' > ')
    .trim()
    .split(/\s+/);
  let idx = tokens.length - 1;
  let cur: MiniElement | null = el;
  if (!matchesSimple(cur, tokens[idx] ?? '')) return false;
  idx -= 1;
  while (idx >= 0) {
    const tok = tokens[idx] ?? '';
    if (tok === '>') {
      idx -= 1;
      cur = cur?.parentElement ?? null;
      if (!cur || !matchesSimple(cur, tokens[idx] ?? '')) return false;
      idx -= 1;
    } else {
      cur = cur?.parentElement ?? null;
      while (cur && !matchesSimple(cur, tok)) {
        cur = cur.parentElement;
      }
      if (!cur) return false;
      idx -= 1;
    }
  }
  return true;
}

function decodeHtml(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, '\u00a0');
}

function parseHtmlFragment(html: string): MiniElement {
  const root = new MiniElement('ytlr-app');
  const stack: MiniElement[] = [root];
  const tokenRe = /<\/([A-Za-z0-9-]+)\s*>|<([A-Za-z0-9-]+)((?:\s+[A-Za-z0-9_:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
  const attrRe = /([A-Za-z0-9_:-]+)(?:="([^"]*)")?/g;
  for (const m of html.matchAll(tokenRe)) {
    const [, closeTag, openTag, rawAttrs, selfClosing, textNode] = m;
    if (closeTag) {
      if (stack.length > 1) stack.pop();
    } else if (openTag) {
      const attrs = new Map<string, string>();
      for (const am of (rawAttrs ?? '').matchAll(attrRe)) {
        if (am[1]) attrs.set(am[1], decodeHtml(am[2] ?? ''));
      }
      const el = new MiniElement(openTag, attrs);
      stack[stack.length - 1]?.appendChild(el);
      if (!selfClosing && openTag.toLowerCase() !== 'img') {
        stack.push(el);
      }
    } else if (textNode !== undefined) {
      const top = stack[stack.length - 1];
      if (top && top.children.length === 0 && textNode.trim().length > 0) {
        top.textContent = decodeHtml(textNode);
      }
    }
  }
  return root;
}

describe('ClearViewDomObserver against captured live TV client tiles', () => {
  const origIO = globalThis.IntersectionObserver;
  const origMO = globalThis.MutationObserver;

  afterEach(() => {
    globalThis.IntersectionObserver = origIO;
    globalThis.MutationObserver = origMO;
    vi.unstubAllGlobals();
  });

  it('proves legacy selectors miss real TV tiles while updated selectors extract videoId, replace title and background thumbnail, preserve duration badges, and restore cleanly', async () => {
    const homeHtml = readFixture('tile-home.html');
    const searchHtml = readFixture('tile-search.html');
    const watchNextHtml = readFixture('tile-watch-next.html');

    const appRoot = parseHtmlFragment(`${homeHtml}${searchHtml}${watchNextHtml}`);

    // Legacy selector check: real TVHTML5 7.20261202.16.00 tiles have zero <a href*="v="> or [data-video-id].
    expect(appRoot.querySelectorAll('a[href*="v="], [data-video-id]')).toHaveLength(0);

    const cards = appRoot.querySelectorAll(CLEAR_VIEW_CARD_SELECTOR);
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => extractVideoIdFromElement(c as unknown as Element))).toEqual([
      'YJ6MBae2ODE',
      'K3_qRceb8u0',
      'ANxg71I37yQ',
    ]);

    const observedTargets: Element[] = [];
    const ioState: {
      cb?: (entries: Array<{ isIntersecting: boolean; target: Element }>) => void;
    } = {};

    globalThis.IntersectionObserver = class {
      public constructor(cb: (entries: Array<{ isIntersecting: boolean; target: Element }>) => void) {
        ioState.cb = cb;
      }
      public observe(target: Element): void {
        observedTargets.push(target);
      }
      public disconnect(): void {}
    } as unknown as typeof IntersectionObserver;

    globalThis.MutationObserver = class {
      public observe(): void {}
      public disconnect(): void {}
    } as unknown as typeof MutationObserver;

    const store = new ConfigurationStore();
    await store.load();
    await store.update((s) => ({
      ...s,
      clearView: { ...s.clearView, enabled: true, replaceTitles: true, replaceThumbnails: true },
    }));

    const clearView = new ClearViewModule({
      config: store,
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            YJ6MBae2ODE: {
              titles: [{ title: 'Clean Home Title', original: false, votes: 8, locked: true }],
              thumbnails: [{ timestamp: 12.5, original: false, votes: 6, locked: true }],
            },
            K3_qRceb8u0: {
              titles: [{ title: 'Clean Search >Lockup Title', original: false, votes: 9, locked: true }],
              thumbnails: [{ timestamp: 45, original: false, votes: 5, locked: true }],
            },
            ANxg71I37yQ: {
              titles: [{ title: 'Clean Watch-Next Title', original: false, votes: 7, locked: true }],
              thumbnails: [],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });
    clearView.enable();

    const fakeDoc = {
      activeElement: cards[1],
      body: appRoot,
      querySelector: (sel: string) => (appRoot.matches(sel) ? appRoot : appRoot.querySelector(sel)),
    } as unknown as Document;

    const observer = new ClearViewDomObserver(fakeDoc, clearView);
    expect(observedTargets).toHaveLength(3);

    const firstCard = Promise.withResolvers<undefined>();
    const lastStarted = Promise.withResolvers<undefined>();
    const resolveCard = clearView.resolveCard.bind(clearView);
    const lookups = vi.spyOn(clearView, 'resolveCard').mockImplementation(async (...args) => {
      if (args[0].videoId === 'YJ6MBae2ODE') await firstCard.promise;
      if (args[0].videoId === 'ANxg71I37yQ') lastStarted.resolve(undefined);
      return resolveCard(...args);
    });
    ioState.cb?.(observedTargets.slice(0, 1).map((target) => ({ isIntersecting: true, target })));
    await Promise.resolve();
    expect(lookups).toHaveBeenCalledTimes(1);
    ioState.cb?.(observedTargets.slice(1).map((target) => ({ isIntersecting: true, target })));
    await Promise.resolve();
    expect(lookups).toHaveBeenCalledTimes(1);
    firstCard.resolve(undefined);
    // The observer registered its await first, so its DOM write precedes this assertion.
    await lastStarted.promise;
    await lookups.mock.results.at(-1)?.value;
    expect(cards[2]?.querySelector('ytlr-tile-metadata-renderer > div > yt-formatted-string')?.textContent)
      .toBe('Clean Watch-Next Title');
    expect(lookups).toHaveBeenCalledTimes(3);
    expect(lookups.mock.calls.map(([item]) => item.videoId)).toEqual(['YJ6MBae2ODE', 'K3_qRceb8u0', 'ANxg71I37yQ']);

    const [homeCard, searchCard, watchNextCard] = cards;
    if (!homeCard || !searchCard || !watchNextCard) {
      throw new Error('Expected 3 parsed cards');
    }

    // 1. Home <ytlr-tile-renderer>: title replaced; duration badge ("42:34") and channel untouched!
    expect(
      homeCard.querySelector('ytlr-tile-metadata-renderer > div > yt-formatted-string')?.textContent,
    ).toBe('Clean Home Title');
    expect(
      homeCard.querySelector('ytlr-thumbnail-overlay-time-status-renderer yt-formatted-string')
        ?.textContent,
    ).toBe('42:34');
    expect(homeCard.querySelector('ytlr-thumbnail-details')?.style.backgroundImage).toContain(
      'https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=YJ6MBae2ODE&time=12.5',
    );

    // 2. Search <yt-lockup-view-model>: title replaced (`>` marker stripped); badge ("12:40") and channel untouched!
    expect(
      searchCard.querySelector('yt-lockup-metadata-view-model > yt-core-attributed-string')
        ?.textContent,
    ).toBe('Clean Search Lockup Title');
    expect(searchCard.querySelector('yt-thumbnail-badge-view-model yt-core-attributed-string')?.textContent).toBe(
      '12:40',
    );
    expect(searchCard.querySelector('thumbnail image')?.style.backgroundImage).toContain(
      'https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=K3_qRceb8u0&time=45',
    );

    // 3. Watch-Next <ytlr-tile-renderer>: title replaced; duration ("2:05:39") untouched!
    expect(
      watchNextCard.querySelector('ytlr-tile-metadata-renderer > div > yt-formatted-string')
        ?.textContent,
    ).toBe('Clean Watch-Next Title');
    expect(
      watchNextCard.querySelector('ytlr-thumbnail-overlay-time-status-renderer yt-formatted-string')
        ?.textContent,
    ).toBe('2:05:39');

    // Start a new lookup before teardown so the abort assertion exercises live work.
    const unfinished = Promise.withResolvers<undefined>();
    lookups.mockImplementationOnce(async (...args) => {
      await unfinished.promise;
      return resolveCard(...args);
    });
    ioState.cb?.(observedTargets.map((target) => ({ target, isIntersecting: true })));
    await Promise.resolve();
    expect(lookups).toHaveBeenCalledTimes(4);
    observer.dispose();
    unfinished.resolve(undefined);
    await Promise.resolve();
    expect(lookups).toHaveBeenCalledTimes(4);
    expect(lookups.mock.calls.at(-1)?.[1]?.aborted).toBe(true);
    expect(
      homeCard.querySelector('ytlr-tile-metadata-renderer > div > yt-formatted-string')?.textContent,
    ).toBe('GTA 6 Without Breaking Any Laws!');
    expect(homeCard.querySelector('ytlr-thumbnail-details')?.style.backgroundImage).toContain(
      'https://i.ytimg.com/vi/YJ6MBae2ODE/hq720.jpg',
    );
    expect(
      searchCard.querySelector('yt-lockup-metadata-view-model > yt-core-attributed-string')
        ?.textContent,
    ).toBe('SML Movie: The Escape!');
    expect(searchCard.querySelector('thumbnail image')?.style.backgroundImage).toContain(
      'https://i.ytimg.com/vi/K3_qRceb8u0/hq720.jpg',
    );
    expect(
      watchNextCard.querySelector('ytlr-tile-metadata-renderer > div > yt-formatted-string')
        ?.textContent,
    ).toBe('If Steal a Brainrots Had Jobs!');
    clearView.dispose();
  });

  it.each([
    { replace: true, after: false, inPlace: true },
    { replace: true, after: false },
    { replace: false, after: false },
    { replace: true, after: true },
    { replace: false, after: true },
  ])('keeps the live tile title and restores it (replace $replace, after lookup $after, in place $inPlace)', async ({ replace, after, inPlace }) => {
    const root = parseHtmlFragment(readFixture('tile-home.html'));
    const [card] = root.querySelectorAll(CLEAR_VIEW_CARD_SELECTOR);
    const title = card?.querySelector('ytlr-tile-metadata-renderer > div > yt-formatted-string');
    const parent = title?.parentElement;
    if (!card || !title || !parent) throw new Error('Expected a TV title');
    let visible: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | undefined;
    globalThis.IntersectionObserver = class {
      public constructor(callback: typeof visible) { visible = callback; }
      public observe(): void {}
      public disconnect(): void {}
    } as unknown as typeof IntersectionObserver;
    vi.stubGlobal('Node', { ELEMENT_NODE: 1 });
    vi.stubGlobal('Element', MiniElement);
    let mutate = (_records: unknown[]): void => undefined;
    globalThis.MutationObserver = class {
      public constructor(callback: typeof mutate) { mutate = callback; }
      public observe(): void {}
      public disconnect(): void {}
    } as unknown as typeof MutationObserver;

    const live = inPlace ? title : new MiniElement('yt-formatted-string');
    const original = title.textContent;
    const clearView = new ClearViewModule({ config: new ConfigurationStore() });
    const swapTitle = () => {
      live.textContent = 'Updated by the player';
      if (inPlace) return;
      if (title.parentElement) {
        parent.children.splice(parent.children.indexOf(title), 1);
        title.parentElement = null;
        title.setConnected(false);
        parent.appendChild(live);
      }
    };
    const resolve = vi.spyOn(clearView, 'resolveCard').mockImplementation(async (item) => {
      if (!after) swapTitle();
      return {
        ...item, title: replace ? 'Community title' : item.originalTitle, thumbnailUrl: item.originalThumbnailUrl,
        isTitleReplaced: replace, isThumbnailReplaced: false,
      };
    });
    const observer = new ClearViewDomObserver(
      { body: root, activeElement: card, querySelector: () => root } as unknown as Document,
      clearView,
    );
    try {
      visible?.([{ target: card as unknown as Element, isIntersecting: true }]);
      await vi.waitFor(() => expect(resolve).toHaveBeenCalled());
      if (after) {
        expect(title.textContent).toBe(replace ? 'Community title' : original);
        swapTitle();
        mutate([{ type: 'childList', target: parent, addedNodes: [live], removedNodes: [title] }]);
        mutate([{ type: 'childList', target: live, addedNodes: [], removedNodes: [] }]);
      }
      expect(live.textContent).toBe(replace ? 'Community title' : 'Updated by the player');
      if (!after && !inPlace) expect(title.textContent).toBe(original);
      expect(resolve).toHaveBeenCalledTimes(1);
    } finally {
      observer.dispose();
      clearView.dispose();
    }
    expect(live.textContent).toBe('Updated by the player');
  });

  it('waits for host metadata when a recycled tile still shows its previous replacement', async () => {
    const root = parseHtmlFragment(readFixture('tile-home.html'));
    const [card] = root.querySelectorAll(CLEAR_VIEW_CARD_SELECTOR);
    const title = card?.querySelector('ytlr-tile-metadata-renderer > div > yt-formatted-string');
    if (!card || !title) throw new Error('Expected a TV tile with a title');
    let visible: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | undefined;
    globalThis.IntersectionObserver = class {
      public constructor(callback: typeof visible) { visible = callback; }
      public observe(): void {}
      public disconnect(): void {}
    } as unknown as typeof IntersectionObserver;
    globalThis.MutationObserver = class {
      public observe(): void {}
      public disconnect(): void {}
    } as unknown as typeof MutationObserver;

    const clearView = new ClearViewModule({ config: new ConfigurationStore() });
    const resolve = vi.spyOn(clearView, 'resolveCard').mockImplementation(async (item) =>
      ({
        ...item,
        title: item.videoId === 'YJ6MBae2ODE' ? 'Title from first video' : item.originalTitle,
        thumbnailUrl: item.originalThumbnailUrl,
        isTitleReplaced: item.videoId === 'YJ6MBae2ODE',
        isThumbnailReplaced: false,
      }),
    );
    const observer = new ClearViewDomObserver(
      { body: root, activeElement: card, querySelector: () => root } as unknown as Document,
      clearView,
    );
    const reportVisible = () => visible?.([{ target: card as unknown as Element, isIntersecting: true }]);
    try {
      reportVisible();
      await vi.waitFor(() => expect(title.textContent).toBe('Title from first video'));
      card.setAttribute('data-video-id', 'BBBBBBBBBBB');
      reportVisible();
      await Promise.resolve();
      expect(resolve).toHaveBeenCalledTimes(1);
      title.textContent = 'Title from second video';
      reportVisible();
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
      expect(resolve.mock.calls[1]?.[0].originalTitle).toBe('Title from second video');
    } finally {
      observer.dispose();
      clearView.dispose();
    }
  });

  it('restores a card after the replacement data URL hides its only video id', async () => {
    const root = parseHtmlFragment(readFixture('tile-home.html'));
    const [card] = root.querySelectorAll(CLEAR_VIEW_CARD_SELECTOR);
    const title = card?.querySelector('ytlr-tile-metadata-renderer > div > yt-formatted-string');
    const thumbnail = card?.querySelector('ytlr-thumbnail-details');
    if (!card || !title || !thumbnail) throw new Error('Expected a TV tile with title and thumbnail');
    vi.stubGlobal('Element', MiniElement);
    let mutate = (_records: unknown[]): void => undefined;
    const originalTitle = title.textContent;
    const originalBackground = thumbnail.style.backgroundImage;
    let visible: ((entries: Array<{ target: Element; isIntersecting: boolean }>) => void) | undefined;
    globalThis.IntersectionObserver = class {
      public constructor(callback: typeof visible) { visible = callback; }
      public observe(): void {}
      public disconnect(): void {}
    } as unknown as typeof IntersectionObserver;
    globalThis.MutationObserver = class {
      public constructor(callback: typeof mutate) { mutate = callback; }
      public observe(): void {}
      public disconnect(): void {}
    } as unknown as typeof MutationObserver;
    const clearView = new ClearViewModule({ config: new ConfigurationStore() });
    const lookup = vi.spyOn(clearView, 'resolveCard').mockImplementation(async (item) => ({
      ...item,
      title: 'Community title',
      thumbnailUrl: 'data:image/png;base64,AAAA',
      isTitleReplaced: true,
      isThumbnailReplaced: true,
    }));
    const observer = new ClearViewDomObserver(
      { body: root, activeElement: card, querySelector: () => root } as unknown as Document,
      clearView,
    );
    try {
      visible?.([{ target: card as unknown as Element, isIntersecting: true }]);
      await vi.waitFor(() => expect(title.textContent).toBe('Community title'));
      expect(extractVideoIdFromElement(card as unknown as Element)).toBeNull();
      const changed = () => mutate([{ type: 'attributes', target: thumbnail, attributeName: 'style', removedNodes: [] }]);
      const replacement = thumbnail.style.backgroundImage;
      changed();
      thumbnail.style.backgroundImage = originalBackground;
      changed();
      expect(thumbnail.style.backgroundImage).toBe(replacement);
      changed();
      thumbnail.style.backgroundImage = originalBackground;
      changed();
      expect(thumbnail.style.backgroundImage).toBe(originalBackground);
      await Promise.resolve();
      expect(lookup).toHaveBeenCalledTimes(1);
      observer.dispose();
      expect(title.textContent).toBe(originalTitle);
      expect(thumbnail.style.backgroundImage).toBe(originalBackground);
    } finally {
      observer.dispose();
      clearView.dispose();
    }
  });

  it('keeps offscreen mutations out of the queue and presents the focused result before the next lookup finishes', async () => {
    const root = parseHtmlFragment(readFixture('tile-home.html') + readFixture('tile-watch-next.html'));
    const [home, next] = root.querySelectorAll(CLEAR_VIEW_CARD_SELECTOR);
    if (!home || !next) throw new Error('Expected two cards');
    vi.stubGlobal('Node', { ELEMENT_NODE: 1 });
    vi.stubGlobal('Element', MiniElement);
    let report = (_entries: { target: MiniElement; isIntersecting: boolean }[]): void => undefined;
    let mutate = (_records: unknown[]): void => undefined;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: typeof report) { report = callback; }
      observe(): void {}
      disconnect(): void {}
    });
    vi.stubGlobal('MutationObserver', class {
      constructor(callback: typeof mutate) { mutate = callback; }
      observe(): void {}
      disconnect(): void {}
    });
    const config = new ConfigurationStore();
    const module = new ClearViewModule({ config });
    module.enable();
    await config.update((s) => ({ ...s, clearView: { ...s.clearView, enabled: true, replaceTitles: true } }));
    const waiting = Promise.withResolvers<undefined>();
    const resolve = vi.spyOn(module, 'resolveCard').mockImplementation(async (item) => {
      if (item.videoId === 'YJ6MBae2ODE') await waiting.promise;
      return { ...item, title: 'Resolved', isTitleReplaced: true,
        thumbnailUrl: item.originalThumbnailUrl, isThumbnailReplaced: false };
    });
    const observer = new ClearViewDomObserver(
      { body: root, activeElement: next, querySelector: () => root } as unknown as Document, module,
    );
    try {
      mutate([{ type: 'attributes', target: home, attributeName: 'data-video-id', removedNodes: [] }]);
      await Promise.resolve();
      expect(resolve).not.toHaveBeenCalled();
      report([home, next].map((target) => ({ target, isIntersecting: true })));
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
      expect(resolve.mock.calls[0]?.[0].videoId).toBe('ANxg71I37yQ');
      expect(next.querySelector('ytlr-tile-metadata-renderer > div > yt-formatted-string')?.textContent).toBe('Resolved');
      report([{ target: home, isIntersecting: false }]);
      expect(resolve.mock.calls[1]?.[1]?.aborted).toBe(true);
      waiting.resolve(undefined);
      await Promise.resolve();
      expect(home.querySelector('ytlr-tile-metadata-renderer > div > yt-formatted-string')?.textContent).not.toBe('Resolved');
    } finally {
      waiting.resolve(undefined);
      observer.dispose();
      module.dispose();
    }
  });

  it('unobserves detached cards while keeping cards moved within the feed', () => {
    const root = parseHtmlFragment(readFixture('tile-home.html') + readFixture('tile-watch-next.html'));
    const [detached, moved] = root.querySelectorAll(CLEAR_VIEW_CARD_SELECTOR);
    if (!detached || !moved) throw new Error('Expected two cards');
    const observed = new Set<MiniElement>();
    vi.stubGlobal('Node', { ELEMENT_NODE: 1 });
    vi.stubGlobal('Element', MiniElement);
    let onMutation = (_records: unknown[]): void => undefined;

    globalThis.IntersectionObserver = class {
      public observe(card: MiniElement): void { observed.add(card); }
      public unobserve(card: MiniElement): void { observed.delete(card); }
      public disconnect(): void { observed.clear(); }
    } as unknown as typeof IntersectionObserver;
    globalThis.MutationObserver = class {
      public constructor(callback: typeof onMutation) { onMutation = callback; }
      public observe(): void {}
      public disconnect(): void {}
    } as unknown as typeof MutationObserver;

    const clearView = new ClearViewModule({ config: new ConfigurationStore() });
    const observer = new ClearViewDomObserver(
      { body: root, querySelector: () => root } as unknown as Document,
      clearView,
    );
    try {
      expect(observed).toEqual(new Set([detached, moved]));
      detached.parentElement = null;
      detached.setConnected(false);
      const row = root.appendChild(new MiniElement('section'));
      row.appendChild(moved);
      onMutation([{ type: 'childList', target: root, removedNodes: [detached, moved], addedNodes: [] }]);
      expect(observed).toEqual(new Set([moved]));
    } finally {
      observer.dispose();
      clearView.dispose();
    }
  });

  it('leaves playlist and mix cards alone even though they show a video thumbnail', () => {
    // Regression: a mix card carries its first video's ytimg artwork, so ClearView took it for
    // that video and would have replaced the mix title with the video's community title.
    const mixHtml = readFixture('tile-search-mix.html');
    expect(mixHtml).toMatch(/i\.ytimg\.com\/vi\/[A-Za-z0-9_-]{11}\//);
    const root = parseHtmlFragment(mixHtml);
    const [mixCard] = root.querySelectorAll(CLEAR_VIEW_CARD_SELECTOR);
    if (!mixCard) throw new Error('Expected the mix card');
    expect(extractVideoIdFromElement(mixCard as unknown as Element)).toBeNull();
  });
});

it('reads channel labels for discoveries on TV cards and skips mixes', () => {
  const root = parseHtmlFragment(['home', 'search', 'watch-next', 'search-mix']
    .map((name) => readFixture(`tile-${name}.html`)).join(''));
  for (const card of root.querySelectorAll(CLEAR_VIEW_CARD_SELECTOR)) {
    Object.assign(card, { getClientRects: () => [{}] });
  }
  expect(discoveryCards(root as unknown as Document)).toEqual([
    { videoId: 'YJ6MBae2ODE', channel: 'samplegamingchannel' },
    { videoId: 'K3_qRceb8u0', channel: 'samplesearchchannel' },
    { videoId: 'ANxg71I37yQ', channel: 'samplewatchnextchannel' },
  ]);
  // Selecting inside a captured card keeps that screen for fresh autoplay; other targets read nothing.
  const inner = root.querySelector(CLEAR_VIEW_CARD_SELECTOR)?.children[0] ?? null;
  expect(isDiscoveryCard(inner as unknown as Element | null)).toBe(true);
  expect(isDiscoveryCard(root as unknown as Element)).toBe(false);
  expect(isDiscoveryCard(null)).toBe(false);
});

describe('channel playback order', () => {
  const channel = new URL('https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv');
  const watch = new URL('https://www.youtube.com/watch?v=K3_qRceb8u0');
  const root = parseHtmlFragment(
    '<ytlr-shelf-renderer>' + readFixture('tile-home.html') + readFixture('tile-search.html') +
    readFixture('tile-watch-next.html') + '</ytlr-shelf-renderer>' +
    '<ytlr-shelf-renderer>' + readFixture('tile-home.html') + '</ytlr-shelf-renderer>',
  );
  const tile = root.querySelector('yt-lockup-view-model') as unknown as Element;
  // The captured cards come from different rows; give them the indexes of one row.
  const at = (name: string, index: number): string =>
    readFixture(`tile-${name}.html`).replace(/suBZzb-item-\d+/g, '').replace('class="', `class="suBZzb-item-${index} `);

  it('continues from the selected card and stops at the section boundary', () => {
    const sequence = new ChannelSequence();
    const open = vi.fn(() => true);
    sequence.capture(channel, tile);
    sequence.follow(watch, 'K3_qRceb8u0');
    expect(sequence.finish('K3_qRceb8u0', open)).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith('ANxg71I37yQ');
    sequence.follow(watch, 'ANxg71I37yQ');
    expect(sequence.finish('ANxg71I37yQ', open)).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('keeps individually wrapped cards together within their semantic section', () => {
    const wrapped = parseHtmlFragment('<section><div>' + at('search', 0) +
      '</div><div>' + at('watch-next', 1) + '</div></section>' +
      '<section>' + readFixture('tile-home.html') + '</section>');
    const sequence = new ChannelSequence();
    const open = vi.fn(() => true);
    sequence.capture(channel, wrapped.querySelector('yt-lockup-view-model') as unknown as Element);
    sequence.follow(watch, 'K3_qRceb8u0');
    expect(sequence.finish('K3_qRceb8u0', open)).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith('ANxg71I37yQ');
    sequence.follow(watch, 'ANxg71I37yQ');
    expect(sequence.finish('ANxg71I37yQ', open)).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('follows the client index when the list recycles cards out of DOM order', () => {
    // Observed on the live client after moving left: DOM order 8 7 6 5 4 3 2, focus on 5.
    const recycled = parseHtmlFragment('<ytlr-horizontal-list-renderer>' + at('watch-next', 4) +
      at('home', 3) + at('search', 2) + '</ytlr-horizontal-list-renderer>');
    const selected = recycled.querySelectorAll('ytlr-tile-renderer, yt-lockup-view-model')[2] as unknown as Element;
    const sequence = new ChannelSequence();
    const open = vi.fn(() => true);
    sequence.capture(channel, selected);
    sequence.follow(watch, 'K3_qRceb8u0');
    expect(sequence.finish('K3_qRceb8u0', open)).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith('YJ6MBae2ODE');
    sequence.follow(new URL('?v=YJ6MBae2ODE', watch), 'YJ6MBae2ODE');
    expect(sequence.finish('YJ6MBae2ODE', open)).toBe(true);
    expect(open).toHaveBeenLastCalledWith('ANxg71I37yQ');
  });

  it('continues through loaded cards the client has not rendered, up to a playlist or Short', () => {
    const list = parseHtmlFragment('<ytlr-horizontal-list-renderer>' + at('search', 1) +
      '</ytlr-horizontal-list-renderer>').querySelector('ytlr-horizontal-list-renderer');
    const card = list?.querySelector('yt-lockup-view-model');
    const tileData = (videoId: string, playlistId?: string): Record<string, unknown> => ({
      onSelectCommand: { watchEndpoint: { videoId, ...(playlistId ? { playlistId } : {}) } },
    });
    const selected = tileData('K3_qRceb8u0');
    const items = [{ tileRenderer: tileData('YJ6MBae2ODE') }, { tileRenderer: selected },
      { tileRenderer: tileData('ANxg71I37yQ') }, { tileRenderer: tileData('dQw4w9WgXcQ') },
      { tileRenderer: { onSelectCommand: { reelWatchEndpoint: { videoId: 'MsmzgBwz2vM' } } } },
      { tileRenderer: tileData('iBSXzLx78f4') }];
    Object.assign(list ?? {}, { __instance: { props: { data: { items } } } });
    Object.assign(card ?? {}, { __instance: { props: { data: selected } } });
    const sequence = new ChannelSequence();
    const open = vi.fn(() => true);
    sequence.capture(channel, card as unknown as Element);
    let current = 'K3_qRceb8u0';
    for (const next of ['ANxg71I37yQ', 'dQw4w9WgXcQ']) {
      sequence.follow(new URL(`?v=${current}`, watch), current);
      expect(sequence.finish(current, open)).toBe(true);
      expect(open).toHaveBeenLastCalledWith(next);
      current = next;
    }
    sequence.follow(new URL(`?v=${current}`, watch), current);
    expect(sequence.finish(current, open)).toBe(true);
    expect(open).toHaveBeenCalledTimes(2);

    items[3] = { tileRenderer: tileData('dQw4w9WgXcQ', 'PL123') };
    open.mockClear();
    sequence.capture(channel, card as unknown as Element);
    sequence.follow(watch, 'K3_qRceb8u0');
    expect(sequence.finish('K3_qRceb8u0', open)).toBe(true);
    sequence.follow(new URL('?v=ANxg71I37yQ', watch), 'ANxg71I37yQ');
    expect(sequence.finish('ANxg71I37yQ', open)).toBe(true);
    expect(open).toHaveBeenCalledExactlyOnceWith('ANxg71I37yQ');
  });

  it('leaves Home, explicit playlists and replacement navigation to the host', () => {
    const sequence = new ChannelSequence();
    const open = vi.fn(() => true);
    for (const [origin, destination, id] of [
      [new URL('/home', channel), watch, 'K3_qRceb8u0'],
      [channel, new URL('?list=PL123', watch), 'K3_qRceb8u0'],
      [channel, watch, 'YJ6MBae2ODE'],
      [channel, channel, null],
    ] as const) {
      sequence.capture(origin, tile);
      sequence.follow(destination, id);
      expect(sequence.finish('K3_qRceb8u0', open)).toBe(false);
    }
    expect(open).not.toHaveBeenCalled();
  });
});
