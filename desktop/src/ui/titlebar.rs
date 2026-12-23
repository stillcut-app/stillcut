//! Keep AppKit's standard controls in the reserved left side of the
//! 60-point studio header. A global inset also moves the compact recorder.
use super::{Mode, Shell, main};
use objc2::{MainThreadMarker, rc::Retained};
use objc2_app_kit::{NSButton, NSView, NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::NSPoint;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Manager, WindowEvent};

const SAFE_WIDTH: f64 = 86.;
const STUDIO: Center = Center {
    x: SAFE_WIDTH / 2.,
    y: 30.,
};

/// Logical points measured from the top left of the window, like the webview.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Center {
    x: f64,
    y: f64,
}

impl Center {
    fn in_window(self, height: f64) -> NSPoint {
        NSPoint::new(self.x, height - self.y)
    }
}

fn inside(view: &NSView, ancestor: &NSView) -> bool {
    std::ptr::eq(view, ancestor) || view.isDescendantOf(ancestor)
}

struct Lights {
    buttons: [Retained<NSButton>; 3],
    container: Retained<NSView>,
    parent: Retained<NSView>,
    root: Retained<NSView>,
    content: Retained<NSView>,
}

impl Lights {
    fn read(window: &NSWindow) -> Option<Self> {
        let buttons = [
            window.standardWindowButton(NSWindowButton::CloseButton)?,
            window.standardWindowButton(NSWindowButton::MiniaturizeButton)?,
            window.standardWindowButton(NSWindowButton::ZoomButton)?,
        ];
        let content = window.contentView()?;
        // SAFETY: AppKit owns the live hierarchy in this synchronous main-thread
        // callback. Retain every superview before use. Tao and Wry use the same
        // container, but check the relationship before we change anything.
        let (container, parent, root) = unsafe {
            let container = buttons[0].superview()?.superview()?;
            let parent = container.superview()?;
            let mut root = content.clone();
            while let Some(next) = root.superview() {
                root = next;
            }
            (container, parent, root)
        };
        if !(12.0..=100.0).contains(&container.frame().size.height)
            || inside(&content, &container)
            || !inside(&container, &root)
            || !buttons.iter().all(|button| inside(button, &container))
        {
            return None;
        }
        Some(Self {
            buttons,
            container,
            parent,
            root,
            content,
        })
    }

    fn centers(&self, height: f64) -> [Center; 3] {
        self.buttons.each_ref().map(|button| {
            let rect = button.convertRect_toView(button.bounds(), None);
            Center {
                x: rect.origin.x + rect.size.width * 0.5,
                y: height - rect.origin.y - rect.size.height * 0.5,
            }
        })
    }

    fn center(&self, height: f64) -> Center {
        let [first, _, last] = self.centers(height);
        Center {
            x: (first.x + last.x) * 0.5,
            y: (first.y + last.y) * 0.5,
        }
    }

    fn place(&self, height: f64, target: Center) {
        // Apply the measured delta in the parent's own coordinate system,
        // including flipped views. Keep AppKit spacing and hit areas intact.
        let point = |p: Center| self.parent.convertPoint_fromView(p.in_window(height), None);
        let current = point(self.center(height));
        let target = point(target);
        let (dx, dy) = (target.x - current.x, target.y - current.y);
        if dx.abs() > 0.1 || dy.abs() > 0.1 {
            let mut origin = self.container.frame().origin;
            origin.x += dx;
            origin.y += dy;
            self.container.setFrameOrigin(origin);
        }
    }

    fn hit(&self, point: Center, height: f64) -> Option<Retained<NSView>> {
        self.root.hitTest(point.in_window(height))
    }

    fn blocks_header(&self, width: f64, height: f64) -> bool {
        [SAFE_WIDTH + 8., width * 0.5, width - 32.]
            .iter()
            .any(|&x| {
                [STUDIO.y - 10., STUDIO.y, STUDIO.y + 10.].iter().any(|&y| {
                    self.hit(Center { x, y }, height).is_some_and(|hit| {
                        inside(&hit, &self.container) && !inside(&hit, &self.content)
                    })
                })
            })
    }
}

#[derive(Default)]
pub(super) struct Controls {
    original: Mutex<Option<Center>>,
    narrowed: AtomicBool,
    pending: AtomicBool,
    settling: AtomicBool,
}

impl Controls {
    fn target(&self, mode: Mode, current: Center) -> Option<Center> {
        if !(12.0..=96.0).contains(&current.x) || !(4.0..=60.0).contains(&current.y) {
            return None;
        }
        let mut original = self.original.lock().ok()?;
        match mode {
            Mode::Editor => {
                original.get_or_insert(current);
                Some(STUDIO)
            }
            Mode::Launcher | Mode::Workspace => original.take(),
            _ => None,
        }
    }

    fn align(&self, window: &NSWindow, mode: Mode) {
        let style = window.styleMask();
        if !style.contains(NSWindowStyleMask::Titled | NSWindowStyleMask::FullSizeContentView)
            || style.contains(NSWindowStyleMask::FullScreen)
        {
            return;
        }
        let Some(lights) = Lights::read(window) else {
            return;
        };
        lights.root.layoutSubtreeIfNeeded();
        let size = window.frame().size;
        let Some(target) = self.target(mode, lights.center(size.height)) else {
            return;
        };
        if mode != Mode::Editor && self.narrowed.swap(false, Ordering::AcqRel) {
            let mut frame = lights.container.frame();
            frame.size.width = lights.parent.bounds().size.width;
            lights.container.setFrame(frame);
            lights.root.layoutSubtreeIfNeeded();
        }
        lights.place(size.height, target);
        // Some AppKit versions intercept clicks in transparent titlebar space.
        // Leave that space with WebKit if the actual hit test found an overlap.
        if mode == Mode::Editor && lights.blocks_header(size.width, size.height) {
            let mut frame = lights.container.frame();
            let width = SAFE_WIDTH - frame.origin.x;
            if (60.0..=96.0).contains(&width) && width < frame.size.width {
                frame.size.width = width;
                lights.container.setFrame(frame);
                self.narrowed.store(true, Ordering::Release);
                lights.root.layoutSubtreeIfNeeded();
                lights.place(size.height, target);
            }
        }
    }

    fn queued(&self, settle: bool) -> &AtomicBool {
        if settle {
            &self.settling
        } else {
            &self.pending
        }
    }
}

pub(super) fn schedule(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let mode = *shell.mode.lock().unwrap();
    if mode != Mode::Editor && shell.controls.original.lock().unwrap().is_none() {
        return;
    }
    // AppKit sometimes does one final layout after the resize callback. One
    // coalesced follow-up covers that pass without a permanent polling loop.
    for settle in [false, true] {
        if shell.controls.queued(settle).swap(true, Ordering::AcqRel) {
            continue;
        }
        let host = app.clone();
        tauri::async_runtime::spawn(async move {
            if settle {
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            let app = host.clone();
            if host
                .run_on_main_thread(move || {
                    let shell = app.state::<Shell>();
                    let mode = *shell.mode.lock().unwrap();
                    if matches!(mode, Mode::Editor | Mode::Launcher | Mode::Workspace)
                    && MainThreadMarker::new().is_some()
                    && let Ok(webview) = main(&app)
                    && let Ok(raw) = webview.ns_window()
                    // SAFETY: the live main webview owns this NSWindow for the
                    // duration of the synchronous main-thread callback.
                    && let Some(window) = unsafe { raw.cast::<NSWindow>().as_ref() }
                    {
                        shell.controls.align(window, mode);
                    }
                    shell
                        .controls
                        .queued(settle)
                        .store(false, Ordering::Release);
                })
                .is_err()
            {
                host.state::<Shell>()
                    .controls
                    .queued(settle)
                    .store(false, Ordering::Release);
            }
        });
    }
}

pub(crate) fn install(app: &AppHandle) -> anyhow::Result<()> {
    let host = app.clone();
    main(app)?.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. }
                | WindowEvent::Focused(true)
                | WindowEvent::ThemeChanged(_)
        ) {
            schedule(&host);
        }
    });
    Ok(())
}

/// This is deliberately separate from align. The hidden test observes
/// AppKit's final geometry and hit destinations without repairing them.
#[cfg(debug_assertions)]
pub(crate) fn inspect(app: &AppHandle, probes: &[[f64; 2]]) -> anyhow::Result<serde_json::Value> {
    use anyhow::{Context, ensure};
    use serde_json::json;
    ensure!(MainThreadMarker::new().is_some() && app.try_state::<crate::smoke::Hidden>().is_some());
    let webview = main(app)?;
    let raw = webview.ns_window()?;
    // SAFETY: this is the same main-thread ownership check as in schedule.
    let window = unsafe { raw.cast::<NSWindow>().as_ref() }.context("Missing NSWindow")?;
    ensure!(
        !window.isVisible() && !window.isKeyWindow(),
        "Expected an isolated background window"
    );
    let lights = Lights::read(window)
        .context("Missing standard traffic lights or unexpected titlebar hierarchy")?;
    let height = window.frame().size.height;
    let shell = app.state::<Shell>();
    let mode = match *shell.mode.lock().unwrap() {
        Mode::Editor => "editor",
        Mode::Launcher => "launcher",
        Mode::Workspace => "workspace",
        _ => "transient",
    };
    let class_name = |view: &NSView| {
        objc2::runtime::AnyObject::class(view)
            .name()
            .to_string_lossy()
            .into_owned()
    };
    let buttons: Vec<_> = lights
        .buttons
        .iter()
        .zip(lights.centers(height))
        .map(|(button, center)| {
            let hit = lights.hit(center, height);
            let frame = button.bounds();
            json!({
                "x": center.x, "y": center.y, "w": frame.size.width, "h": frame.size.height,
                "enabled": button.isEnabled(), "hidden": button.isHiddenOrHasHiddenAncestor(),
                "attached": button.window().is_some_and(|owner| std::ptr::eq(&*owner, window)),
                "hit": hit.as_ref().is_some_and(|view| inside(view, button)),
                "target": hit.as_deref().map(class_name),
                "action": button.action().map(|sel| sel.name().to_string_lossy().into_owned()),
            })
        })
        .collect();
    let blocked: Vec<_> = probes
        .iter()
        .enumerate()
        .filter_map(|(i, &[x, y])| {
            let hit = lights.hit(Center { x, y }, height);
            if hit
                .as_ref()
                .is_some_and(|view| inside(view, &lights.content))
            {
                return None;
            }
            Some(json!([i, x, y, hit.as_deref().map(class_name)]))
        })
        .collect();
    Ok(json!({
        "mode":mode,
        "pending": shell.controls.pending.load(Ordering::Acquire) || shell.controls.settling.load(Ordering::Acquire),
        "enabled": !window.ignoresMouseEvents() && window.styleMask().contains(
            NSWindowStyleMask::Titled | NSWindowStyleMask::FullSizeContentView | NSWindowStyleMask::Closable
                | NSWindowStyleMask::Miniaturizable | NSWindowStyleMask::Resizable),
        "buttons": buttons, "blocked": blocked,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn studio_centres_without_drift_and_restores_the_original_controls() {
        let controls = Controls::default();
        let natural = Center { x: 41., y: 14. };
        assert_eq!(controls.target(Mode::Launcher, natural), None);
        assert_eq!(controls.target(Mode::Editor, natural), Some(STUDIO));
        assert_eq!(controls.target(Mode::Editor, STUDIO), Some(STUDIO));
        assert_eq!(
            controls.target(Mode::Editor, Center { x: 38., y: 17. }),
            Some(STUDIO)
        );
        assert_eq!(controls.target(Mode::Selection, STUDIO), None);
        assert_eq!(controls.target(Mode::Workspace, STUDIO), Some(natural));
        assert_eq!(controls.target(Mode::Launcher, natural), None);
        assert_eq!(
            controls.target(
                Mode::Editor,
                Center {
                    x: f64::NAN,
                    y: 15.
                }
            ),
            None
        );
        assert_eq!(
            controls.target(Mode::Editor, Center { x: 30., y: 150. }),
            None
        );
    }
}
