---
name: tv-ui
description: Use for Android TV UI, focus, remote, accessibility and Compose integration.
---

# TV UI
Use official TV design/navigation and Compose guidance. Keep Cobalt content surface and native settings/dialogs distinct; one owner of focus, Back and playback commands, no competing controllers or hidden legacy focus targets. Prefer TV Material 3 for native UI and one typed Material Symbols Rounded catalog/renderer where compatible. Overlay the TV client without restyling its own surfaces: neutral dark panels, inverted focused rows, one accent for on-state, legibility at distance, visible focused/pressed/disabled states, safe margins and localization including RTL. No browser toolbar/tabs/pointer assumptions.
Distinguish D-pad, mouse/pointer, touch, gamepad and keyboard. Test real callbacks, focus restoration, dynamic list identity, actual visible controls and Back from innermost layer. Traverse every settings page in every supported language. Move focus directly as well as with directional keys so a visibly focused row cannot disagree with the action selected by OK. Long press may open a dialog while key remains held: test repeated ACTION_DOWN and release so first item does not activate accidentally. Hold Right across page entry when the first row is adjustable. Check for duplicate handling with a second window capture listener. Long-lived pointer handlers must use current state/callbacks; test after changing state. Motion must not delay input. Use resource strings and accessibility semantics.
During migration inventory callers and remove obsolete adapters/resources after equivalent coverage; do not recreate engine on recomposition. When patching Android Java targets in GN, verify `resources_package` and `deps` so `R` imports match the target owning `strings.xml`. For TV overlay clocks, align updates to minute boundaries and clear all timers when disabled or unmounted. Check official pointer remote property and API support before enabling. Verify normal and focused screenshots, long text, RTL, physical remote and low-memory TV. Baseline Profiles cover native code; measure release frame timing separately.
Cobalt 27.lts exposes no page accessibility tree to TalkBack (`CobaltA11yHelper` is nine empty d-pad cells): ARIA alone is not spoken. Overlay UI speaks through Web Speech only while `h5vcc.accessibility.textToSpeech` is true; verify with TalkBack on the device, not with `uiautomator dump`. Refresh rate: a non-seamless switch needs `CHANGE_FRAME_RATE_ALWAYS` and the TV's match-content-frame-rate setting at Always; record that setting with every AFR result.
Sources: https://developer.android.com/training/tv/get-started/navigation ; https://developer.android.com/media/optimize/performance/frame-rate ; https://developer.android.com/design/ui/tv ; https://developer.android.com/develop/ui/compose/side-effects

Test the focused row and scroll indicator when changing settings expands or shortens descriptions without a resize event. Check both ends of the list before sending another key. With normal motion enabled, sample focus bounds between repeated D-pad events before transitions settle. Repeat after a font substitution, a click without prior focus and reuse of the same popup for another video.

Exercise overlapping inputs with the runtime wired up. While a QR is visible, send a held OK, a settings event and a manual skip prompt. Check which surface receives the next fresh key. Leave and reopen a settings page before a delayed reply arrives.

Inspect the launcher banner and Settings thumbnail on contrasting backgrounds. Check letter overlaps, ring winding, transparent corners and the legacy icon independently of the adaptive mask.

Change HDR availability while a quality list is open. Verify the focused value and the saved value across resume, including a vanished HDR variant. Count focus changes when opening a list directly from playback.

Keep player-reported selection marks and format IDs intact. Test a saved preference, offered stream and actual output that disagree, including a route change during the read.
