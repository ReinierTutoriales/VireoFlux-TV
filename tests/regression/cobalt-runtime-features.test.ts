import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const patch = readFileSync(
  "engine/cobalt/patches/0007-cobalt-runtime-features.patch",
  "utf8",
);
const series = readFileSync("engine/cobalt/patches/SERIES", "utf8");

// Feature names as defined in Cobalt 27.lts.22 (cobalt/browser/features.cc and
// cobalt/media/audio/cobalt_audio_device_factory.cc).
const ENABLED = [
  "EnablePerfettoSystemTracing",
  "CobaltStartupPreconnect",
  "CobaltFlushHttpServerPropertiesOnPause",
  "CobaltFreezeOnBackground",
  "EnableCobaltMemoryPressureEvaluator",
  "CobaltAsyncAudioSinkCreate",
];

function addedFeatureValue(): string[] {
  const line = patch
    .split("\n")
    .find(
      (l) =>
        l.startsWith("+") &&
        l.includes('android:name="cobalt.ENABLE_FEATURES"'),
    );
  const value = line?.match(/android:value="([^"]*)"/)?.[1];
  return value ? value.split(";") : [];
}

describe("Cobalt 27 runtime features (patch 0007)", () => {
  it("enables exactly the reviewed features and keeps the upstream one", () => {
    expect(addedFeatureValue()).toEqual(ENABLED);
  });

  it("only changes the activity feature meta-data line", () => {
    const changed = patch
      .split("\n")
      .filter((l) => /^[+-][^+-]/.test(l))
      .filter((l) => !/^\+\s*(\{#|memory pressure)/.test(l));
    expect(changed).toHaveLength(2);
    expect(changed[0]).toContain(
      'android:value="EnablePerfettoSystemTracing"/>',
    );
  });

  it("does not enable diagnostic or ablation features", () => {
    for (const name of addedFeatureValue()) {
      expect(name).not.toMatch(
        /Ablation|Hang|Test|Metrics|SkipTrustedHeader|DisableSplash/,
      );
    }
  });

  it("is listed in the patch series with a removal condition", () => {
    const entry = series.slice(
      0,
      series.indexOf("0007-cobalt-runtime-features.patch"),
    );
    expect(entry.split("# Purpose:").pop()).toContain("Removal condition:");
  });
});
