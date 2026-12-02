---
name: tv-ui
description: Use for Android TV UI, focus, remote, accessibility and Compose integration.
---

# TV UI
Use official TV design/navigation and Compose guidance. Keep Cobalt content surface and native settings/dialogs distinct; one owner of focus, Back and playback commands, no competing controllers or hidden legacy focus targets. Prefer TV Material 3 for native UI and one typed Material Symbols Rounded catalog/renderer where compatible. AMOLED pure black, legibility at distance, visible focused/pressed/disabled states, safe margins and localization including RTL. No browser toolbar/tabs/pointer assumptions.
Distinguish D-pad, mouse/pointer, touch, gamepad and keyboard. Test real callbacks, focus restoration, dynamic list identity, actual visible controls and Back from innermost layer. Long press may open a dialog while key remains held: test repeated ACTION_DOWN and release so first item does not activate accidentally. Long-lived pointer handlers must use current state/callbacks; test after changing state. Motion must not delay input. Use resource strings and accessibility semantics.
During migration inventory callers and remove obsolete adapters/resources after equivalent coverage; do not recreate engine on recomposition. When patching Android Java targets in GN, verify `resources_package` and `deps` so `R` imports match the target owning `strings.xml`. For TV overlay clocks, align updates to minute boundaries and clear all timers when disabled or unmounted. Check official pointer remote property and API support before enabling. Verify normal and focused screenshots, long text, RTL, physical remote and low-memory TV. Baseline Profiles cover native code; measure release frame timing separately.
Sources: https://developer.android.com/training/tv/get-started/navigation ; https://developer.android.com/design/ui/tv ; https://developer.android.com/develop/ui/compose/side-effects
