//! Choice of the request form that asks for playback without ads.
//!
//! The server can stop honoring one form and keep honoring another. The rotation starts at the
//! first form of the rules and moves to the next one only on evidence that the active one failed:
//!
//! - The player response still schedules ads and the server then makes the player wait for them.
//!   Either sign alone proves nothing: pruning already removes a schedule, and a wait can be
//!   ordinary pacing. [`MAX_HELD_STARTS`] such starts reject the form.
//! - With a form other than the first, the video is refused. That rejects the form at once, so it
//!   costs one failed start and not every one after it.
//!
//! After the last form the first one returns and stays until the app restarts or new rules load:
//! playback never depends on finding a form that works.

use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// Held starts that reject a form. One can come from a request sent before the last change.
const MAX_HELD_STARTS: u8 = 2;
/// How long after the player response a wait still belongs to the start of that playback.
const START_WINDOW: Duration = Duration::from_secs(10);

/// What a player response says about the request that asked for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PlayerResponse {
    WithoutAds,
    WithAds,
    Refused,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Playback {
    /// No request with the active form is being followed.
    Idle,
    Requested,
    /// The response scheduled ads at this time.
    AdsScheduled(Instant),
}

#[derive(Debug)]
struct State {
    playback: Playback,
    held_starts: u8,
    /// Forms rejected so far. All of them rejected means the first one is back for good.
    rejected: usize,
}

#[derive(Debug)]
pub(crate) struct Rotation {
    forms: usize,
    state: Mutex<State>,
}

impl Rotation {
    pub(crate) fn new(forms: usize) -> Self {
        Self {
            forms,
            state: Mutex::new(State {
                playback: Playback::Idle,
                held_starts: 0,
                rejected: 0,
            }),
        }
    }

    /// Index of the form for the next request.
    pub(crate) fn active(&self) -> usize {
        self.state().rejected % self.forms
    }

    /// Forms rejected since these rules loaded.
    pub(crate) fn rejected(&self) -> usize {
        self.state().rejected
    }

    /// Follows the playback of a request sent with the active form.
    pub(crate) fn requested(&self) {
        let mut state = self.state();
        if self.is_open(&state) {
            state.playback = Playback::Requested;
        }
    }

    /// Whether the next player response decides anything. Reading one costs a pass over it.
    pub(crate) fn awaits_response(&self) -> bool {
        self.state().playback == Playback::Requested
    }

    pub(crate) fn responded(&self, response: PlayerResponse, now: Instant) {
        let mut state = self.state();
        if state.playback != Playback::Requested {
            return;
        }
        state.playback = Playback::Idle;
        match response {
            PlayerResponse::WithAds => state.playback = Playback::AdsScheduled(now),
            // The first form changes nothing about availability: the video itself is refused.
            PlayerResponse::Refused if state.rejected > 0 => self.reject(&mut state),
            PlayerResponse::Refused | PlayerResponse::WithoutAds => {}
        }
    }

    /// The server asked the player for a wait long enough to be capped.
    pub(crate) fn held(&self, now: Instant) {
        let mut state = self.state();
        let Playback::AdsScheduled(since) = state.playback else {
            return;
        };
        // One start counts once, however many waits it brings.
        state.playback = Playback::Idle;
        if now.saturating_duration_since(since) > START_WINDOW {
            return;
        }
        state.held_starts += 1;
        if state.held_starts >= MAX_HELD_STARTS {
            self.reject(&mut state);
        }
    }

    /// Whether a rejection can still lead to another form.
    fn is_open(&self, state: &State) -> bool {
        self.forms > 1 && state.rejected < self.forms
    }

    fn reject(&self, state: &mut State) {
        state.playback = Playback::Idle;
        state.held_starts = 0;
        state.rejected += 1;
    }

    fn state(&self) -> MutexGuard<'_, State> {
        // Every update leaves the state valid, so a panic elsewhere does not taint it.
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use PlayerResponse::{Refused, WithAds, WithoutAds};

    fn start(rotation: &Rotation, response: PlayerResponse, wait: Option<Duration>) {
        let now = Instant::now();
        rotation.requested();
        rotation.responded(response, now);
        if let Some(wait) = wait {
            // A held start repeats its wait until the server releases the media.
            for _ in 0..5 {
                rotation.held(now + wait);
            }
        }
    }

    const SOON: Option<Duration> = Some(Duration::from_secs(1));

    #[test]
    fn changes_form_only_after_two_held_starts() {
        let rotation = Rotation::new(3);
        start(&rotation, WithAds, SOON);
        assert_eq!(rotation.active(), 0);
        // Starts without a problem in between do not clear the first one.
        start(&rotation, WithoutAds, None);
        start(&rotation, WithAds, SOON);
        assert_eq!((rotation.active(), rotation.rejected()), (1, 1));
        // The count starts again for the new form.
        start(&rotation, WithAds, SOON);
        assert_eq!(rotation.active(), 1);
    }

    #[test]
    fn one_sign_alone_is_not_a_rejection() {
        let rotation = Rotation::new(2);
        for _ in 0..10 {
            // A schedule that pruning removed, with no wait after it.
            start(&rotation, WithAds, None);
            // Ordinary pacing after a response without ads.
            start(&rotation, WithoutAds, SOON);
            // A wait well into the video.
            start(
                &rotation,
                WithAds,
                Some(START_WINDOW + Duration::from_secs(1)),
            );
            // A video that is not available.
            start(&rotation, Refused, SOON);
            // Waits and responses of playbacks that were not marked.
            rotation.responded(WithAds, Instant::now());
            rotation.held(Instant::now());
        }
        assert_eq!(rotation.rejected(), 0);
    }

    #[test]
    fn a_refused_video_drops_every_form_but_the_first() {
        let rotation = Rotation::new(3);
        start(&rotation, WithAds, SOON);
        start(&rotation, WithAds, SOON);
        assert_eq!(rotation.active(), 1);
        start(&rotation, Refused, None);
        assert_eq!(rotation.active(), 2);
        start(&rotation, Refused, None);
        // Every form was rejected: the first one is back and nothing changes it.
        assert_eq!((rotation.active(), rotation.rejected()), (0, 3));
        for response in [WithAds, WithAds, WithAds, Refused] {
            start(&rotation, response, SOON);
            assert!(!rotation.awaits_response());
        }
        assert_eq!((rotation.active(), rotation.rejected()), (0, 3));
    }

    #[test]
    fn a_single_form_is_never_followed() {
        let rotation = Rotation::new(1);
        rotation.requested();
        assert!(!rotation.awaits_response());
        start(&rotation, WithAds, SOON);
        start(&rotation, WithAds, SOON);
        assert_eq!((rotation.active(), rotation.rejected()), (0, 0));
    }
}
