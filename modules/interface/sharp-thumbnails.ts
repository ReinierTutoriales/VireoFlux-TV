const THUMBNAIL = 'ytlr-thumbnail-details';
/** The regular sizes below `sddefault`; other names (Shorts, custom crops, replacements) stay. */
const SMALL_THUMBNAIL_RE =
  /^url\(\s*["']?https:\/\/i\.ytimg\.com\/(vi|vi_webp)\/([\w-]{11})\/(?:default|mqdefault|hqdefault)\.(jpg|webp)(?:\?[^"')]*)?["']?\s*\)$/;
/** The service answers a size it does not have with this small placeholder. */
const PLACEHOLDER_LINES = 90;
const MAX_LOADING = 4;
/** Cards still waiting: older ones have usually left the screen, so they go first. */
const MAX_WAITING = 32;

/** The larger thumbnail for a card's background, or null when there is none to ask for. */
export function sharperThumbnail(background: string): string | null {
  const [, folder, id, type] = SMALL_THUMBNAIL_RE.exec(background) ?? [];
  return folder && id && type ? `https://i.ytimg.com/${folder}/${id}/sddefault.${type}` : null;
}

/**
 * Asks for the next thumbnail size of each card and shows it once it has loaded, so a card never
 * goes blank. A card that changed meanwhile keeps what it shows now.
 */
export class SharpThumbnails {
  private readonly observer: MutationObserver | null = null;
  private readonly waiting = new Set<HTMLElement>();
  private readonly loading = new Set<HTMLImageElement>();
  private readonly missing = new Set<string>();

  public constructor(private readonly doc: Document) {
    const view = doc.defaultView;
    if (!view?.MutationObserver || !doc.body) return;
    this.observer = new view.MutationObserver((records) => {
      for (const { type, target, addedNodes } of records) {
        if (type === 'attributes') this.consider(target);
        else for (const node of addedNodes) this.scan(node);
      }
      this.pump();
    });
    this.observer.observe(doc.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style'] });
    this.scan(doc.body);
    this.pump();
  }

  public dispose(): void {
    this.observer?.disconnect();
    this.waiting.clear();
    for (const image of this.loading) {
      image.onload = image.onerror = null;
      image.src = '';
    }
    this.loading.clear();
  }

  private scan(node: Node): void {
    if (node.nodeType !== 1) return;
    this.consider(node);
    for (const element of (node as Element).querySelectorAll(THUMBNAIL)) this.consider(element);
  }

  private consider(node: Node): void {
    const element = node as HTMLElement;
    if (!element.matches?.(THUMBNAIL)) return;
    const target = sharperThumbnail(element.style.backgroundImage);
    this.waiting.delete(element);
    if (!target || this.missing.has(target)) return;
    this.waiting.add(element);
    for (const oldest of this.waiting) {
      if (this.waiting.size <= MAX_WAITING) break;
      this.waiting.delete(oldest);
    }
  }

  private pump(): void {
    for (const element of this.waiting) {
      if (this.loading.size >= MAX_LOADING) return;
      this.waiting.delete(element);
      const before = element.style.backgroundImage;
      const target = sharperThumbnail(before);
      if (element.isConnected && target) this.load(element, before, target);
    }
  }

  private load(element: HTMLElement, before: string, target: string): void {
    const image = this.doc.createElement('img');
    this.loading.add(image);
    const finish = (found: boolean): void => {
      this.loading.delete(image);
      if (!found) {
        if (this.missing.size >= 200) this.missing.clear();
        this.missing.add(target);
      } else if (element.isConnected && element.style.backgroundImage === before) {
        element.style.backgroundImage = `url("${target}")`;
      }
      this.pump();
    };
    image.onload = () => finish(image.naturalHeight > PLACEHOLDER_LINES);
    image.onerror = () => finish(false);
    image.src = target;
  }
}
