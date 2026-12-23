//! Windows output audio. This is a shared-mode render endpoint, never a
//! microphone. A segment owns one WASAPI client and an anonymous pipe to the
//! existing encoder. All COM objects stay on the capture thread.
use anyhow::{Result, ensure};
use std::{process::Command, sync::mpsc::SyncSender};

const TICKS: i128 = 10_000_000; // WASAPI presents QPC timestamps in 100 ns units.
const CHANGED: &str = "The audio output changed. Restore it or start a new recording.";
const FORMAT: &str =
    "Unsupported output format. Select a PCM playback device or turn off system audio.";
const STALLED: &str = "System audio fell behind. Try a lower recording resolution or frame rate.";

// The engine returns the shared-mode mix format. Preserve it until FFmpeg
// converts to the recorder's fixed 48 kHz stereo AAC output.
#[derive(Clone, Copy)]
struct Format {
    encoding: &'static str,
    rate: u32,
    channels: u16,
    stride: usize,
    mask: u32,
}

impl Format {
    fn new(
        float: bool,
        bits: u16,
        rate: u32,
        channels: u16,
        align: u16,
        mask: u32,
    ) -> Result<Self> {
        let encoding = match (float, bits) {
            (true, 32) => "f32le",
            (false, 16) => "s16le",
            (false, 24) => "s24le",
            (false, 32) => "s32le",
            _ => anyhow::bail!(FORMAT),
        };
        ensure!(
            (8_000..=192_000).contains(&rate)
                && (1..=8).contains(&channels)
                && align == channels * (bits / 8),
            FORMAT
        );
        ensure!(
            (mask == 0 && channels <= 2)
                || (mask <= 0x3ffff && mask.count_ones() == u32::from(channels)),
            FORMAT
        );
        Ok(Self {
            encoding,
            rate,
            channels,
            stride: usize::from(align),
            mask,
        })
    }

    fn input(self, cmd: &mut Command) {
        // Explicit format and tiny probe keep an idle endpoint from delaying
        // startup. Our PCM queue is bounded here in Rust. FFmpeg 9 accepts
        // -thread_queue_size only on outputs, so never put it on pipe:0.
        cmd.args([
            "-probesize",
            "32",
            "-analyzeduration",
            "1",
            "-f",
            self.encoding,
            "-ar",
            &self.rate.to_string(),
            "-ac",
            &self.channels.to_string(),
        ]);
        if self.mask != 0 {
            cmd.args(["-channel_layout", &format!("0x{:x}", self.mask)]);
        }
        cmd.args(["-i", "pipe:0"]);
    }
}

fn matches_output(expected: Option<&str>, actual: &str) -> Result<()> {
    ensure!(
        !actual.is_empty() && expected.is_none_or(|id| id == actual),
        CHANGED
    );
    Ok(())
}

const CHUNK: usize = 64 * 1024;
const QUEUE: usize = 64;
fn enqueue(tx: &SyncSender<Vec<u8>>, bytes: Vec<u8>) -> Result<()> {
    // At most 4 MiB of PCM waiting for the pipe. A stalled child can't keep
    // the endpoint open indefinitely or flush a discontinuous recording.
    let send = |data| tx.try_send(data).map_err(|_| anyhow::anyhow!(STALLED));
    if bytes.len() <= CHUNK {
        return send(bytes);
    }
    for chunk in bytes.chunks(CHUNK) {
        send(chunk.to_vec())?
    }
    Ok(())
}

// Loopback devices can deliver no packets at all when nothing plays. A plain
// concatenation would pull every later sound forward. Reconstruct the sample
// timeline using the first frame's performance counter and render idle gaps as
// silence. Keep a small margin for packets still in the endpoint queue.
struct Clock {
    origin: u64,
    next: i64,
    format: Format,
}
impl Clock {
    fn new(origin: u64, format: Format) -> Self {
        Self {
            origin,
            next: 0,
            format,
        }
    }
    fn frame(&self, stamp: u64) -> Result<i64> {
        let ticks = i128::from(stamp) - i128::from(self.origin);
        i64::try_from(ticks * i128::from(self.format.rate) / TICKS)
            .map_err(|_| anyhow::anyhow!(STALLED))
    }
    fn silence(&mut self, out: &mut Vec<u8>, until: i64) -> Result<()> {
        if until > self.next {
            let count = until - self.next;
            // Do not turn sleep/wake or a stalled driver into an unbounded allocation.
            ensure!(count <= i64::from(self.format.rate) / 2, STALLED);
            out.resize(out.len() + count as usize * self.format.stride, 0);
            self.next = until;
        }
        Ok(())
    }
    fn tick(&mut self, out: &mut Vec<u8>, now: u64, finish: bool) -> Result<()> {
        let lag = if finish {
            0
        } else {
            i64::from(self.format.rate) / 20
        };
        self.silence(out, self.frame(now)? - lag)
    }
    fn packet(
        &mut self,
        out: &mut Vec<u8>,
        now: u64,
        timestamp: Option<u64>,
        frames: u32,
        bytes: Option<&[u8]>,
        discontinuity: bool,
    ) -> Result<()> {
        let rate = i64::from(self.format.rate);
        let count = i64::from(frames);
        let stride = self.format.stride;
        ensure!(
            count <= rate / 2 && bytes.is_none_or(|data| data.len() == frames as usize * stride),
            FORMAT
        );
        let arrival = self.frame(now)?;
        let mut start = match timestamp {
            Some(stamp) => self.frame(stamp)?,
            None if !discontinuity && arrival - self.next <= rate / 20 => self.next,
            None => arrival - count,
        };
        ensure!(
            start <= arrival + rate / 50 && start >= arrival - rate / 2,
            STALLED
        );
        // Ignore sub-2ms driver jitter, but never include a pre-start packet.
        if start >= 0
            && !discontinuity
            && start.abs_diff(self.next) <= self.format.rate as u64 / 500
        {
            start = self.next;
        }
        self.silence(out, start)?;
        let skip = (self.next - start).clamp(0, count);
        if let Some(data) = bytes {
            out.extend_from_slice(&data[skip as usize * stride..]);
        } else {
            // AUDCLNT_BUFFERFLAGS_SILENT permits a null or undefined data pointer.
            out.resize(out.len() + (count - skip) as usize * stride, 0);
        }
        self.next += count - skip;
        Ok(())
    }
}

#[cfg(windows)]
pub(super) use win::Output;

#[cfg(windows)]
mod win {
    use super::*;
    use anyhow::Context;
    use std::{
        io::Write,
        process::ChildStdin,
        ptr,
        sync::{
            Arc, OnceLock,
            atomic::{AtomicBool, Ordering},
            mpsc,
        },
        thread::{self, JoinHandle},
        time::{Duration, Instant},
    };
    use windows::{
        Win32::{
            Media::Audio::{
                AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY, AUDCLNT_BUFFERFLAGS_SILENT,
                AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR, AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_NOPERSIST, IAudioCaptureClient,
                IAudioClient, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, WAVEFORMATEX,
                WAVEFORMATEXTENSIBLE, eMultimedia, eRender,
            },
            System::{
                Com::{
                    CLSCTX_ALL, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance,
                    CoInitializeEx, CoTaskMemFree, CoUninitialize,
                },
                Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
            },
        },
        core::GUID,
    };

    const UNAVAILABLE: &str = "No available Windows audio output. Connect speakers or headphones, or turn off system audio.";
    const START: &str =
        "Could not start system audio. Check the Windows playback device or turn off system audio.";
    const WAIT: Duration = Duration::from_secs(5);

    struct Apartment;
    impl Apartment {
        fn enter() -> Result<Self> {
            // SAFETY: this is a fresh worker. All interfaces drop on it before
            // the matching CoUninitialize, including on early returns.
            unsafe {
                CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
            }
            Ok(Self)
        }
    }
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }

    fn default_output(devices: &IMMDeviceEnumerator) -> Result<(IMMDevice, String)> {
        // SAFETY: GetId returns a NUL-terminated, COM-allocated UTF-16 string.
        // Never expose or persist the endpoint identifier outside the session.
        unsafe {
            let device = devices
                .GetDefaultAudioEndpoint(eRender, eMultimedia)
                .map_err(|_| anyhow::anyhow!(UNAVAILABLE))?;
            let id = device.GetId()?;
            ensure!(!id.is_null(), UNAVAILABLE);
            let name = id.to_string();
            CoTaskMemFree(Some(id.0.cast()));
            Ok((device, name.map_err(|_| anyhow::anyhow!(UNAVAILABLE))?))
        }
    }

    // WAVEFORMATEXTENSIBLE stores the original format tag in the first
    // DWORD of a standard waveform subtype GUID. Check the entire GUID.
    unsafe fn format(raw: *const WAVEFORMATEX) -> Result<Format> {
        const PCM: GUID = GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);
        const FLOAT: GUID = GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
        // SAFETY: the single caller owns the GetMixFormat allocation. Check
        // cbSize before accessing extended fields, and copy packed values.
        let header = unsafe { raw.read_unaligned() };
        let (float, mask) = match header.wFormatTag {
            1 => (false, 0),
            3 => (true, 0),
            0xfffe if header.cbSize >= 22 => {
                let ext = unsafe { raw.cast::<WAVEFORMATEXTENSIBLE>().read_unaligned() };
                let kind = ext.SubFormat;
                ensure!(kind == FLOAT || kind == PCM, FORMAT);
                (kind == FLOAT, ext.dwChannelMask)
            }
            _ => anyhow::bail!(FORMAT),
        };
        Format::new(
            float,
            header.wBitsPerSample,
            header.nSamplesPerSec,
            header.nChannels,
            header.nBlockAlign,
            mask,
        )
    }

    struct Stream {
        capture: IAudioCaptureClient,
        audio: IAudioClient,
        devices: IMMDeviceEnumerator,
        id: String,
        format: Format,
        frequency: u64,
        capacity: u32,
        active: bool,
    }
    impl Stream {
        fn open(expected: Option<&str>) -> Result<Self> {
            // SAFETY: this function is called only after entering the worker's
            // COM apartment. All operations use the same render endpoint.
            unsafe {
                let devices: IMMDeviceEnumerator =
                    CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_INPROC_SERVER)?;
                let (device, id) = default_output(&devices)?;
                matches_output(expected, &id)?;
                let audio: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
                let mix = audio.GetMixFormat()?;
                ensure!(!mix.is_null(), FORMAT);
                let setup = format(mix).and_then(|spec| {
                    audio.Initialize(
                        AUDCLNT_SHAREMODE_SHARED,
                        AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_NOPERSIST,
                        1_000_000,
                        0,
                        mix,
                        None,
                    )?;
                    Ok(spec)
                });
                CoTaskMemFree(Some(mix.cast()));
                let format = setup?;
                let capacity = audio.GetBufferSize()?;
                ensure!(capacity > 0 && capacity <= format.rate / 2, FORMAT);
                let capture: IAudioCaptureClient = audio.GetService()?;
                let mut frequency = 0;
                QueryPerformanceFrequency(&mut frequency)?;
                ensure!(frequency > 0, START);
                Ok(Self {
                    capture,
                    audio,
                    devices,
                    id,
                    format,
                    frequency: frequency as u64,
                    capacity,
                    active: false,
                })
            }
        }
        fn now(&self) -> Result<u64> {
            let mut value = 0;
            // SAFETY: QueryPerformanceCounter writes one i64 to the local.
            unsafe {
                QueryPerformanceCounter(&mut value)?;
            }
            ensure!(value >= 0, START);
            Ok((i128::from(value) * TICKS / i128::from(self.frequency)) as u64)
        }
        fn drain(&self, clock: &mut Clock, output: &mut Vec<u8>) -> Result<()> {
            let mut total = 0;
            // SAFETY: GetBuffer and ReleaseBuffer are paired on this thread.
            // Copy at most the negotiated buffer size before releasing it.
            unsafe {
                while self.capture.GetNextPacketSize()? > 0 {
                    let mut data = ptr::null_mut();
                    let (mut frames, mut flags, mut timestamp) = (0, 0, 0);
                    self.capture.GetBuffer(
                        &mut data,
                        &mut frames,
                        &mut flags,
                        None,
                        Some(&mut timestamp),
                    )?;
                    if frames == 0 {
                        break;
                    }
                    let packet = (|| -> Result<()> {
                        ensure!(frames <= self.capacity, FORMAT);
                        total += frames;
                        ensure!(total <= self.format.rate / 2, STALLED);
                        let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
                        let valid = flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR.0 as u32 == 0;
                        let discontinuity =
                            flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0;
                        let bytes = if silent {
                            None
                        } else {
                            ensure!(!data.is_null(), FORMAT);
                            Some(std::slice::from_raw_parts(
                                data,
                                frames as usize * self.format.stride,
                            ))
                        };
                        clock.packet(
                            output,
                            self.now()?,
                            valid.then_some(timestamp),
                            frames,
                            bytes,
                            discontinuity,
                        )
                    })();
                    self.capture.ReleaseBuffer(frames)?;
                    packet?;
                }
            }
            Ok(())
        }
        fn run(&mut self, begin: Begin, done: &AtomicBool) -> Result<()> {
            ensure!(!done.load(Ordering::Acquire), START);
            let mut clock = Clock::new(self.now()?, self.format);
            // SAFETY: Initialize and GetService succeeded on this apartment.
            unsafe {
                self.audio.Start()?;
            }
            self.active = true;
            begin.ready.send(()).map_err(|_| anyhow::anyhow!(START))?;
            let mut checked = Instant::now();
            loop {
                let stopping = done.load(Ordering::Acquire);
                let mut out = Vec::new();
                self.drain(&mut clock, &mut out)?;
                let now = self.now()?;
                if stopping {
                    unsafe {
                        self.audio.Stop()?;
                    }
                    self.active = false;
                }
                clock.tick(&mut out, now, stopping)?;
                if !out.is_empty() {
                    // A blocked encoder must never leave the device running,
                    // build an unbounded backlog, or silently drop packets.
                    enqueue(&begin.frames, out)?;
                }
                if stopping || checked.elapsed() >= Duration::from_secs(1) {
                    let (_, id) = default_output(&self.devices)?;
                    matches_output(Some(&self.id), &id)?;
                    checked = Instant::now();
                }
                if stopping {
                    return Ok(());
                }
                thread::park_timeout(Duration::from_millis(15));
            }
        }
    }
    impl Drop for Stream {
        fn drop(&mut self) {
            if self.active {
                // SAFETY: always released on the creating thread.
                let _ = unsafe { self.audio.Stop() };
            }
        }
    }

    struct Begin {
        frames: SyncSender<Vec<u8>>,
        ready: SyncSender<()>,
    }
    pub(crate) struct Output {
        format: Format,
        begin: Option<SyncSender<Begin>>,
        done: Arc<AtomicBool>,
        worker: Option<JoinHandle<bool>>,
        writer: Option<JoinHandle<bool>>,
    }
    impl Output {
        pub(crate) fn prepare(pin: &OnceLock<String>) -> Result<Self> {
            let expected = pin.get().cloned();
            let done = Arc::new(AtomicBool::new(false));
            let stop = done.clone();
            let (info, metadata) = mpsc::sync_channel(1);
            let (begin, start) = mpsc::sync_channel(1);
            let worker = thread::Builder::new()
                .name("stillcut-output".into())
                .spawn(move || {
                    let Ok(_apartment) = Apartment::enter() else {
                        return false;
                    };
                    let mut stream = match Stream::open(expected.as_deref()) {
                        Ok(stream) => stream,
                        Err(error) => {
                            // Return only our own device-neutral messages.
                            let message = match error.to_string().as_str() {
                                CHANGED => CHANGED,
                                FORMAT => FORMAT,
                                _ => UNAVAILABLE,
                            };
                            let _ = info.send(Err(message));
                            return false;
                        }
                    };
                    if info.send(Ok((stream.id.clone(), stream.format))).is_err() {
                        return false;
                    }
                    let Ok(command) = start.recv_timeout(WAIT) else {
                        return false;
                    };
                    stream.run(command, &stop).is_ok()
                })?;
            let (id, format) = metadata
                .recv_timeout(WAIT)
                .context(START)?
                .map_err(anyhow::Error::msg)?;
            let _ = pin.set(id);
            Ok(Self {
                format,
                begin: Some(begin),
                done,
                worker: Some(worker),
                writer: None,
            })
        }

        pub(crate) fn input(&self, cmd: &mut Command) {
            self.format.input(cmd)
        }

        pub(crate) fn attach(&mut self, mut input: ChildStdin) -> Result<()> {
            let (frames, queue) = mpsc::sync_channel::<Vec<u8>>(QUEUE);
            let (ready, running) = mpsc::sync_channel(1);
            // The pipe can block under backpressure. Keep it off the COM
            // thread so cancellation always closes the live endpoint first.
            self.writer = Some(
                thread::Builder::new()
                    .name("stillcut-audio-pipe".into())
                    .spawn(move || {
                        for chunk in queue {
                            if input.write_all(&chunk).is_err() {
                                return false;
                            }
                        }
                        true
                    })?,
            );
            self.begin
                .take()
                .context(START)?
                .send(Begin { frames, ready })
                .map_err(|_| anyhow::anyhow!(START))?;
            running.recv_timeout(WAIT).context(START)?;
            Ok(())
        }
        pub(crate) fn ended(&self) -> bool {
            self.worker.as_ref().is_some_and(JoinHandle::is_finished)
                || self.writer.as_ref().is_some_and(JoinHandle::is_finished)
        }
        pub(crate) fn stop(&mut self) {
            self.done.store(true, Ordering::Release);
            self.begin.take();
            if let Some(worker) = &self.worker {
                worker.thread().unpark()
            }
        }
        pub(crate) fn join(mut self) -> bool {
            self.stop();
            // FFmpeg has already closed the pipe. An unresponsive driver
            // cannot be allowed to block the application shutdown forever.
            let deadline = Instant::now() + WAIT;
            while self.worker.as_ref().is_some_and(|job| !job.is_finished())
                || self.writer.as_ref().is_some_and(|job| !job.is_finished())
            {
                if Instant::now() >= deadline {
                    return false;
                }
                thread::sleep(Duration::from_millis(5));
            }
            let worker = self
                .worker
                .take()
                .is_none_or(|worker| worker.join().unwrap_or(false));
            let writer = self
                .writer
                .take()
                .is_none_or(|writer| writer.join().unwrap_or(false));
            worker && writer
        }
    }
    impl Drop for Output {
        fn drop(&mut self) {
            self.stop()
        }
    }

    #[test]
    fn windows_waveformat_extensible_fixture_uses_no_devices() {
        // SAFETY: this header and extension have one contiguous owner. No
        // COM initialization, device enumeration or audio services here.
        let mut raw = WAVEFORMATEXTENSIBLE {
            Format: WAVEFORMATEX {
                wFormatTag: 0xfffe,
                nChannels: 2,
                nSamplesPerSec: 48_000,
                nAvgBytesPerSec: 384_000,
                nBlockAlign: 8,
                wBitsPerSample: 32,
                cbSize: 22,
            },
            dwChannelMask: 3,
            SubFormat: GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71),
            ..Default::default()
        };
        let fmt = unsafe { format(ptr::addr_of!(raw.Format)).unwrap() };
        assert_eq!(fmt.encoding, "f32le");
        assert_eq!((fmt.rate, fmt.channels, fmt.stride), (48_000, 2, 8));
        raw.Format.cbSize = 0;
        assert!(unsafe { format(ptr::addr_of!(raw.Format)) }.is_err());
        raw.Format.cbSize = 22;
        raw.SubFormat = GUID::default();
        assert!(unsafe { format(ptr::addr_of!(raw.Format)) }.is_err());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::{
        Quality,
        encode::{Encoder, Encoding, program},
    };
    use std::{f64::consts::TAU, io::Write, process::Stdio, sync::mpsc};

    const ORIGIN: u64 = 765_432_100_000;
    fn stereo() -> Format {
        Format::new(false, 16, 48_000, 2, 4, 3).unwrap()
    }

    #[test]
    fn exact_endpoints_and_validated_mix_formats() {
        assert!(matches_output(None, "output-a").is_ok());
        assert!(matches_output(Some("output-a"), "output-a").is_ok());
        assert!(matches_output(Some("output-a"), "output-b").is_err());
        assert!(matches_output(None, "").is_err());
        assert!(Format::new(true, 16, 48_000, 2, 4, 3).is_err());
        assert!(Format::new(false, 16, 48_000, 2, 2, 3).is_err());
        assert!(Format::new(false, 32, 96_000, 6, 24, 3).is_err());
        let surround = Format::new(true, 32, 96_000, 6, 24, 0x3f).unwrap();
        let mut cmd = Command::new("synthetic-no-process");
        surround.input(&mut cmd);
        let args = cmd
            .get_args()
            .map(|arg| arg.to_str().unwrap())
            .collect::<Vec<_>>();
        assert!(!args.contains(&"-thread_queue_size"));
        for pair in [
            ["-f", "f32le"],
            ["-ar", "96000"],
            ["-ac", "6"],
            ["-channel_layout", "0x3f"],
            ["-i", "pipe:0"],
        ] {
            assert!(args.windows(2).any(|s| s == pair));
        }
    }

    #[test]
    fn timestamps_keep_silence_clip_overlap_and_reject_stalls() -> Result<()> {
        let mut clock = Clock::new(ORIGIN, stereo());
        let mut bytes = Vec::new();
        // 10 ms crossing the start boundary. No pre-roll leaks into the take.
        clock.packet(
            &mut bytes,
            ORIGIN + 50_000,
            Some(ORIGIN - 50_000),
            480,
            Some(&vec![1; 1920]),
            false,
        )?;
        assert_eq!(bytes.len(), 240 * 4);
        // No endpoint callbacks for 195ms. Reserve the last 50ms for an
        // in-flight packet while advancing the pipe clock for the encoder.
        clock.tick(&mut bytes, ORIGIN + 2_000_000, false)?;
        assert_eq!(bytes.len(), 7200 * 4);
        clock.packet(
            &mut bytes,
            ORIGIN + 2_100_000,
            Some(ORIGIN + 2_000_000),
            480,
            Some(&vec![3; 1920]),
            true,
        )?;
        assert_eq!(bytes.len(), 10080 * 4);
        assert!(bytes[240 * 4..9600 * 4].iter().all(|v| *v == 0));
        assert!(bytes[9600 * 4..].iter().all(|v| *v == 3));
        // A duplicated packet cannot extend the take. An explicitly silent
        // packet with an unreliable timestamp still occupies its proper span.
        clock.packet(
            &mut bytes,
            ORIGIN + 2_100_000,
            Some(ORIGIN + 2_000_000),
            480,
            Some(&vec![4; 1920]),
            false,
        )?;
        clock.packet(&mut bytes, ORIGIN + 2_200_000, None, 480, None, false)?;
        assert_eq!(bytes.len(), 10560 * 4);
        assert!(bytes[10080 * 4..].iter().all(|v| *v == 0));
        clock.tick(&mut bytes, ORIGIN + 2_500_000, true)?;
        assert_eq!(bytes.len(), 12000 * 4);
        assert!(clock.tick(&mut bytes, ORIGIN + 45_000_000, true).is_err());
        assert_eq!(bytes.len(), 12000 * 4);
        Ok(())
    }

    #[test]
    fn a_stalled_or_disconnected_audio_writer_interrupts_the_take() -> Result<()> {
        let (tx, rx) = mpsc::sync_channel(QUEUE);
        enqueue(&tx, vec![2; CHUNK + 2])?;
        assert_eq!(rx.recv()?.len(), CHUNK);
        assert_eq!(rx.recv()?.len(), 2);
        for _ in 0..QUEUE {
            enqueue(&tx, vec![0; 4])?
        }
        assert!(enqueue(&tx, vec![0; 4]).is_err());
        drop(rx);
        assert!(enqueue(&tx, vec![0; 4]).is_err());
        Ok(())
    }

    #[test]
    fn long_idle_output_stays_on_the_clock_and_pause_resets_it() -> Result<()> {
        let fmt = Format::new(true, 32, 44_100, 2, 8, 3)?;
        let mut out = Vec::new();
        let mut clock = Clock::new(ORIGIN, fmt);
        // Synthetic 20 seconds, no real waiting and no audio endpoint.
        for n in 1..=80 {
            out.clear();
            clock.tick(&mut out, ORIGIN + n * 2_500_000, n == 80)?;
            assert!(out.iter().all(|v| *v == 0));
        }
        assert_eq!(clock.next, 20 * 44_100);
        let resumed = ORIGIN + 10_000_000_000;
        let mut clock = Clock::new(resumed, fmt);
        out.clear();
        clock.tick(&mut out, resumed + 100_000, true)?;
        assert_eq!(out.len(), 441 * 8);
        Ok(())
    }

    #[test]
    fn synthetic_output_and_mic_are_synchronized_and_stop_at_pipe_eof() -> Result<()> {
        // A one-second virtual render endpoint, initially silent. The screen
        // and optional DirectShow substitute last 2s. EOF must still close
        // the MP4 at 1s, even with no 'q' command available on stdin.
        let fmt = stereo();
        let mut clock = Clock::new(ORIGIN, fmt);
        let mut pcm = Vec::new();
        for n in 1..=100_u64 {
            let when = ORIGIN + n * 100_000;
            if (31..=60).contains(&n) {
                let mut packet = Vec::new();
                for i in 0..480 {
                    let t = ((n - 1) * 480 + i) as f64 / 48000.;
                    let tone = ((TAU * 440. * t).sin() * 14000.) as i16;
                    for _ in 0..2 {
                        packet.extend_from_slice(&tone.to_le_bytes());
                    }
                }
                clock.packet(
                    &mut pcm,
                    when,
                    Some(when - 100_000),
                    480,
                    Some(&packet),
                    false,
                )?;
            }
            clock.tick(&mut pcm, when, n == 100)?;
        }
        assert_eq!(pcm.len(), 48000 * 4);
        if program()
            .arg("-version")
            .stdout(Stdio::null())
            .status()
            .is_err()
        {
            return Ok(());
        }
        for mic in [false, true] {
            let path = std::env::temp_dir().join(format!("{}.mp4", crate::files::random_name()?));
            let mut cmd = program();
            cmd.args(["-f", "lavfi", "-i", "color=c=black:s=128x72:r=30:d=2"]);
            fmt.input(&mut cmd);
            if mic {
                cmd.args([
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=1100:sample_rate=48000:duration=2",
                ]);
            }
            let mut encoding = Encoding::for_capture(128, 72, 30, Quality::Balanced);
            encoding.loopback = true;
            let mut encoder = Encoder::spawn(
                &mut cmd,
                &path,
                "scale=128:72",
                1 + u8::from(mic),
                false,
                encoding,
            )?;
            // Report a child's option/codec error before a resulting EPIPE.
            let write = encoder.input()?.write_all(&pcm);
            encoder.finish()?;
            write?;
            let decoded = program()
                .arg("-i")
                .arg(&path)
                .args([
                    "-map", "0:a:0", "-ar", "48000", "-ac", "1", "-f", "s16le", "pipe:1",
                ])
                .output()?;
            std::fs::remove_file(&path)?;
            assert!(decoded.status.success());
            let (words, tail) = decoded.stdout.as_chunks::<2>();
            assert!(tail.is_empty(), "incomplete 16-bit audio frame");
            let samples = words
                .iter()
                .map(|word| f64::from(i16::from_le_bytes(*word)))
                .collect::<Vec<_>>();
            assert!(
                (46000..=51000).contains(&samples.len()),
                "unexpected audio duration: {} frames",
                samples.len()
            );
            // Correlate a 100ms window with two known tones. Handles AAC
            // startup padding and phase difference without a real microphone.
            let level = |hz: f64, offset: usize| {
                let mut x = 0.;
                let mut y = 0.;
                for (i, value) in samples[offset..offset + 4800].iter().enumerate() {
                    let angle = TAU * hz * i as f64 / 48000.;
                    x += value * angle.cos();
                    y += value * angle.sin();
                }
                x.hypot(y) / 4800.
            };
            assert!(level(440., 4800) < 200.);
            assert!(level(440., 19200) > 1600.);
            assert!(level(440., 33600) < 200.);
            assert_eq!(level(1100., 4800) > 250., mic);
            assert_eq!(level(1100., 33600) > 250., mic);
        }
        Ok(())
    }
}
