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

  it('regression: the release workflow and its harness run the release step tests and the FluxUpdate mirror test', () => {
    for (const file of ['.github/workflows/release-apk.yml', 'tooling/test-release-promotion.py']) {
      expect(route(file), file).toMatchObject({ ts: 'true', cobalt: 'true' });
    }
  });

  it('runs the codec preference and upstream fix watch checks when their inputs change', () => {
    expect(route('tooling/test-codec-preference.py').cobalt).toBe('true');
    expect(route('tooling/test-content-engine-service.py').cobalt).toBe('true');
    expect(route('tooling/check-upstream-fixes.py').cobalt).toBe('true');
    expect(route('tooling/test-check-upstream-fixes.py').cobalt).toBe('true');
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

describe('rule generation gate', () => {
  const step = workflow.split('Require a newer generation for a changed rule manifest')[1]?.split('      - name:')[0] ?? '';

  it('checks both the PR base and the previous main tip', () => {
    expect(step).toContain("github.event_name == 'pull_request' || github.event_name == 'push'");
    expect(step).toContain('github.event.pull_request.base.sha || github.event.before');
  });

  it('accepts initial and unchanged manifests, but rejects a reused or older generation', () => {
    const script = step.split('run: |')[1] ?? '';
    expect(script).toContain('git show');
    const run = (previous: string, changed: boolean, base = 'a'.repeat(40)) => execFileSync('bash', ['-c', `
      git() {
        case "$1" in
          rev-parse) test "$BASE_SHA" != missing ;;
          cat-file) test -n "$PREVIOUS" ;;
          diff) test "$CHANGED" = false ;;
          show) printf 'generation %s\\n' "$PREVIOUS" ;;
          *) exit 2 ;;
        esac
      }
      ${script}`], { env: { ...process.env, BASE_SHA: base, PREVIOUS: previous, CHANGED: String(changed) }, stdio: 'pipe' });
    const current = Number(readFileSync('engine/content-filter/lists/default-rules.manifest', 'utf8').match(/^generation (\d+)$/m)?.[1]);
    expect(Number.isSafeInteger(current)).toBe(true);
    run('', true);
    run('', true, '0'.repeat(40));
    expect(() => run('', true, 'missing')).toThrow();
    run(String(current), false);
    run(String(current - 1), true);
    expect(() => run(String(current), true)).toThrow();
    expect(() => run(String(current + 1), true)).toThrow();
  });
});
