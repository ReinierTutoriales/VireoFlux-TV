# VireoFlux TV

<img src="assets/brand/vireoflux-banner.svg" alt="VireoFlux TV" width="480">

**Stream smarter.**

Next-generation video streaming client for Android TV and Google TV. Engineered for performance, privacy, modularity, and seamless playback.

Independent project by ReinierTutoriales.

**Status:** built on official Cobalt `27.lts.22` with patches 0001 to 0007. The `android-arm` APK builds and passes its verifier in CI. FluxShield (native Rust engine with a signed rule channel) and the TypeScript modules (FluxUI, FluxSpeed, FluxSkip, ClearView, FluxDisplay, FluxCaptions, FluxUpdate and the player tools) are tested on host. Nothing is validated on an Android TV yet; see [pending work](docs/PENDING-WORK.md).

## Engineering
- [Master engineering directive](docs/DIRECTIVE.md)
- [Functional architecture](docs/FEATURES.md)
- [Engineering guide](docs/ENGINEERING-GUIDE.md)
- [Architecture and technology decisions](docs/ARCHITECTURE.md)
- [Roadmap and requirements](docs/ROADMAP.md)
- [Pending work and device gates](docs/PENDING-WORK.md)
- [Quality gates and regression matrix](docs/VALIDATION.md)
- [Build and maintenance strategy](docs/BUILD.md)
- [Development rules](AGENTS.md)
- [Third-party and licensing policy](THIRD_PARTY_NOTICES.md)

## License
Original VireoFlux TV software is licensed under [GPL-3.0-only](LICENSE). Third-party components retain their applicable licenses and notices. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Prior valid grants remain unaffected.
