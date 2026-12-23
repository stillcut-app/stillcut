//! A cancellable gap between the user's system picker choice and the first
//! frame. The recorder owns the clock, so a hidden webview cannot start a
//! second capture or leave a pending take unaccounted for.
use crate::Cmd;
use std::{
    sync::{Mutex, mpsc},
    time::Duration,
};

#[derive(Default)]
pub(super) struct Countdown(Mutex<Option<mpsc::Sender<()>>>);

impl Countdown {
    pub fn cancel(&self) -> bool {
        if let Some(tx) = self.0.lock().unwrap().take() {
            let _ = tx.send(());
            true
        } else {
            false
        }
    }

    /// Called only on the exclusive recording worker. Consume the same
    /// sender on completion and cancellation so a last-millisecond cancel
    /// wins if it was acknowledged before the worker left this state.
    pub fn wait(
        &self,
        seconds: u8,
        tick: Duration,
        mut notify: impl FnMut(u8) -> Cmd<()>,
    ) -> Cmd<()> {
        if seconds == 0 {
            return Ok(());
        }
        let (tx, rx) = mpsc::channel();
        *self.0.lock().unwrap() = Some(tx);
        let result = (|| {
            for remaining in (1..=seconds).rev() {
                notify(remaining)?;
                if rx.recv_timeout(tick) != Err(mpsc::RecvTimeoutError::Timeout) {
                    break;
                }
            }
            Ok(())
        })();
        let cancelled = self.0.lock().unwrap().take().is_none();
        let clear = notify(0);
        if cancelled {
            return Err("Capture cancelled".into());
        }
        result.and(clear)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn countdown_is_one_shot_and_skip_has_no_events() {
        let timer = Countdown::default();
        let mut events = Vec::new();
        for seconds in [2, 0] {
            timer
                .wait(seconds, Duration::ZERO, |s| {
                    events.push(s);
                    Ok(())
                })
                .unwrap();
        }
        assert_eq!(events, [2, 1, 0]);
        assert!(!timer.cancel());
    }

    #[test]
    fn cancellation_clears_the_display_without_starting_or_poisoning_a_future_take() {
        let timer = Countdown::default();
        for stop in [2, 1] {
            let mut events = Vec::new();
            let result = timer.wait(2, Duration::ZERO, |s| {
                events.push(s);
                if s == stop {
                    assert!(timer.cancel());
                    assert!(!timer.cancel());
                }
                Ok(())
            });
            assert_eq!(result, Err("Capture cancelled".into()));
            assert_eq!(events.last(), Some(&0));
            assert_eq!(events.len(), usize::from(4 - stop));
        }
        assert_eq!(timer.wait(1, Duration::ZERO, |_| Ok(())), Ok(()));
    }

    #[test]
    fn a_failed_notification_cannot_start_a_hidden_take() {
        let timer = Countdown::default();
        let mut cleared = false;
        let result = timer.wait(5, Duration::ZERO, |s| {
            if s == 0 {
                cleared = true;
                Ok(())
            } else {
                Err("Unavailable".into())
            }
        });
        assert!(cleared);
        assert_eq!(result, Err("Unavailable".into()));
        assert!(!timer.cancel());
    }
}
