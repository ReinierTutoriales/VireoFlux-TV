# VireoPlayTV

<img src="assets/brand/vireoplay-readme.svg" alt="VireoPlayTV" width="640">

VireoPlayTV is an independent client for YouTube on Android TV and Google TV. It runs on Cobalt and provides playback controls and settings designed for a TV remote.

## Download and install

**[Download the latest release](https://github.com/ReinierTutoriales/VireoPlayTV/releases/latest)**

The published APK is for **32-bit ARM (`armeabi-v7a`)**. Open the release notes for installation instructions, the APK SHA-256 and the signing certificate fingerprint.

## Features

- **FluxShield** provides native content filtering, optional cosmetic filtering and signed rule updates.
- **Playback controls** include speed presets, a play queue, subtitle styling and display options that depend on device support.
- **FluxSkip and ClearView** offer optional community-based segment skipping and title or artwork replacements.

## Support

- [Report a problem](https://github.com/ReinierTutoriales/VireoPlayTV/issues/new), or use **System → Support and creator → Report a problem** on the TV, which fills in your version and Android.
- [Donate with PayPal](https://www.paypal.com/paypalme/ReinierTutoriales) to support the creator. Donations are voluntary and unlock nothing.

## Development

| Start here | What it covers |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) · [Feature contracts](docs/FEATURES.md) | Runtime layers, repository layout and feature boundaries |
| [Build and release guide](docs/BUILD.md) · [Engineering guide](docs/ENGINEERING-GUIDE.md) | Local checks, Cobalt builds, packaging and signing |
| [FluxShield maintenance guide · Español](docs/FLUXSHIELD.md) | Filtering layers, dependency reviews, regression tests and signed rule delivery |
| [Validation](docs/VALIDATION.md) · [Pending work](docs/PENDING-WORK.md) | Verified results by build and the checks still open |
| [Project rules](AGENTS.md) · [Roadmap](docs/ROADMAP.md) | Development workflow and planned work |

## License
Original VireoPlayTV software is licensed under [GPL-3.0-only](LICENSE). Third-party components retain their applicable licenses and notices. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Prior valid grants remain unaffected.
