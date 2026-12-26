import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  classify,
  diff,
  extract,
  hasChanges,
  LOCK_PATH,
  report,
  RULES_PATH,
  updateLock,
  validateLock,
  type UpstreamLock,
} from '../../tooling/fluxshield-upstream.mjs';

const read = (rel: string): string => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');

// Lines copied from the reference lists reviewed on 2026-12-05.
const UBO = [
  '! https://github.com/uBlockOrigin/uAssets/issues/15632',
  'youtube.com##.ytlr-horizontal-list-renderer__items > .yt-virtual-list__item--selected:has-text(Ad)',
  '||googlevideo.com/initplayback?source=youtube&*c=TVHTML5&*oad=$xhr,domain=youtube.com',
  'm.youtube.com,music.youtube.com,youtubekids.com##+js(json-prune, playerResponse.adPlacements playerResponse.playerAds adSlots important)',
  'm.youtube.com,www.youtube.com##+js(set, ytInitialPlayerResponse.adSlots, undefined)',
  "www.youtube.com##+js(trusted-replace-xhr-response, /\"adPlacements.*?(\"adSlots\")/gms, $1, /playlist\\?list=|\\/player(?:\\?.+)?$|watch\\?[tv]=/)",
  'tv.youtube.com,www.youtube.com##+js(json-prune-fetch-response, reelWatchSequenceResponse.entries.[-].command.reelWatchEndpoint.adClientParams.isAd, , propsToMatch, url:/reel_watch_sequence?)',
  'm.youtube.com##+js(json-edit-fetch-response, ..itemSectionRenderer.contents.*[?.adSlotRenderer], propsToMatch, /get_watch)',
  '/\\.googlevideo\\.com\\/videoplayback\\?expire=(?:[02-9]\\d+|1[1-68-9]\\d+|17[1-7]\\d+)&/$xhr,3p,method=get,domain=www.youtube.com',
  '||youtube.com/youtubei/v1/log_event',
].join('\n');
const EASYLIST = '||youtube.com/youtubei/v1/player/ad_break\n||youtube.com/pagead/\n';

describe('FluxShield upstream watch: classification', () => {
  it('ignores rules for other sites and non-TV elements', () => {
    for (const line of [
      '! youtube.com comment',
      '||youtube.com/embed/*$domain=1shortlink.com',
      '||hager.com/*/youtubeblocker.js$script,1p',
      '*$frame,denyallow=facebook.com|google.com|youtube.com,domain=foxseotools.com',
      '||googlevideo.com^$media,redirect=noopmp4-1s,domain=mlb.com',
      'www.youtube.com###toast:has(> #text-container)',
      'example.com##+js(json-prune, adPlacements)',
    ]) {
      expect(classify(line), line).toBeNull();
    }
  });

  it('keeps rules for the ad hosts that serve YouTube, whatever list names them', () => {
    for (const line of ['||2mdn.net^$~media,third-party', '||g.doubleclick.net^', '||adservice.google.', '||google.*/pagead/lvz?', '||fcmatch.youtube.com^', '||google-analytics.com^$script', '/csi_204?$ping', '||google.com/gen_204?']) {
      expect(classify(line)?.kind, line).toBe('network');
    }
    for (const line of [
      '||google.com/adsense/search/ads.js',
      '/generate_204?$image',
      '||play.google.com/store/apps/*referrer$removeparam=referrer',
      '||not2mdn.net^',
      '||g.doubleclick.net/gampad/ads$domain=example.com',
      '@@||g.doubleclick.net/pagead/x$script',
    ]) {
      expect(classify(line), line).toBeNull();
    }
  });

  it('keeps TV-relevant network, cosmetic and scriptlet rules', () => {
    expect(classify('||youtube.com/youtubei/v1/player/ad_break')?.kind).toBe('network');
    expect(classify(UBO.split('\n')[8] ?? '')?.kind).toBe('network');
    expect(classify(UBO.split('\n')[1] ?? '')?.kind).toBe('cosmetic');
  });

  it('extracts ad-data keys and endpoints from scriptlets without their flags', () => {
    const current = extract([{ id: 'ubo/filters.txt', text: UBO }, { id: 'easylist/easylist_specific_block.txt', text: EASYLIST }]);
    expect(current.keys).toEqual(['adPlacements', 'adSlotRenderer', 'adSlots', 'isAd', 'playerAds']);
    expect(current.endpoints).toEqual(['get_watch', 'player', 'playlist', 'reel_watch_sequence', 'watch']);
    expect(current.scriptlets).toBe(5);
    expect(Object.keys(current.rules)).toHaveLength(6);
    expect(current.rules['||youtube.com/pagead/']).toBe('easylist/easylist_specific_block.txt');
  });
});

describe('FluxShield upstream watch: review workflow', () => {
  const sources = [{ id: 'ubo/filters.txt', text: UBO }];
  const base: UpstreamLock = { schema: 1, reviewed: '2026-12-05', rules: {}, pruneKeys: {}, scriptletEndpoints: [] };
  const lock = updateLock(base, extract(sources), '2026-12-05');

  it('ignores scriptlet text churn that keeps the same keys and endpoints', () => {
    const churned = UBO.replace('/gms, $1,', '/gms, $1 ,').replace('important)', 'legacyImportant)');
    expect(hasChanges(diff(lock, extract([{ id: 'ubo/filters.txt', text: churned }])))).toBe(false);
  });

  it('reports a new rule or key and records it as pending until a decision is made', () => {
    const next = extract([{ id: 'ubo/filters.txt', text: `${UBO}\n||youtube.com/youtubei/v1/new_ads\nwww.youtube.com##+js(json-prune, adBreakParams)` }]);
    const d = diff(lock, next);
    expect(d.rulesAdded).toEqual(['||youtube.com/youtubei/v1/new_ads']);
    expect(d.keysAdded).toEqual(['adBreakParams']);
    const updated = updateLock(lock, next, '2026-12-06');
    expect(updated.rules['||youtube.com/youtubei/v1/new_ads']?.decision).toBe('pending');
    expect(validateLock(updated, '').some((e) => e.startsWith('pending decision'))).toBe(true);
  });

  it('confirms decisions against the packaged list', () => {
    const rules = '!vf-prune player member adPlacements\n||youtube.com/youtubei/v1/log_event\n';
    const decided: UpstreamLock = {
      ...base,
      rules: { '||youtube.com/youtubei/v1/log_event': { source: 'ubo/privacy.txt', decision: 'adopted', as: '||youtube.com/youtubei/v1/log_event' } },
      pruneKeys: { adPlacements: { decision: 'covered' } },
    };
    expect(validateLock(decided, rules)).toEqual([]);
    expect(validateLock(decided, '!vf-prune player member adPlacementsX\n')).toEqual([
      'adopted rule missing from list: ||youtube.com/youtubei/v1/log_event',
      'key adPlacements is not pruned by any !vf-prune rule',
    ]);
  });

  it('never lets upstream text start a workflow command line in the report', () => {
    const hostile = '||youtube.com/x`\n::add-mask::secret';
    const text = report({ ...diff(base, extract([])), rulesAdded: [hostile] }, extract([]));
    expect(text.split('\n').some((line) => line.startsWith('::'))).toBe(false);
    expect(text).toContain("  - `||youtube.com/x' ::add-mask::secret`");
  });

  it('keeps every committed decision consistent with the packaged rule list', () => {
    const committed = JSON.parse(read(LOCK_PATH)) as UpstreamLock;
    expect(validateLock(committed, read(RULES_PATH))).toEqual([]);
    expect(Object.values(committed.rules).every((d) => d.decision !== 'pending')).toBe(true);
  });
});
