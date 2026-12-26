import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Least-privilege manifest (ADR 0002): patch 0002 keeps only the permissions that verified TV
// playback, voice search, networking and background playback use, drops Chromium's test-only
// services, and turns off the advertising ID permission through the upstream template switch.

const ROOT = join(dirname(new URL(import.meta.url).pathname), '../..');
const PATCH = readFileSync(join(ROOT, 'engine/cobalt/patches/0002-tv-launcher-identity.patch'), 'utf8');

/** The diff section of one file in the patch. */
function section(path: string): string {
  const start = PATCH.indexOf(`diff --git a/${path} b/${path}`);
  expect(start, path).toBeGreaterThanOrEqual(0);
  const next = PATCH.indexOf('\ndiff --git ', start + 1);
  return PATCH.slice(start, next < 0 ? undefined : next);
}

describe('patch 0002 manifest', () => {
  const manifest = section('cobalt/shell/android/shell_apk/AndroidManifest.xml.jinja2');
  const build = section('cobalt/android/BUILD.gn');

  it('removes the permissions nothing in the app uses', () => {
    for (const permission of ['ACCESS_COARSE_LOCATION', 'CAMERA', 'VIBRATE', 'WRITE_EXTERNAL_STORAGE', 'GET_ACCOUNTS']) {
      expect(manifest, permission).toContain(`-    <uses-permission android:name="android.permission.${permission}"/>`);
    }
    for (const kept of ['INTERNET', 'RECORD_AUDIO', 'WAKE_LOCK', 'FOREGROUND_SERVICE_MEDIA_PLAYBACK']) {
      expect(manifest, kept).not.toContain(`-    <uses-permission android:name="android.permission.${kept}"`);
    }
  });

  it('drops the test-only child process services', () => {
    expect(manifest).toContain('-        <service android:name="org.chromium.content_shell_apk.ChildProcessLauncherTestHelperService"');
    expect(manifest).toContain('-        <service android:name="org.chromium.content_shell_apk.TestChildProcessService{{ i }}"');
    expect(manifest).toContain('-        <meta-data android:name="org.chromium.content.browser.NUM_TEST_SERVICES"');
  });

  it('turns off the advertising ID permission with an empty, falsy template value', () => {
    // Template variables are strings: "false" would be truthy and keep the permission.
    expect(build).toContain('+    "enable_ad_id_permission=",');
    expect(build).not.toMatch(/enable_ad_id_permission=(false|False|0)"/);
  });

  it('enables the six Cobalt features in every build and Perfetto only in debuggable ones', () => {
    // CobaltActivity reads a single cobalt.ENABLE_FEATURES entry, so the condition stays inside its value.
    const added = manifest.split('\n').filter((line) => line.startsWith('+')).join('\n');
    const values = [...added.matchAll(/android:name="cobalt\.ENABLE_FEATURES"\s*\+?\s*android:value="(.*)"\/>/g)].map((m) => m[1]);
    expect(values).toHaveLength(1);
    const value = values[0] ?? '';
    const condition = /\{% if debuggable == 'true' %\}(.*?)\{% endif %\}/;
    const release = value.replace(condition, '').split(';');
    const debug = value.replace(condition, '$1').split(';');
    expect(release).toEqual([
      'CobaltAnimationTileLookahead', 'CobaltSkipSyncGpuChannelWhenHidden', 'CobaltStartupPreconnect',
      'CobaltFlushHttpServerPropertiesOnPause', 'CobaltGaneshResourceCacheLimit',
      'CobaltSkipTrustedHeaderClient',
    ]);
    expect(debug).toEqual([...release, 'EnablePerfettoSystemTracing']);
    expect(manifest).toContain('-            <meta-data android:name="cobalt.ENABLE_FEATURES" android:value="EnablePerfettoSystemTracing"/>');
  });
});
