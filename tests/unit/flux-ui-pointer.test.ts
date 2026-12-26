import { expect, it } from 'vitest';
import { ConfigurationStore, InMemoryStorageAdapter } from '../../core/configuration/configuration-store.js';
import { FluxUIModule } from '../../modules/interface/flux-ui.js';

type Handler = (event: unknown) => void;
interface Node {
  id: string;
  className: string;
  dataset: Record<string, string>;
  children: Node[];
  on: Record<string, Handler[]>;
}

/** Remotes with a pointer, and mice: rows take focus under it, the wheel moves only the list. */
it('follows a pointer in the page, and never changes page or scrolls the TV client with it', async () => {
  let active: unknown = null;
  const make = (): Node => {
    const node = {
      id: '', className: '', type: '', textContent: '', dataset: {}, style: {}, children: [] as Node[],
      on: {} as Record<string, Handler[]>, isConnected: true, clientHeight: 300, offsetHeight: 1000, offsetTop: 0,
      setAttribute: () => undefined, getAttribute: () => null, removeAttribute: () => undefined, remove: () => undefined,
      appendChild: (child: Node) => { node.children.push(child); },
      addEventListener: (type: string, handler: Handler) => { (node.on[type] ??= []).push(handler); },
      focus: () => { active = node; for (const handler of node.on['focus'] ?? []) handler({}); },
      closest: () => (node.className.includes('vireoplay-setting-row') ? node : null),
    };
    return node;
  };
  const body = make();
  const doc = {
    documentElement: make(), head: make(), body, createElement: make, addEventListener: () => undefined,
    get activeElement() { return active; },
  } as unknown as Document;
  const store = new ConfigurationStore(new InMemoryStorageAdapter());
  await store.load();
  const ui = new FluxUIModule({ config: store, document: doc });
  ui.enable();
  ui.open();
  const all = (node: Node): Node[] => [node, ...node.children.flatMap(all)];
  const overlay = body.children[0] as Node;
  const last = (match: (node: Node) => boolean): Node => all(overlay).filter(match).at(-1) as Node;
  const row = (id: string): Node => last((node) => node.dataset['id'] === id);
  const fire = (node: Node, type: string, event: object = {}): void => { for (const handler of node.on[type] ?? []) handler(event); };
  const move = (target: Node, x: number, y: number): void => fire(overlay, 'mousemove', { target, clientX: x, clientY: y });

  // The panel opens under a still pointer: focus stays on the categories.
  move(row('contentFilter.enabled'), 10, 10);
  move(row('contentFilter.enabled'), 10, 10);
  expect(ui.getView()).toBe('menu');
  // Crossing a category does not open it.
  move(last((node) => node.dataset['page'] === 'Video' && node.className === 'vf-nav-row'), 5, 40);
  expect(ui.getView()).toBe('menu');
  move(row('contentFilter.cosmeticFiltering'), 60, 40);
  expect([ui.getView(), ui.getFocusedIndex()]).toEqual(['Ads', 1]);

  const wheel = { deltaY: 200, deltaMode: 0, stopped: 0, preventDefault() { this.stopped += 1; }, stopPropagation() { this.stopped += 1; } };
  fire(overlay, 'wheel', wheel);
  expect(wheel.stopped).toBe(2);
  expect(ui.getFocusedIndex()).toBe(1);
  const track = (): Node & { style: Record<string, string> } => last((node) => node.className.split(' ').includes('vf-track')) as never;
  expect(track().style['transform']).toBe('translateY(-200px)');
  fire(overlay, 'wheel', { ...wheel, deltaY: 9000 });
  expect(track().style['transform']).toBe('translateY(-700px)');

  // The title of a page goes back to the row that opened it.
  ui.openPage('Activity');
  fire(last((node) => node.className.includes('vf-return')), 'click');
  expect([ui.getView(), ui.pageRows('Ads')[ui.getFocusedIndex()]]).toEqual(['Ads', 'page.Activity']);
  ui.dispose();
});
