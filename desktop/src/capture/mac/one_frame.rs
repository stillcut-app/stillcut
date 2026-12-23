//! Single-frame fallback for an already authorized ScreenCaptureKit filter.
use anyhow::{Context, Result, anyhow, ensure};
use image::RgbaImage;
use screencapturekit::{
    SCFrameStatus, prelude::*, screenshot_manager::CGImageExt,
    stream::delegate_trait::StreamCallbacks,
};
use std::{sync::mpsc, time::Duration};

const FRAME_WAIT: Duration = Duration::from_secs(2);
const MAX_PIXELS: u64 = 64_000_000;

fn check_size(width: u32, height: u32) -> Result<()> {
    ensure!(
        (1..=MAX_PIXELS).contains(&(u64::from(width) * u64::from(height))),
        "Choose a visible, smaller capture source."
    );
    Ok(())
}

fn screen_only(config: &SCStreamConfiguration) -> Result<SCStreamConfiguration> {
    check_size(config.width(), config.height())?;
    // Clone preserves the requested pixel size and crop, including Retina scaling.
    Ok(config
        .clone()
        .with_pixel_format(PixelFormat::BGRA)
        .with_queue_depth(3)
        .with_shows_cursor(false)
        .with_captures_audio(false)
        .with_captures_microphone(false)?)
}

fn has_new_frame(status: Option<SCFrameStatus>) -> bool {
    // Started can carry the only new image on a completely static display.
    matches!(
        status,
        Some(SCFrameStatus::Started | SCFrameStatus::Complete)
    )
}

fn first_frame(
    stream: &SCStream,
    frames: mpsc::Receiver<Result<CMSampleBuffer, SCError>>,
) -> Result<CMSampleBuffer> {
    if let Err(start) = stream.start_capture() {
        // The delegate may have delivered the specific SCStreamErrorCode while
        // start_capture was waiting for its (string-only) completion callback.
        return match frames.try_recv() {
            Ok(Err(error)) => Err(error.into()),
            _ => Err(start.into()),
        };
    }
    frames
        .recv_timeout(FRAME_WAIT)
        .context("macOS did not deliver a screenshot in time.")?
        .map_err(Into::into)
}

/// Run on a blocking worker, keeping the caller's picker subscription alive.
/// Never enumerate sources, reopen the picker or substitute a different filter.
pub(super) fn read(filter: &SCContentFilter, config: &SCStreamConfiguration) -> Result<RgbaImage> {
    let config = screen_only(config)?;
    let (send, frames) = mpsc::sync_channel(1);
    let errors = send.clone();
    let delegate = StreamCallbacks::new().on_error(move |error| {
        let _ = errors.try_send(Err(error));
    });
    let mut stream = SCStream::new_with_delegate(filter, &config, delegate)?;
    let handle = stream.add_output_handler(
        move |sample: CMSampleBuffer, kind: SCStreamOutputType| {
            if kind == SCStreamOutputType::Screen
                && sample.is_valid()
                && sample.data_is_ready()
                && has_new_frame(sample.frame_status())
                && sample.pixel_buffer().is_some()
            {
                // Retain a single sample. Never block the native dispatch queue.
                let _ = send.try_send(Ok(sample));
            }
        },
        SCStreamOutputType::Screen,
    )?;

    // Always request teardown, even if startup timed out or the delegate failed.
    // Release the stream's surface pool before allocating the output image.
    let frame = first_frame(&stream, frames);
    let stopped = stream.stop_capture();
    let removed = stream.remove_output_handler(handle, SCStreamOutputType::Screen);
    drop(stream);
    let frame = frame?;
    stopped?;
    removed?;

    // VideoToolbox handles row alignment. Use the same CoreGraphics RGBA
    // conversion as the fast screenshot path, including window transparency.
    let image = frame
        .cg_image()
        .map_err(|status| anyhow!("macOS could not convert the captured frame ({status})."))?;
    let width = u32::try_from(image.width())?;
    let height = u32::try_from(image.height())?;
    check_size(width, height)?;
    RgbaImage::from_raw(width, height, image.rgba_data()?)
        .context("The screenshot format was not readable.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_new_frames_count_even_on_an_idle_desktop() {
        use SCFrameStatus::*;
        assert!(has_new_frame(Some(Started)));
        assert!(has_new_frame(Some(Complete)));
        for status in [Idle, Blank, Suspended, Stopped, Unknown(90)] {
            assert!(!has_new_frame(Some(status)));
        }
        assert!(!has_new_frame(None));
    }

    #[test]
    fn limits_both_requested_and_delivered_pixel_counts() {
        assert!(check_size(0, 100).is_err());
        assert!(check_size(100, 0).is_err());
        assert!(check_size(8000, 8000).is_ok());
        assert!(check_size(8000, 8001).is_err());
        assert!(check_size(u32::MAX, u32::MAX).is_err());
    }

    #[test]
    fn screen_only_preserves_retina_geometry_without_mutating_the_input() -> Result<()> {
        let input = SCStreamConfiguration::new()
            .with_width(2816)
            .with_height(1762)
            .with_pixel_format(PixelFormat::YCbCr_420v)
            .with_queue_depth(6)
            .with_shows_cursor(true)
            .with_captures_audio(true)
            .with_captures_microphone(true)?;
        let output = screen_only(&input)?;
        assert_eq!((output.width(), output.height()), (2816, 1762));
        assert_eq!(output.pixel_format(), PixelFormat::BGRA);
        assert_eq!(output.queue_depth(), 3);
        assert!(!output.shows_cursor());
        assert!(!output.captures_audio());
        assert!(!output.captures_microphone());
        assert_eq!(input.queue_depth(), 6);
        assert!(input.captures_audio());
        assert!(input.captures_microphone());
        Ok(())
    }
}
