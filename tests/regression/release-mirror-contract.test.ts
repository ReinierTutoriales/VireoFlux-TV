import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ConfigurationStore } from '../../core/configuration/configuration-store.js';
import { CHANNEL_RELEASE_URL, FluxUpdateModule } from '../../modules/update/flux-update.js';

// Same build as tooling/test-release-promotion.py.
const APK_BYTES = 'apk bytes for the release promotion test';
const DIGEST = createHash('sha256').update(APK_BYTES).digest('hex');

describe('release mirror written by release-apk', () => {
  it('is read by FluxUpdate as the verified APK and digest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vireoflux-mirror-'));
    try {
      // Runs the real workflow step against stand-ins and keeps the mirror of each published scenario.
      execFileSync('python3', ['tooling/test-release-promotion.py', '--emit-mirror', dir], { stdio: 'pipe' });
      const files = readdirSync(dir).sort();
      expect(files).toEqual(['new-release.json', 'promoted-draft.json']);
      for (const file of files) {
        const mirror = readFileSync(join(dir, file), 'utf8');
        const config = new ConfigurationStore();
        await config.load();
        // The API is refused, as under a shared address quota, so the mirror answers.
        const fetchFn = vi.fn(async (url: string) =>
          url === CHANNEL_RELEASE_URL ? new Response(mirror, { status: 200 }) : new Response('quota', { status: 403 }),
        );
        const update = new FluxUpdateModule({ config, fetchFn, currentVersion: '0.1.12', abi: 'armeabi-v7a' });
        update.enable();
        const result = await update.checkForUpdate(undefined, true);
        expect(result, file).toMatchObject({
          status: 'update_available',
          update: {
            version: '9.9.9',
            assetName: 'VireoFlux-TV-9.9.9-armeabi-v7a-gold.apk',
            assetUrl: 'https://github.com/ReinierTutoriales/VireoFlux-TV/releases/download/v9.9.9/VireoFlux-TV-9.9.9-armeabi-v7a-gold.apk',
            sha256: DIGEST,
          },
        });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
