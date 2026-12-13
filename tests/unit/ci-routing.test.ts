import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
const start = workflow.indexOf('          docs_or_locks=false');
const end = workflow.indexOf('          done <<< "$changed"', start);
const router = workflow.slice(start, end + '          done <<< "$changed"'.length);

/** Runs the CI path router on the given changed files and returns its three outputs. */
function route(...files: string[]): Record<string, string> {
  const script = `changed=$(printf '%s\\n' "$@")\n${router}\necho "docs=$docs_or_locks ts=$ts_or_modules cobalt=$cobalt_tooling"`;
  const out = execFileSync('bash', ['-c', script, 'route', ...files], { encoding: 'utf8' });
  const last = out.trim().split('\n').at(-1) ?? '';
  return Object.fromEntries(last.split(' ').map((pair) => pair.split('=') as [string, string]));
}

describe('CI path routing', () => {
  it('found the router in ci.yml', () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
  });

  it('regression: brand assets and their generators run the TypeScript tests', () => {
    for (const file of ['assets/brand/emblem.svg', 'tooling/build-brand-assets.py', 'tooling/build-ui-assets.py']) {
      expect(route(file).ts, file).toBe('true');
    }
  });

  it('validates version and manifest inputs even when changed alone', () => {
    for (const file of ['package.json', 'package-lock.json', 'tooling/rules-release.mjs', 'engine/content-filter/lists/default-rules.manifest']) {
      expect(route(file).docs, file).toBe('true');
    }
  });

  it('fails closed: a path no rule names runs every check', () => {
    expect(route('LICENSE')).toEqual({ docs: 'true', ts: 'true', cobalt: 'true' });
  });

  it('keeps documentation-only changes to the documentation checks', () => {
    expect(route('docs/VALIDATION.md')).toEqual({ docs: 'true', ts: 'false', cobalt: 'false' });
  });
});
