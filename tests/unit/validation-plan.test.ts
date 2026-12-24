import { describe, expect, it } from 'vitest';
import { formatPlan, planValidation } from '../../tooling/plan-validation.mjs';

describe('validation plan', () => {
  it('never asks for an engine build for documentation or tests', () => {
    const plan = planValidation(['docs/ROADMAP.md', 'tests/unit/core-contracts.test.ts', 'engine/cobalt/build-config/README.md']);
    expect(plan.apk).toBe('none');
    expect(plan.checks.map((c) => c.id)).toEqual(['docs', 'typescript']);
    expect(formatPlan(plan)).toContain('Verify that an APK exists');
    expect(formatPlan(planValidation([]))).toContain('No engine build is required by this diff');
  });

  it('treats runtime modules as bundle-only APK changes', () => {
    const plan = planValidation(['modules/interface/flux-ui.ts', 'core/runtime/tv-document.ts']);
    expect(plan.apk).toBe('bundle');
    expect(plan.nativeInputs).toEqual([]);
    expect(plan.bundleInputs).toHaveLength(2);
  });

  it('requires an engine build for patches, locks, native filter sources and build scripts', () => {
    for (const file of [
      'engine/cobalt/patches/0004-vireoplay-runtime-bridge.patch',
      'engine/cobalt/upstream.lock',
      'engine/content-filter/src/lib.rs',
      'engine/content-filter/vendor/adblock/src/filters/fb_builder.rs',
      'engine/content-filter/vendor/adblock/Cargo.toml',
      'engine/content-filter/keys/rules-signing.pub',
      'tooling/build-cobalt.sh',
      '.github/workflows/cobalt-engine-job.yml',
    ]) {
      expect(planValidation([file]).apk, file).toBe('native');
    }
  });

  it('ships rule-list changes through the signed channel instead of an APK', () => {
    const plan = planValidation(['engine/content-filter/lists/default-rules.txt', 'engine/content-filter/lists/default-rules.sha256']);
    expect(plan.apk).toBe('rules');
    expect(formatPlan(plan)).toContain('fluxshield-rules workflow');
    expect(planValidation(['engine/content-filter/lists/default-rules.txt', 'modules/a.ts']).apk).toBe('bundle');
  });

  it('keeps native filter tests and CI routing out of the APK decision', () => {
    const plan = planValidation(['engine/content-filter/tests/fixtures/verification-rules.txt', '.github/workflows/ci.yml']);
    expect(plan.apk).toBe('none');
    expect(plan.checks.map((c) => c.id)).toEqual(['content-filter', 'workflows']);
  });

  it('lets native inputs win over bundle inputs and deduplicates files', () => {
    const plan = planValidation(['modules/a.ts', 'engine/cobalt/patches/SERIES', 'modules/a.ts', '']);
    expect(plan.apk).toBe('native');
    expect(plan.files).toEqual(['engine/cobalt/patches/SERIES', 'modules/a.ts']);
    expect(plan.checks.map((c) => c.id)).toEqual(['docs', 'typescript', 'patches']);
  });
});
