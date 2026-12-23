//! Recognize a single rendered still. This command accepts no paths, URLs,
//! clipboard contents or capture handles. Only the editor supplies the pixels.
use crate::Cmd;
use image::{ColorType, ImageDecoder, Limits, codecs::png::PngDecoder};
use serde::Serialize;
use std::{io::Cursor, time::Duration};
use tauri::ipc::{InvokeBody, Request};
use tokio::sync::{Semaphore, SemaphorePermit};

const MAX_PNG: usize = 68 << 20;
const MAX_TEXT: usize = 64 << 10;
const MAX_WORDS: usize = 2048;
#[cfg(any(not(target_os = "macos"), test))]
const MAX_TSV: usize = 1 << 20;
const MAX_PIXELS: u64 = 4096 * 4096;
const INVALID: &str = "Read text needs a still PNG rendered from the editor.";
const LARGE: &str = "Crop the screenshot to a smaller area and try again.";
const TIMEOUT: &str = "Reading this image took too long. Crop it to the text and retry.";
const OCR_LIMIT: Duration = Duration::from_secs(30);
static SLOT: Semaphore = Semaphore::const_new(1);

#[derive(Debug, Serialize)]
struct Word {
    line: usize,
    text: String,
    // Both native engines return fractions of the rendered PNG with a top-left origin.
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Debug, Serialize)]
pub(crate) struct Reading {
    text: String,
    engine: &'static str,
    truncated: bool,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    words: Vec<Word>,
    #[serde(skip)]
    word_bytes: usize,
}

impl Reading {
    fn new(engine: &'static str) -> Self {
        Self {
            text: String::new(),
            engine,
            truncated: false,
            words: Vec::new(),
            word_bytes: 0,
        }
    }

    fn append(&mut self, line: &str) {
        for ch in line.chars() {
            if ch.is_control() && !matches!(ch, '\n' | '\t') {
                continue;
            }
            if self.text.len() + ch.len_utf8() > MAX_TEXT {
                self.truncated = true;
                break;
            }
            self.text.push(ch);
        }
    }

    fn word(&mut self, line: usize, text: &str, x: f64, y: f64, width: f64, height: f64) {
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        if text.chars().any(char::is_control)
            || self.words.len() >= MAX_WORDS
            || self.word_bytes + text.len() > MAX_TEXT
            || ![x, y, width, height].iter().all(|v| v.is_finite())
        {
            self.truncated = true;
            return;
        }
        let right = (x + width).min(1.0);
        let bottom = (y + height).min(1.0);
        let x = x.max(0.0);
        let y = y.max(0.0);
        if right <= x || bottom <= y {
            self.truncated = true;
            return;
        }
        self.word_bytes += text.len();
        self.words.push(Word {
            line,
            text: text.to_owned(),
            x,
            y,
            width: right - x,
            height: bottom - y,
        });
    }
}

fn validate(png: &[u8]) -> Cmd<(u32, u32)> {
    // Reject oversized dimensions before any engine can allocate an image.
    // These limits mirror the editor's static export surface.
    if png.len() > MAX_PNG {
        return Err(LARGE.into());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(80 << 20);
    let decoder = PngDecoder::with_limits(Cursor::new(png), limits).map_err(|_| INVALID)?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(LARGE.into());
    }
    if !matches!(decoder.color_type(), ColorType::Rgb8 | ColorType::Rgba8)
        || decoder.is_apng().unwrap_or(true)
    {
        return Err(INVALID.into());
    }
    Ok((width, height))
}

#[tauri::command]
pub(crate) async fn read_text(request: Request<'_>) -> Cmd<Reading> {
    let InvokeBody::Raw(png) = request.body() else {
        return Err(INVALID.into());
    };
    let permit = SLOT
        .try_acquire()
        .map_err(|_| "A screenshot is already being read. Try again in a moment.")?;
    let boxes = request
        .headers()
        .get("x-private-text")
        .is_some_and(|value| value == "1");
    read_once(png, boxes, permit).await
}

// The tests use this exact route and wait for one another. The UI acquires
// without waiting so an accidental double click cannot queue another image.
async fn read_once(png: &[u8], boxes: bool, permit: SemaphorePermit<'static>) -> Cmd<Reading> {
    let dimensions = validate(png)?;
    #[cfg(target_os = "macos")]
    let task = {
        let png = png.to_vec();
        let start = std::time::Instant::now();
        async move {
            tokio::task::spawn_blocking(move || {
                // Keep the slot even if the caller times out during synchronous Vision work.
                let _guard = permit;
                vision::recognize(png, boxes, dimensions, start)
            })
            .await
            .map_err(|_| "Apple Vision could not read this screenshot.")?
        }
    };
    #[cfg(not(target_os = "macos"))]
    let task = async move {
        let _guard = permit;
        tesseract::recognize(png, boxes.then_some(dimensions)).await
    };
    tokio::time::timeout(OCR_LIMIT, task)
        .await
        .map_err(|_| TIMEOUT)?
}

// NSString's character ranges count UTF-16 units. Count separators too so
// multiple spaces, non-Latin text and emoji don't shift subsequent boxes.
#[cfg(any(target_os = "macos", test))]
fn utf16_words(text: &str) -> impl Iterator<Item = (&str, usize, usize)> {
    let mut offset = 0;
    text.split_inclusive(char::is_whitespace)
        .filter_map(move |part| {
            let word = part.trim_end();
            let start = offset;
            let len = word.encode_utf16().count();
            offset += len + part[word.len()..].encode_utf16().count();
            (!word.is_empty()).then_some((word, start, len))
        })
}

#[cfg(target_os = "macos")]
mod vision {
    use super::*;
    use objc2::{
        class, msg_send,
        rc::{Allocated, Retained, autoreleasepool},
        runtime::{AnyClass, AnyObject},
    };
    use objc2_foundation::{NSData, NSError, NSRange, NSRect, NSString};
    use std::{ptr, time::Instant};

    // Refer to the exported class symbols directly so the linker retains
    // Vision even when the release build strips unused frameworks.
    #[link(name = "Vision", kind = "framework")]
    unsafe extern "C" {
        #[link_name = "OBJC_CLASS_$_VNRecognizeTextRequest"]
        static REQUEST: AnyClass;
        #[link_name = "OBJC_CLASS_$_VNImageRequestHandler"]
        static HANDLER: AnyClass;
    }

    const FAILED: &str = "Apple Vision could not read this screenshot. Try a smaller crop.";

    pub(super) fn recognize(
        png: Vec<u8>,
        boxes: bool,
        dimensions: (u32, u32),
        start: Instant,
    ) -> Cmd<Reading> {
        let data = NSData::from_vec(png);
        // Loading all script models on first use can exceed the whole request
        // deadline on a busy machine. Start with Vision's small recognizer.
        // Use the accurate multilingual model if the first pass finds no
        // useful text. Both passes stay on this worker and share the same PNG.
        let fast = attempt(&data, boxes, dimensions, true);
        if let Ok((reading, useful)) = &fast
            && (*useful
                || (reading.text.is_empty()
                    && reading.words.is_empty()
                    && uniform(&data, dimensions)))
        {
            return fast.map(|(reading, _)| reading);
        }
        if start.elapsed() < OCR_LIMIT - Duration::from_secs(2)
            && let Ok((reading, _)) = attempt(&data, boxes, dimensions, false)
            && (!reading.text.is_empty() || !reading.words.is_empty() || fast.is_err())
        {
            return Ok(reading);
        }
        fast.map(|(reading, _)| reading)
    }

    fn uniform(data: &NSData, (width, height): (u32, u32)) -> bool {
        // Empty results are ambiguous for scripts outside the fast model.
        // Verify a small single-colour image before skipping the second pass.
        // SAFETY: this worker owns the immutable NSData for the entire check.
        if u64::from(width) * u64::from(height) > 1_048_576 {
            return false;
        }
        let png = unsafe { data.as_bytes_unchecked() };
        let Ok(decoder) = PngDecoder::new(Cursor::new(png)) else {
            return false;
        };
        let step = usize::from(decoder.color_type().bytes_per_pixel());
        let mut pixels = vec![0; decoder.total_bytes() as usize];
        pixels.len() >= step
            && decoder.read_image(&mut pixels).is_ok()
            && pixels[step..] == pixels[..pixels.len() - step]
    }

    fn attempt(
        data: &NSData,
        boxes: bool,
        (width, height): (u32, u32),
        fast: bool,
    ) -> Cmd<(Reading, bool)> {
        // SAFETY: These selectors and signatures match the macOS 15+ Vision
        // headers. The handler is synchronous and all objects stay on this
        // worker. The same NSData owns the complete PNG across both attempts.
        // Drain the first model's objects before any fallback.
        autoreleasepool(|_| unsafe {
            let request: Retained<AnyObject> = msg_send![&REQUEST, new];
            // VNRequestTextRecognitionLevel is NSInteger (accurate 0, fast 1).
            let level: isize = if fast { 1 } else { 0 };
            let _: () = msg_send![&*request, setRecognitionLevel: level];
            let _: () = msg_send![&*request, setAutomaticallyDetectsLanguage: !fast];
            // Avoid correcting literal addresses and digit groups as prose.
            let _: () = msg_send![&*request, setUsesLanguageCorrection: !boxes && !fast];
            if fast || u64::from(width) * u64::from(height) > 4_194_304 {
                // Bound the finest search scale on large Retina captures.
                // A fixed relative cutoff could discard whole lines on tall pages.
                let min_height = (5.0_f32 / height as f32).min(1.0);
                let _: () = msg_send![&*request, setMinimumTextHeight: min_height];
            }
            let options: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionary];
            let allocated: Allocated<AnyObject> = msg_send![&HANDLER, alloc];
            let handler: Option<Retained<AnyObject>> =
                msg_send![allocated, initWithData: data, options: &*options];
            let handler = handler.ok_or(FAILED)?;
            let requests: Retained<AnyObject> =
                msg_send![class!(NSArray), arrayWithObject: &*request];
            let ok: bool = msg_send![
                &*handler, performRequests: &*requests, error: ptr::null_mut::<*mut NSError>()
            ];
            if !ok {
                return Err(FAILED.into());
            }
            let mut out = Reading::new("vision");
            let mut useful = false;
            let results: Option<Retained<AnyObject>> = msg_send![&*request, results];
            if let Some(results) = results {
                let count: usize = msg_send![&*results, count];
                for i in 0..count {
                    // Release temporary candidates and per-word observations as
                    // each line finishes, including on dense full-page images.
                    autoreleasepool(|_| {
                        let line: Retained<AnyObject> = msg_send![&*results, objectAtIndex: i];
                        let matches: Retained<AnyObject> = msg_send![&*line, topCandidates: 1usize];
                        let candidate: Option<Retained<AnyObject>> =
                            msg_send![&*matches, firstObject];
                        if let Some(candidate) = candidate {
                            let string: Retained<NSString> = msg_send![&*candidate, string];
                            let text = string.to_string();
                            if fast && !useful {
                                let confidence: f32 = msg_send![&*candidate, confidence];
                                let letters = text
                                    .chars()
                                    .filter(|ch| ch.is_alphanumeric())
                                    .take(3)
                                    .count();
                                useful = letters >= 3 || (letters > 0 && confidence >= 0.5);
                            }
                            if boxes {
                                for (word, start, len) in utf16_words(&text) {
                                    let range = NSRange::new(start, len);
                                    let rect: Option<Retained<AnyObject>> = msg_send![
                                        &*candidate, boundingBoxForRange: range,
                                        error: ptr::null_mut::<*mut NSError>()
                                    ];
                                    // Prefer a broad line box over a guessed word location.
                                    let observation = rect.as_deref().unwrap_or(&line);
                                    let bounds: NSRect = msg_send![observation, boundingBox];
                                    out.word(
                                        i,
                                        word,
                                        bounds.origin.x,
                                        1.0 - bounds.origin.y - bounds.size.height,
                                        bounds.size.width,
                                        bounds.size.height,
                                    );
                                    if out.truncated {
                                        break;
                                    }
                                }
                            } else {
                                if !out.text.is_empty() {
                                    out.append("\n");
                                }
                                out.append(&text);
                            }
                        }
                    });
                    if out.truncated {
                        break;
                    }
                }
            }
            Ok((out, useful))
        })
    }
}

#[cfg(any(not(target_os = "macos"), test))]
fn parse_words(bytes: &[u8], (width, height): (u32, u32)) -> Cmd<Reading> {
    let raw = String::from_utf8_lossy(bytes);
    let mut rows = raw.lines();
    if !rows
        .next()
        .is_some_and(|line| line.starts_with("level\tpage_num\tblock_num\t"))
    {
        return Err("This Tesseract installation could not return word positions. Check the TSV configuration.".into());
    }
    let mut out = Reading::new("tesseract");
    let mut previous = None;
    let mut line = 0;
    for row in rows {
        let columns: Vec<_> = row.splitn(12, '\t').collect();
        if columns[0] != "5" {
            continue;
        }
        if columns.len() != 12 {
            out.truncated = true;
            break;
        }
        let key = [columns[1], columns[2], columns[3], columns[4]];
        if previous != Some(key) {
            previous = Some(key);
            line += 1;
        }
        let parse = |index: usize| {
            columns[index]
                .parse::<u32>()
                .map(f64::from)
                .unwrap_or(f64::NAN)
        };
        out.word(
            line,
            columns[11],
            parse(6) / f64::from(width),
            parse(7) / f64::from(height),
            parse(8) / f64::from(width),
            parse(9) / f64::from(height),
        );
        if out.truncated {
            break;
        }
    }
    out.truncated |= bytes.len() == MAX_TSV;
    Ok(out)
}

#[cfg(not(target_os = "macos"))]
mod tesseract {
    use super::*;
    use std::{env, io, path::PathBuf, process::Stdio};
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        process::Command,
    };

    fn executable() -> Option<PathBuf> {
        #[cfg(windows)]
        if let Some(folder) = env::var_os("ProgramFiles") {
            let path = PathBuf::from(folder)
                .join("Tesseract-OCR")
                .join("tesseract.exe");
            if path.is_absolute() && path.is_file() {
                return Some(path);
            }
        }
        // Skip empty and relative PATH entries. Never resolve a program
        // relative to the screenshot, project, downloads or working directory.
        env::split_paths(&env::var_os("PATH")?)
            .filter(|dir| dir.is_absolute())
            .map(|dir| {
                dir.join(if cfg!(windows) {
                    "tesseract.exe"
                } else {
                    "tesseract"
                })
            })
            .find(|path| path.is_file())
    }

    pub(super) async fn recognize(png: &[u8], boxes: Option<(u32, u32)>) -> Cmd<Reading> {
        let path = executable().ok_or("Install Tesseract with English language data and make it available on PATH, then restart Stillcut.")?;
        let mut command = Command::new(path);
        command
            .args(["stdin", "stdout", "-l", "eng"])
            .env("OMP_THREAD_LIMIT", "2")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        let limit = if boxes.is_some() {
            command.arg("tsv");
            MAX_TSV
        } else {
            MAX_TEXT + 4
        };
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        let mut child = command
            .spawn()
            .map_err(|_| "Could not start Tesseract. Check the local installation.")?;
        let mut input = child.stdin.take().ok_or("Tesseract input unavailable.")?;
        let mut output = child.stdout.take().ok_or("Tesseract output unavailable.")?;
        let write = async move {
            input.write_all(png).await?;
            input.shutdown().await
        };
        let read = async move {
            let mut chunk = [0; 8192];
            let mut bytes = Vec::new();
            loop {
                let n = output.read(&mut chunk).await?;
                if n == 0 {
                    return Ok::<_, io::Error>(bytes);
                }
                // Continue draining the pipe without allocating unbounded output.
                bytes.extend_from_slice(&chunk[..n.min(limit - bytes.len())]);
            }
        };
        let (_, bytes, status) = tokio::try_join!(write, read, child.wait()).map_err(
            |_| "Tesseract could not read this image. Check the installation and English data.",
        )?;
        if !status.success() {
            return Err(
                "Tesseract could not read this image. Check the English language data.".into(),
            );
        }
        if let Some(size) = boxes {
            return parse_words(&bytes, size);
        }
        let mut out = Reading::new("tesseract");
        out.append(String::from_utf8_lossy(&bytes).trim());
        out.truncated |= bytes.len() == MAX_TEXT + 4;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode(pixels: image::RgbImage) -> Vec<u8> {
        let mut png = Cursor::new(Vec::new());
        pixels.write_to(&mut png, image::ImageFormat::Png).unwrap();
        png.into_inner()
    }

    fn blank(width: u32, height: u32) -> Vec<u8> {
        encode(image::RgbImage::from_pixel(
            width,
            height,
            image::Rgb([255; 3]),
        ))
    }

    // Draw HELLO using fixed geometry, with no fonts, files or real screen.
    fn sample() -> Vec<u8> {
        let mut pixels = image::RgbImage::from_pixel(408, 176, image::Rgb([255; 3]));
        let glyphs = [
            [17, 17, 17, 31, 17, 17, 17],
            [31, 16, 16, 30, 16, 16, 31],
            [16, 16, 16, 16, 16, 16, 31],
            [16, 16, 16, 16, 16, 16, 31],
            [14, 17, 17, 17, 17, 17, 14],
        ];
        for (index, glyph) in glyphs.iter().enumerate() {
            for y in 0..84 {
                for x in 0..50 {
                    if glyph[y as usize / 12] & (16 >> (x / 10)) != 0 {
                        pixels.put_pixel(45 + index as u32 * 67 + x, 46 + y, image::Rgb([12; 3]));
                    }
                }
            }
        }
        encode(pixels)
    }

    #[test]
    fn accepts_only_bounded_stills() {
        assert!(validate(&blank(256, 96)).is_ok());
        assert!(validate(&blank(16385, 1)).is_err());
        assert!(validate(b"C:\\example\\file.png").is_err());
        assert!(validate(b"https://example.org/capture.png").is_err());
        assert!(validate(b"\x89PNG\r\n\x1a\n").is_err());
    }

    #[test]
    fn multilingual_word_boxes_use_utf16_positions() {
        let words = utf16_words("😀  José\t東京\nنص\u{2003}e\u{301}").collect::<Vec<_>>();
        assert_eq!(
            words,
            vec![
                ("😀", 0, 2),
                ("José", 4, 4),
                ("東京", 9, 2),
                ("نص", 12, 2),
                ("e\u{301}", 15, 2)
            ]
        );
    }

    #[test]
    fn preserves_lines_and_limits_utf8_without_splitting_characters() {
        let mut out = Reading::new("fixture");
        out.append("Hi\r\n\tcaf\u{e9}\0");
        assert_eq!(out.text, "Hi\n\tcafé");
        out.append(&"x".repeat(MAX_TEXT - out.text.len() - 2));
        out.append("一");
        assert!(out.truncated);
        assert_eq!(out.text.len(), MAX_TEXT - 2);
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn vision_handles_an_empty_synthetic_image() {
        let result = recognize(&blank(640, 240), false).await;
        assert_eq!(result.engine, "vision");
        assert!(result.text.is_empty());
        assert!(!result.truncated);
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn vision_reads_a_synthetic_label() {
        let image = sample();
        let result = recognize(&image, false).await;
        assert_eq!(result.text.trim().to_uppercase(), "HELLO");
        assert!(result.words.is_empty());
        let boxes = recognize(&image, true).await;
        assert!(boxes.text.is_empty());
        assert_eq!(boxes.words.len(), 1);
        let label = &boxes.words[0];
        assert_eq!(label.text.to_uppercase(), "HELLO");
        assert!(label.x < 0.5 && label.x + label.width > 0.5);
        assert!(label.y < 0.5 && label.y + label.height > 0.5);
    }

    #[cfg(not(target_os = "macos"))]
    #[tokio::test]
    #[ignore = "requires an installed, trusted Tesseract executable and English data"]
    async fn tesseract_reads_a_synthetic_label() {
        let image = sample();
        let result = recognize(&image, false).await;
        assert_eq!(result.text.trim().to_uppercase(), "HELLO");
        let boxes = recognize(&image, true).await;
        assert_eq!(boxes.words[0].text.to_uppercase(), "HELLO");
    }

    async fn recognize(image: &[u8], boxes: bool) -> Reading {
        let permit = SLOT.acquire().await.unwrap();
        read_once(image, boxes, permit).await.unwrap()
    }

    #[test]
    fn tsv_word_positions_are_normalized_and_grouped() {
        let fixture = b"level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n\
            1\t1\t0\t0\t0\t0\t0\t0\t200\t100\t-1\t\n\
            5\t1\t2\t1\t1\t1\t20\t10\t80\t10\t99\tContact\n\
            5\t1\t2\t1\t1\t2\t110\t10\t60\t10\t99\tme\n\
            5\t1\t3\t1\t1\t1\t50\t70\t120\t10\t99\ttest@example.org\n";
        let reading = parse_words(fixture, (200, 100)).unwrap();
        assert!(!reading.truncated);
        assert!(reading.text.is_empty());
        assert_eq!(reading.words.len(), 3);
        assert_eq!(reading.words[0].x, 0.1);
        assert_eq!(reading.words[0].y, 0.1);
        assert_eq!(reading.words[0].line, reading.words[1].line);
        assert_ne!(reading.words[0].line, reading.words[2].line);
        assert!(parse_words(b"plain text", (200, 100)).is_err());
    }
}
