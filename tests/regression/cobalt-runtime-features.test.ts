import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const patch = readFileSync('engine/cobalt/patches/0007-cobalt-runtime-features.patch', 'utf8');
const series = readFileSync('engine/cobalt/patches/SERIES', 'utf8');

// Feature names as defined in Cobalt 27.lts.22 (cobalt/browser/features.cc and
// cobalt/media/audio/cobalt_audio_device_factory.cc). Every feature that
// remains off is listed with its reason in docs/VALIDATION.md.
const ENABLED = [
  'EnablePerfettoSystemTracing',
  'CobaltStartupPreconnect',
  'CobaltFlushHttpServerPropertiesOnPause',
  'CobaltFreezeOnBackground',
  'EnableCobaltMemoryPressureEvaluator',
  'CobaltAsyncAudioSinkCreate',
  'CobaltSkipTrustedHeaderClient',
];

function addedFeatureValue(): string[] {
  const line = patch
    .split('\n')
    .find((l) => l.startsWith('+') && l.includes('android:name="cobalt.ENABLE_FEATURES"'));
  const value = line?.match(/android:value="([^"]*)"/)?.[1];
  return value ? value.split(';') : [];
}

describe('Cobalt 27 runtime features (patch 0007)', () => {
  it('enables exactly the reviewed features and keeps the upstream one', () => {
    expect(addedFeatureValue()).toEqual(ENABLED);
  });

  it('only changes the activity feature meta-data line', () => {
    const changed = patch
      .split('\n')
      .filter((l) => /^[+-][^+-]/.test(l))
      .filter((l) => !/^\+\s*(\{#|memory pressure, audio)/.test(l));
    expect(changed).toHaveLength(2);
    expect(changed[0]).toContain('android:value="EnablePerfettoSystemTracing"/>');
  });

  it('does not enable diagnostic, ablation or screen-removing features', () => {
    for (const name of addedFeatureValue()) {
      expect(name).not.toMatch(/Ablation|Hang|Test|Metrics|Attribution|Disable/);
    }
  });

  it('documents every feature that stays off', () => {
    const validation = readFileSync('docs/VALIDATION.md', 'utf8');
    const off = [
      'CobaltNativeMemoryAblation', 'CobaltGpuMemoryAblation', 'HangWatcherLongHangKill',
      'HangReporting', 'HangWatchMainThreadDump', 'HangWatchIOThreadDump',
      'HangWatchThreadPoolDump', 'HangWatcherLongHangDetection', 'CobaltMetricsInterval',
      'CobaltMemoryAttributionManager', 'CobaltStabilityMetricsDeduplication', 'TestFinchFeature',
      'ExperimentConfigExpiration', 'SplashScreenConfig', 'EnableUserAgentFinchToken', 'InMemoryUpdatesMemoryBuffer',
      'EnableCachedSplashFile', 'ForceVideoSplashScreen', 'DisableSplashScreen',
      'DisableNetworkDialogDismissButton',
    ];
    for (const name of off) expect(validation).toContain(`\`${name}\``);
  });

  it('is listed in the patch series with a removal condition', () => {
    const entry = series.slice(0, series.indexOf('0007-cobalt-runtime-features.patch'));
    expect(entry.split('# Purpose:').pop()).toContain('Removal condition:');
  });
});
