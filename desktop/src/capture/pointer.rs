//! Optional local pointer metadata, sampled by the recorder thread only.
//! The only serializable coordinates are normalized to the recording frame.
use super::Bounds;
use anyhow::Result;
use serde::Serialize;

#[derive(Clone, Copy, PartialEq, Serialize, Debug)]
pub(super) struct Position {
    pub x: f64,
    pub y: f64,
}

impl Position {
    fn within(frame: Bounds, (x, y): (f64, f64)) -> Option<Self> {
        let x = (x - f64::from(frame.x)) / f64::from(frame.width);
        let y = (y - f64::from(frame.y)) / f64::from(frame.height);
        // Half-open bounds exclude the first pixel of a neighbouring display.
        if !(0.0..1.0).contains(&x) || !(0.0..1.0).contains(&y) {
            return None;
        }
        let quantize = |v: f64| (v * 10_000.).floor() / 10_000.;
        Some(Self {
            x: quantize(x),
            y: quantize(y),
        })
    }
}

#[derive(Default)]
pub(super) struct Reading {
    pub position: Option<Position>,
    pub clicked: bool,
}

#[derive(Default)]
struct Button(Option<bool>);

impl Button {
    fn press(&mut self, down: bool) -> bool {
        // A button already held as recording starts or resumes is not a new click.
        self.0.replace(down) == Some(false) && down
    }
}

pub(super) struct Tracker {
    button: Button,
    #[cfg(target_os = "linux")]
    x11: (xcb::Connection, xcb::x::Window),
}

impl Tracker {
    pub(super) fn open(enabled: bool) -> Result<Option<Self>> {
        if !enabled {
            return Ok(None);
        }
        #[cfg(target_os = "linux")]
        let x11 = {
            use anyhow::Context;
            let (connection, screen) = xcb::Connection::connect(None)
                .context("Cannot connect to the X11 pointer source.")?;
            let root = connection
                .get_setup()
                .roots()
                .nth(screen as usize)
                .context("The selected X11 screen is unavailable.")?
                .root();
            (connection, root)
        };
        Ok(Some(Self {
            button: Button::default(),
            #[cfg(target_os = "linux")]
            x11,
        }))
    }

    pub(super) fn sample(&mut self, frame: Option<Bounds>, path: bool, clicks: bool) -> Reading {
        let Some(frame) = frame.filter(|_| path || clicks) else {
            self.button = Button::default();
            return Reading::default();
        };
        #[cfg(target_os = "linux")]
        let reply = {
            let (connection, root) = &self.x11;
            let query = connection.send_request(&xcb::x::QueryPointer { window: *root });
            let Some(reply) = connection
                .wait_for_reply(query)
                .ok()
                .filter(|r| r.same_screen())
            else {
                self.button = Button::default();
                return Reading::default();
            };
            reply
        };
        #[cfg(target_os = "linux")]
        let down = clicks && reply.mask().contains(xcb::x::KeyButMask::BUTTON1);
        #[cfg(target_os = "macos")]
        let down = clicks && {
            use objc2_core_graphics::{CGEventSource, CGEventSourceStateID, CGMouseButton};
            CGEventSource::button_state(
                CGEventSourceStateID::CombinedSessionState,
                CGMouseButton::Left,
            )
        };
        #[cfg(windows)]
        let down = clicks && windows::pressed();
        #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
        let down = false;

        let clicked = clicks && self.button.press(down);
        if !path && !clicked {
            return Reading::default();
        }
        #[cfg(target_os = "macos")]
        let raw = {
            use objc2_core_graphics::CGEvent;
            CGEvent::new(None).map(|event| {
                let p = CGEvent::location(Some(&event));
                (p.x, p.y)
            })
        };
        #[cfg(windows)]
        let raw = windows::position();
        #[cfg(target_os = "linux")]
        let raw = Some((f64::from(reply.root_x()), f64::from(reply.root_y())));
        #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
        let raw = None;
        Reading {
            position: raw.and_then(|p| Position::within(frame, p)),
            clicked,
        }
    }
}

#[cfg(windows)]
mod windows {
    #[repr(C)]
    #[derive(Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetCursorPos(point: *mut Point) -> i32;
        fn GetAsyncKeyState(button: i32) -> i16;
    }

    pub(super) fn position() -> Option<(f64, f64)> {
        let mut p = Point::default();
        // SAFETY: POINT is two signed 32-bit coordinates, writable for the call.
        let ok = unsafe { GetCursorPos(&mut p) };
        (ok != 0).then_some((f64::from(p.x), f64::from(p.y)))
    }

    pub(super) fn pressed() -> bool {
        const VK_LBUTTON: i32 = 0x01;
        // SAFETY: query only the physical left mouse button's down bit.
        // No keyboard polling, input hooks or key events.
        unsafe { GetAsyncKeyState(VK_LBUTTON) < 0 }
    }
}

#[derive(Clone, Copy, Serialize)]
pub(crate) struct CursorPoint {
    time: f64,
    #[serde(flatten)]
    position: Option<Position>,
}

// At four decimal places per coordinate and milliseconds per timestamp this
// keeps even a long recording's path comfortably below a 2 MiB project limit.
const CAPACITY: usize = 16_000;

#[derive(Default)]
pub(super) struct Path {
    frames: Vec<CursorPoint>,
    minimum_gap: f64,
}

impl Path {
    pub(super) fn sample(&mut self, seconds: f64, position: Option<Position>) {
        let time = (seconds * 1000.).floor() / 1000.;
        let previous = self.frames.last().copied();
        if previous.is_none_or(|p| p.position.is_none()) && position.is_none() {
            return;
        }
        if let Some(last) = previous {
            if time <= last.time {
                return;
            }
            if last.position == position
                && self.frames.len() >= 2
                && self.frames[self.frames.len() - 2].position == position
            {
                // Preserve both ends of a hold so interpolation starts only
                // when the pointer actually moves again.
                self.frames.last_mut().unwrap().time = time;
                return;
            }
            if last.position.is_some() && position.is_some() && time - last.time < self.minimum_gap
            {
                return;
            }
        }
        if self.frames.len() == CAPACITY {
            // Keep one sample per pair. A hidden marker always wins so that
            // decimation never synthesizes movement through an invisible gap.
            for i in 0..CAPACITY / 2 {
                let a = self.frames[2 * i];
                let b = self.frames[2 * i + 1];
                self.frames[i] = if b.position.is_none() { b } else { a };
            }
            self.frames.truncate(CAPACITY / 2);
            self.minimum_gap = (self.minimum_gap * 2.).max(0.032);
        }
        self.frames.push(CursorPoint { time, position });
    }

    pub(super) fn close(&mut self, duration: f64) {
        let end = (duration * 1000.).floor() / 1000.;
        while self.frames.last().is_some_and(|p| p.time >= end) {
            self.frames.pop();
        }
        self.sample(duration, None);
    }

    pub(super) fn take(&mut self) -> Vec<CursorPoint> {
        std::mem::take(&mut self.frames)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_selected_pixels_become_normalized_positions() {
        let frame = Bounds {
            x: -300,
            y: 120,
            width: 200,
            height: 100,
        };
        assert_eq!(
            Position::within(frame, (-200., 170.)),
            Some(Position { x: 0.5, y: 0.5 })
        );
        for p in [
            (-301., 120.),
            (-100., 120.),
            (-101., 220.),
            (-250., 119.),
            (f64::NAN, 0.),
        ] {
            assert!(Position::within(frame, p).is_none());
        }
        assert!(Position::within(Bounds::default(), (0., 0.)).is_none());
    }

    #[test]
    fn pressed_before_start_or_held_across_a_boundary_is_not_a_click() {
        let mut button = Button::default();
        assert!(!button.press(true));
        assert!(!button.press(false));
        assert!(button.press(true));
        assert!(!button.press(true));
        assert!(!button.press(false));
        assert!(Tracker::open(false).unwrap().is_none());
    }

    #[test]
    fn stillness_and_outside_gaps_do_not_store_extra_positions() {
        let p = Some(Position { x: 0.1, y: 0.25 });
        let mut track = Path::default();
        track.sample(0., None);
        for i in 1..=4 {
            track.sample(i as f64, p);
        }
        track.sample(5., None);
        track.sample(6., None);
        track.sample(7., p);
        track.sample(8., p);
        track.close(7.5);
        assert_eq!(
            serde_json::to_value(track.take()).unwrap(),
            json!([
                {"time":1.0,"x":0.1,"y":0.25}, {"time":4.0,"x":0.1,"y":0.25},
                {"time":5.0}, {"time":7.0,"x":0.1,"y":0.25}, {"time":7.5}
            ])
        );
    }

    #[test]
    fn long_tracks_stay_bounded_ordered_and_discontinuous() {
        let mut track = Path::default();
        for n in 0..65_000 {
            let p = (n != 7_000).then_some(Position {
                x: (n % 10_000) as f64 / 10_000.,
                y: 0.3333,
            });
            track.sample(n as f64 / 60., p);
        }
        let frames = track.take();
        assert!(frames.len() <= CAPACITY);
        assert!(frames.windows(2).all(|pair| pair[0].time < pair[1].time));
        assert!(frames.iter().any(|frame| frame.position.is_none()));
        assert!(serde_json::to_vec(&frames).unwrap().len() < 750_000);
    }
}
