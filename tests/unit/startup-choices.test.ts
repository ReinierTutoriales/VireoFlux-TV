import { describe, expect, it, vi } from 'vitest';
import { SETTINGS_STORAGE_KEY } from '../../core/configuration/configuration-store.js';
import { holdAccountQuestion, isHomeRoute, START_PAGE_BROWSE_IDS } from '../../core/runtime/startup-choices.js';
import guide from '../fixtures/tv-client/guide.json' with { type: 'json' };

const ACTIONS = 'yt.leanback.default::recurring_actions';
const NOW = 1_800_000_000_000;
const WEEK = 7 * 86_400_000;

function area(skip: boolean | null, actions: unknown) {
  const values = new Map<string, string>();
  if (skip !== null) values.set(SETTINGS_STORAGE_KEY, JSON.stringify({ ui: { skipAccountQuestion: skip } }));
  if (actions !== undefined) values.set(ACTIONS, typeof actions === 'string' ? actions : JSON.stringify(actions));
  return { getItem: (key: string) => values.get(key) ?? null, setItem: vi.fn((key: string, value: string) => { values.set(key, value); }) };
}
const record = (lastFired: number) => ({
  data: { data: { whos_watching_fullscreen_zero_accounts: { lastFired, n: 1 }, other: { lastFired: 5 } }, v: 2 }, creation: 3,
});

describe('account question at start', () => {
  it('is held for a week while the option is on, and only it', () => {
    const storage = area(true, record(10));
    holdAccountQuestion(storage, NOW);
    expect(JSON.parse(storage.getItem(ACTIONS) ?? '')).toEqual(record(NOW + WEEK));
  });

  it('returns once the option is off, and is never touched before', () => {
    const held = area(false, record(NOW + WEEK));
    holdAccountQuestion(held, NOW);
    expect(JSON.parse(held.getItem(ACTIONS) ?? '')).toEqual(record(NOW));
    for (const skip of [false, null]) {
      const storage = area(skip, record(10));
      holdAccountQuestion(storage, NOW);
      expect(storage.setItem).not.toHaveBeenCalled();
    }
  });

  it('leaves missing or unknown data as it is', () => {
    for (const actions of [undefined, '{', '7', { data: [] }, { data: { data: { whos_watching_fullscreen_zero_accounts: {} } } }]) {
      const storage = area(true, actions);
      expect(() => holdAccountQuestion(storage, NOW)).not.toThrow();
      expect(storage.setItem).not.toHaveBeenCalled();
    }
  });
});

describe('start page', () => {
  it("opens destinations of the client's own side menu", () => {
    const text = JSON.stringify(guide);
    for (const id of Object.values(START_PAGE_BROWSE_IDS)) expect(text).toContain(`"browseId":"${id}"`);
  });

  it('replaces only the home the client opens by itself', () => {
    for (const path of ['/tv', '/tv/', '/tv#/', '/tv#/?x=1', '/tv?env_x=1#/', '/tv#/browse?c=FEtopics']) {
      expect(isHomeRoute(`https://www.youtube.com${path}`), path).toBe(true);
    }
    for (const path of ['/tv#/watch?v=aaaaaaaaaaa', '/tv?v=aaaaaaaaaaa', '/tv?launch=voice#/', '/tv#/browse?c=UCx', '/tv#/search', '/tv#/?v=a', '/tv/kids']) {
      expect(isHomeRoute(`https://www.youtube.com${path}`), path).toBe(false);
    }
  });
});
