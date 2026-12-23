// AVFoundation camera overlay for macOS 15+. Called on Stillcut's capture
// worker only. No UI, device defaults, microphone inputs or consent requests.
#import <AVFoundation/AVFoundation.h>
#import <CoreImage/CoreImage.h>
#import <VideoToolbox/VideoToolbox.h>
#import <dispatch/dispatch.h>
#include <math.h>
#include <stdbool.h>
#include <time.h>

static double monotonicSeconds(void) {
    return (double)clock_gettime_nsec_np(CLOCK_MONOTONIC) / 1e9;
}

static NSURL *localFile(const char *path) {
    return [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
}

static bool waitFor(dispatch_semaphore_t signal, int timeout) {
    return !dispatch_semaphore_wait(signal, dispatch_time(DISPATCH_TIME_NOW, timeout * NSEC_PER_SEC));
}

// Prefer VideoToolbox hardware encoding. A camera and a screen may share one
// hardware encoder on Intel Macs, so let AVFoundation use software if needed.
static NSDictionary *h264Settings(size_t width, size_t height, int fps, int bitrate) {
    return @{
        AVVideoCodecKey: AVVideoCodecTypeH264,
        AVVideoWidthKey: @(width), AVVideoHeightKey: @(height),
        AVVideoEncoderSpecificationKey: @{
            (__bridge NSString *)kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: @YES
        },
        AVVideoCompressionPropertiesKey: @{
            AVVideoAverageBitRateKey: @(bitrate),
            AVVideoExpectedSourceFrameRateKey: @(fps),
            AVVideoMaxKeyFrameIntervalDurationKey: @2,
            AVVideoAllowFrameReorderingKey: @NO,
            AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
        },
    };
}

static bool finishFile(AVAssetWriter *writer) {
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(done); }];
    if (!waitFor(done, 20)) {
        [writer cancelWriting];
        return false;
    }
    return writer.status == AVAssetWriterStatusCompleted;
}

@interface StillcutFace : NSObject <AVCaptureVideoDataOutputSampleBufferDelegate>
@property(nonatomic, strong) AVCaptureSession *session;
@property(nonatomic, strong) AVCaptureDevice *device;
@property(nonatomic, strong) AVCaptureVideoDataOutput *output;
@property(nonatomic, strong) AVAssetWriter *writer;
@property(nonatomic, strong) AVAssetWriterInput *input;
@property(nonatomic, strong) dispatch_queue_t queue;
@property(nonatomic, strong) dispatch_semaphore_t ready;
@property(nonatomic, strong) dispatch_semaphore_t started;
@property(atomic) BOOL armed;
@property(atomic) BOOL failed;
@property(atomic) double lastFrame;
@property(nonatomic) CMTime first;
@property(nonatomic) int64_t lastBucket;
@end

@implementation StillcutFace

- (BOOL)prepare:(NSString *)identity file:(NSURL *)file {
    if ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo] != AVAuthorizationStatusAuthorized) return NO;
    _device = [AVCaptureDevice deviceWithUniqueID:identity];
    if (!_device.isConnected || ![_device hasMediaType:AVMediaTypeVideo] ||
        [_device hasMediaType:AVMediaTypeAudio] || [_device hasMediaType:AVMediaTypeMuxed]) return NO;
    AVCaptureDeviceInput *camera = [AVCaptureDeviceInput deviceInputWithDevice:_device error:NULL];
    if (!camera) return NO;
    _session = [AVCaptureSession new];
    if (![_session canAddInput:camera]) return NO;
    [_session addInput:camera];
    // The exported circle is at most 360 px across. Avoid a 4K camera feed
    // and never change global device settings to force an unsupported rate.
    if ([_session canSetSessionPreset:AVCaptureSessionPreset640x480]) {
        _session.sessionPreset = AVCaptureSessionPreset640x480;
    } else if ([_session canSetSessionPreset:AVCaptureSessionPreset1280x720]) {
        _session.sessionPreset = AVCaptureSessionPreset1280x720;
    } else {
        return NO;
    }
    _output = [AVCaptureVideoDataOutput new];
    if (![_session canAddOutput:_output]) return NO;
    [_session addOutput:_output];
    if (![_output connectionWithMediaType:AVMediaTypeVideo]) return NO;
    _output.alwaysDiscardsLateVideoFrames = YES;
    NSArray<NSNumber *> *formats = _output.availableVideoCVPixelFormatTypes;
    for (NSNumber *pixel in @[@(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange),
                              @(kCVPixelFormatType_420YpCbCr8BiPlanarFullRange),
                              @(kCVPixelFormatType_32BGRA)]) {
        if ([formats containsObject:pixel]) {
            _output.videoSettings = @{(__bridge NSString *)kCVPixelBufferPixelFormatTypeKey: pixel};
            break;
        }
    }
    _writer = [[AVAssetWriter alloc] initWithURL:file fileType:AVFileTypeQuickTimeMovie error:NULL];
    if (!_writer) return NO;
    _first = kCMTimeInvalid;
    _lastBucket = -1;
    _queue = dispatch_queue_create("app.stillcut.desktop.face", DISPATCH_QUEUE_SERIAL);
    _ready = dispatch_semaphore_create(0);
    _started = dispatch_semaphore_create(0);
    [_output setSampleBufferDelegate:self queue:_queue];
    [_session startRunning];
    return _session.isRunning && waitFor(_ready, 7) && !self.failed;
}

- (void)fail {
    self.failed = YES;
    dispatch_semaphore_signal(_ready);
    dispatch_semaphore_signal(_started);
}

- (void)captureOutput:(AVCaptureOutput *)output didOutputSampleBuffer:(CMSampleBufferRef)sample
       fromConnection:(AVCaptureConnection *)connection {
    @autoreleasepool {
        @try {
            if (self.failed || !CMSampleBufferDataIsReady(sample)) return;
            if (!_input) {
                CVPixelBufferRef buffer = CMSampleBufferGetImageBuffer(sample);
                if (!buffer) return;
                size_t w = CVPixelBufferGetWidth(buffer), h = CVPixelBufferGetHeight(buffer);
                if (w < 64 || h < 64 || w * h > 1280 * 720 || ((w | h) & 1)) {
                    [self fail];
                    return;
                }
                _input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo
                    outputSettings:h264Settings(w, h, 30, w > 640 ? 2500000 : 1350000)];
                _input.expectsMediaDataInRealTime = YES;
                if (![_writer canAddInput:_input]) { [self fail]; return; }
                [_writer addInput:_input];
                if (![_writer startWriting]) { [self fail]; return; }
                dispatch_semaphore_signal(_ready);
                return;
            }
            // Warm-up samples are never written to disk. Limit to one real
            // camera sample per 1/30s bucket without duplicating frames.
            if (!self.armed) return;
            CMTime pts = CMSampleBufferGetPresentationTimeStamp(sample);
            if (!CMTIME_IS_NUMERIC(pts)) return;
            if (!CMTIME_IS_VALID(_first)) {
                _first = pts;
                [_writer startSessionAtSourceTime:pts];
            }
            int64_t bucket = CMTimeConvertScale(CMTimeSubtract(pts, _first), 30, kCMTimeRoundingMethod_RoundHalfAwayFromZero).value;
            if (bucket <= _lastBucket || !_input.readyForMoreMediaData) return;
            if (![_input appendSampleBuffer:sample]) { [self fail]; return; }
            BOOL first = _lastBucket < 0;
            _lastBucket = bucket;
            self.lastFrame = monotonicSeconds();
            if (first) dispatch_semaphore_signal(_started);
        } @catch (NSException *exception) {
            [self fail];
        }
    }
}

- (BOOL)healthy {
    return !self.failed && _device.isConnected && _session.isRunning &&
        _writer.status == AVAssetWriterStatusWriting && monotonicSeconds() - self.lastFrame < 2.;
}

- (BOOL)close:(BOOL)save {
    self.armed = NO;
    [_output setSampleBufferDelegate:nil queue:NULL];
    if (_session.isRunning) [_session stopRunning];
    if (_queue) dispatch_sync(_queue, ^{});
    if (save && !self.failed && _input && _lastBucket >= 0 &&
            _writer.status == AVAssetWriterStatusWriting) {
        [_input markAsFinished];
        return finishFile(_writer);
    }
    if (_writer.status == AVAssetWriterStatusWriting) [_writer cancelWriting];
    return NO;
}
@end

// Rust owns exactly one retained session, on one worker. All delegate
// callbacks have drained by the time stillcut_camera_close returns.
void *stillcut_camera_prepare(const char *identity, const char *path) {
    @autoreleasepool {
        StillcutFace *face = [StillcutFace new];
        @try {
            if ([face prepare:[NSString stringWithUTF8String:identity] file:localFile(path)])
                return (__bridge_retained void *)face;
        } @catch (NSException *exception) {}
        @try { [face close:NO]; } @catch (NSException *exception) {}
        return NULL;
    }
}

bool stillcut_camera_arm(void *handle) {
    @autoreleasepool {
        StillcutFace *face = (__bridge StillcutFace *)handle;
        face.armed = YES;
        return waitFor(face.started, 3) && [face healthy];
    }
}

bool stillcut_camera_healthy(void *handle) {
    @autoreleasepool { return [(__bridge StillcutFace *)handle healthy]; }
}

void stillcut_camera_disarm(void *handle) {
    [(__bridge StillcutFace *)handle setArmed:NO];
}

bool stillcut_camera_close(void *handle, bool save) {
    @autoreleasepool {
        StillcutFace *face = (__bridge_transfer StillcutFace *)handle;
        @try { return [face close:save]; } @catch (NSException *exception) { return false; }
    }
}


// Offline composition. Each video input retains only one decoded image plus
// one look-ahead sample. The writer schedules pulls, providing backpressure
// without a CPU spin loop. No capture session is running at this point.
typedef struct {
    const char *camera;
    double seconds;
} StillcutPart;

@interface StillcutFrames : NSObject {
    CMSampleBufferRef _next;
    CVPixelBufferRef _current;
}
@property(nonatomic, strong) AVAssetReader *reader;
@property(nonatomic, strong) AVAssetReaderTrackOutput *samples;
@property(nonatomic) double nextTime;
@property(nonatomic) double lastTime;
@property(nonatomic) BOOL failed;
- (CVPixelBufferRef)imageThrough:(double)time;
@end

@implementation StillcutFrames
- (void)dealloc {
    if (_next) CFRelease(_next);
    if (_current) CVPixelBufferRelease(_current);
}

- (void)readNext {
    _next = [_samples copyNextSampleBuffer];
    if (!_next) {
        _nextTime = INFINITY;
        _failed = _reader.status != AVAssetReaderStatusCompleted;
        return;
    }
    _nextTime = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(_next));
    if (!isfinite(_nextTime) || _nextTime < _lastTime - .001) _failed = YES;
}

- (instancetype)initWithAsset:(AVAsset *)asset track:(AVAssetTrack *)track {
    if (!(self = [super init])) return nil;
    _reader = [AVAssetReader assetReaderWithAsset:asset error:NULL];
    _samples = [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:track outputSettings:@{
        (__bridge NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange),
        (__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{},
    }];
    _samples.alwaysCopiesSampleData = NO;
    if (![_reader canAddOutput:_samples]) return nil;
    [_reader addOutput:_samples];
    if (![_reader startReading]) return nil;
    _lastTime = -1.;
    [self readNext];
    if (_failed || !_next || _nextTime > .4) return nil;
    return self;
}

- (CVPixelBufferRef)imageThrough:(double)time {
    while (!_failed && _next && (!_current || _nextTime < time)) {
        CVPixelBufferRef image = CMSampleBufferGetImageBuffer(_next);
        if (!image) return NULL;
        if (_current) CVPixelBufferRelease(_current);
        _current = CVPixelBufferRetain(image);
        _lastTime = _nextTime;
        CFRelease(_next);
        _next = NULL;
        [self readNext];
    }
    return _failed ? NULL : _current;
}
@end

// Pull one buffer per call. Positive means progress, zero means clean EOF,
// negative means discard this render and return the screen-only original.
typedef int (^StillcutPull)(void);

@interface StillcutPipe : NSObject
@property(nonatomic, strong) AVAssetWriterInput *input;
@property(nonatomic, copy) StillcutPull pull;
@property(atomic) BOOL failed;
@property(atomic) BOOL done;
@property(atomic) double progress;
@end

@implementation StillcutPipe
- (void)start:(dispatch_group_t)group {
    dispatch_queue_attr_t background = dispatch_queue_attr_make_with_qos_class(
        DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0);
    dispatch_queue_t queue = dispatch_queue_create("app.stillcut.desktop.overlay", background);
    dispatch_group_enter(group);
    self.progress = monotonicSeconds();
    __weak StillcutPipe *owner = self;
    [_input requestMediaDataWhenReadyOnQueue:queue usingBlock:^{
        StillcutPipe *pipe = owner;
        if (!pipe || pipe.done) return;
        @autoreleasepool {
            @try {
                while (pipe.input.readyForMoreMediaData) {
                    int status;
                    @autoreleasepool { status = pipe.pull(); }
                    if (status <= 0) {
                        pipe.failed = status < 0;
                        [pipe.input markAsFinished];
                        pipe.done = YES;
                        dispatch_group_leave(group);
                        return;
                    }
                    pipe.progress = monotonicSeconds();
                }
            } @catch (NSException *exception) {
                pipe.failed = YES;
                pipe.done = YES;
                dispatch_group_leave(group);
            }
        }
    }];
}
@end

// These synchronous Objective-C metadata accessors refer only to completed
// local files and run on the capture worker. Their Swift counterparts moved
// to asynchronous loading. Keep the compatibility surface here.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"

static AVMutableComposition *cameraTimeline(const StillcutPart *parts, size_t count, double seconds) {
    AVMutableComposition *timeline = [AVMutableComposition composition];
    AVMutableCompositionTrack *track = [timeline addMutableTrackWithMediaType:AVMediaTypeVideo
        preferredTrackID:kCMPersistentTrackID_Invalid];
    CMTime cursor = kCMTimeZero;
    for (size_t i = 0; i < count; ++i) {
        @autoreleasepool {
            AVAsset *file = [AVURLAsset URLAssetWithURL:localFile(parts[i].camera) options:nil];
            AVAssetTrack *source = [file tracksWithMediaType:AVMediaTypeVideo].firstObject;
            if (!source || !isfinite(parts[i].seconds) || parts[i].seconds <= 0.) return nil;
            CMTimeRange range = source.timeRange;
            double actual = CMTimeGetSeconds(range.duration);
            // Small differences at stop are normal. A missing section or a
            // large timing discrepancy must never become a frozen face.
            if (!isfinite(actual) || actual <= 0. || fabs(actual - parts[i].seconds) > .45) return nil;
            CMTime length = CMTimeMakeWithSeconds(parts[i].seconds, 90000);
            range.duration = CMTimeMinimum(range.duration, length);
            if (![track insertTimeRange:range ofTrack:source atTime:cursor error:NULL]) return nil;
            cursor = CMTimeAdd(cursor, length);
        }
    }
    if (fabs(CMTimeGetSeconds(cursor) - seconds) > .2) return nil;
    return timeline;
}

static StillcutPipe *audioPipe(AVAsset *screen, AVAssetTrack *track, AVAssetWriter *writer) {
    // AVAssetReader includes trim attachments for AAC packet priming. Keep
    // all audio tracks separate and compressed, including mic + system.
    CMFormatDescriptionRef format = (__bridge CMFormatDescriptionRef)track.formatDescriptions.firstObject;
    if (!format) return nil;
    AVAssetReader *reader = [AVAssetReader assetReaderWithAsset:screen error:NULL];
    AVAssetReaderTrackOutput *samples = [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:track outputSettings:nil];
    samples.alwaysCopiesSampleData = NO;
    if (![reader canAddOutput:samples]) return nil;
    [reader addOutput:samples];
    if (![reader startReading]) return nil;
    AVAssetWriterInput *input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeAudio
        outputSettings:nil sourceFormatHint:format];
    if (![writer canAddInput:input]) return nil;
    [writer addInput:input];
    StillcutPipe *pipe = [StillcutPipe new];
    pipe.input = input;
    pipe.pull = ^int{
        CMSampleBufferRef packet = [samples copyNextSampleBuffer];
        if (!packet) return reader.status == AVAssetReaderStatusCompleted ? 0 : -1;
        BOOL ok = [input appendSampleBuffer:packet];
        CFRelease(packet);
        return ok ? 1 : -1;
    };
    return pipe;
}

@interface StillcutBlend : NSObject
@property(nonatomic, strong) StillcutFrames *screen;
@property(nonatomic, strong) StillcutFrames *face;
@property(nonatomic, strong) CIContext *context;
@property(nonatomic, strong) CIImage *mask;
@property(nonatomic, strong) AVAssetWriterInputPixelBufferAdaptor *pixels;
@property(nonatomic) double seconds;
@property(nonatomic) int fps;
@property(nonatomic) CGRect bubble;
@property(nonatomic) BOOL began;
@end

@implementation StillcutBlend
- (int)next {
    // Use real frame timestamps from both inputs. A talking head must keep
    // moving over a static desktop. Coalesce coincident updates and never
    // invent a stream of duplicates between sparse samples.
    double time = _began ? fmin(_screen.nextTime, _face.nextTime) : 0.;
    if (!isfinite(time) || time >= _seconds)
        return _began && !_screen.failed && !_face.failed && _seconds - _face.lastTime < .5 ? 0 : -1;
    if (time < 0.) return -1;
    double through = fmax(time + 1. / 90000., (floor(time * _fps + .5) + .5) / _fps);
    CVPixelBufferRef display = [_screen imageThrough:through];
    CVPixelBufferRef camera = [_face imageThrough:through];
    if (!display || !camera || time - _face.lastTime > .5) return -1;
    CIImage *shot = [CIImage imageWithCVPixelBuffer:display];
    CIImage *image = [CIImage imageWithCVPixelBuffer:camera];
    CGFloat scale = _bubble.size.width / MIN(image.extent.size.width, image.extent.size.height);
    CGAffineTransform fit = CGAffineTransformMake(scale, 0, 0, scale,
        CGRectGetMidX(_bubble) - CGRectGetMidX(image.extent) * scale,
        CGRectGetMidY(_bubble) - CGRectGetMidY(image.extent) * scale);
    CIImage *cropped = [[image imageByApplyingTransform:fit] imageByCroppingToRect:_bubble];
    CIImage *circle = [cropped imageByApplyingFilter:@"CISourceInCompositing"
        withInputParameters:@{ kCIInputBackgroundImageKey: _mask }];
    CIImage *frame = [[circle imageByCompositingOverImage:shot] imageByCroppingToRect:shot.extent];
    if (!frame || !_pixels.pixelBufferPool) return -1;
    CVPixelBufferRef buffer = NULL;
    if (CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, _pixels.pixelBufferPool, &buffer)
        != kCVReturnSuccess || !buffer) return -1;
    BOOL ok = NO;
    @try {
        CIRenderDestination *destination = [[CIRenderDestination alloc] initWithPixelBuffer:buffer];
        CIRenderTask *task = [_context startTaskToRender:frame toDestination:destination error:NULL];
        if (task && [task waitUntilCompletedAndReturnError:NULL]) {
            ok = [_pixels appendPixelBuffer:buffer withPresentationTime:CMTimeMakeWithSeconds(time, 90000)];
        }
    } @finally {
        CVPixelBufferRelease(buffer);
    }
    _began = YES;
    return ok ? 1 : -1;
}
@end


static StillcutPipe *videoPipe(AVAsset *screen, AVAsset *camera, AVAssetWriter *writer,
                               uint32_t fps, uint32_t side, uint32_t margin) {
    AVAssetTrack *track = [screen tracksWithMediaType:AVMediaTypeVideo].firstObject;
    AVAssetTrack *face = [camera tracksWithMediaType:AVMediaTypeVideo].firstObject;
    if (!track || !face) return nil;
    CGSize size = track.naturalSize;
    if (MIN(size.width, size.height) < side + 2 * margin ||
        MAX(size.width, size.height) > 3840 || MIN(size.width, size.height) > 2160) return nil;
    StillcutBlend *blend = [StillcutBlend new];
    blend.seconds = CMTimeGetSeconds(screen.duration);
    blend.fps = fps;
    blend.screen = [[StillcutFrames alloc] initWithAsset:screen track:track];
    blend.face = [[StillcutFrames alloc] initWithAsset:camera track:face];
    if (!blend.screen || !blend.face) return nil;
    // Core Image uses bottom-left coordinates. Build the soft edge once,
    // crop to just the circle and avoid caching a movie's intermediate frames.
    CGRect rect = CGRectMake(size.width - margin - side, margin, side, side);
    blend.bubble = rect;
    CIFilter *gradient = [CIFilter filterWithName:@"CIRadialGradient" withInputParameters:@{
        @"inputCenter": [CIVector vectorWithX:CGRectGetMidX(rect) Y:CGRectGetMidY(rect)],
        @"inputRadius0": @(side * .5 - 1.), @"inputRadius1": @(side * .5),
        @"inputColor0": [CIColor colorWithRed:1 green:1 blue:1 alpha:1],
        @"inputColor1": [CIColor colorWithRed:0 green:0 blue:0 alpha:0],
    }];
    blend.mask = [gradient.outputImage imageByCroppingToRect:rect];
    blend.context = [CIContext contextWithOptions:@{
        kCIContextCacheIntermediates: @NO,
        kCIContextPriorityRequestLow: @YES,
        kCIContextAllowLowPower: @YES,
    }];
    if (!blend.mask || !blend.context) return nil;

    double ceiling = fmin(36000000., size.width * size.height * (1.2 + .09 * fps));
    double target = track.estimatedDataRate > 0. ? track.estimatedDataRate * 1.15 + 900000. : ceiling;
    int bitrate = (int)fmax(1200000., fmin(target, ceiling));
    AVAssetWriterInput *input = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo
        outputSettings:h264Settings(size.width, size.height, fps, bitrate)];
    input.mediaTimeScale = 90000;
    if (![writer canAddInput:input]) return nil;
    [writer addInput:input];
    blend.pixels = [AVAssetWriterInputPixelBufferAdaptor assetWriterInputPixelBufferAdaptorWithAssetWriterInput:input
        sourcePixelBufferAttributes:@{
            (__bridge NSString *)kCVPixelBufferWidthKey: @(size.width),
            (__bridge NSString *)kCVPixelBufferHeightKey: @(size.height),
            (__bridge NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange),
            (__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{},
            (__bridge NSString *)kCVPixelBufferMetalCompatibilityKey: @YES,
        }];
    if (!blend.pixels) return nil;
    StillcutPipe *pipe = [StillcutPipe new];
    pipe.input = input;
    pipe.pull = ^int{ return [blend next]; };
    return pipe;
}

static bool compose(AVAsset *screen, AVAsset *camera, AVAssetWriter *writer,
                    uint32_t fps, uint32_t side, uint32_t margin) {
    StillcutPipe *video = videoPipe(screen, camera, writer, fps, side, margin);
    if (!video) return false;
    NSMutableArray<StillcutPipe *> *pipes = [NSMutableArray arrayWithObject:video];
    for (AVAssetTrack *track in [screen tracksWithMediaType:AVMediaTypeAudio]) {
        StillcutPipe *audio = audioPipe(screen, track, writer);
        if (!audio) return false;
        [pipes addObject:audio];
    }
    writer.shouldOptimizeForNetworkUse = YES;
    if (![writer startWriting]) return false;
    [writer startSessionAtSourceTime:kCMTimeZero];
    dispatch_group_t group = dispatch_group_create();
    for (StillcutPipe *pipe in pipes) [pipe start:group];
    // Longer recordings may take a while. Bound a stalled encoder rather
    // than imposing a wall-clock limit on a healthy 4K export.
    for (;;) {
        bool done = !dispatch_group_wait(group, dispatch_time(DISPATCH_TIME_NOW, NSEC_PER_SEC));
        if (writer.status != AVAssetWriterStatusWriting) return false;
        double latest = 0.;
        for (StillcutPipe *pipe in pipes) {
            if (pipe.failed) return false;
            latest = fmax(latest, pipe.progress);
        }
        if (done) break;
        if (monotonicSeconds() - latest > 30.) return false;
    }
    [writer endSessionAtSourceTime:screen.duration];
    return finishFile(writer);
}

bool stillcut_camera_render(const char *screen, const StillcutPart *parts, size_t count,
                            const char *output, uint32_t fps, uint32_t side, uint32_t margin) {
    @autoreleasepool {
        if (!count || fps < 1 || fps > 60 || side < 12 || side > 360 || margin > 64) return false;
        AVAssetWriter *writer = nil;
        @try {
            AVAsset *source = [AVURLAsset URLAssetWithURL:localFile(screen) options:nil];
            double seconds = CMTimeGetSeconds(source.duration);
            if (!isfinite(seconds) || seconds <= 0.) return false;
            AVMutableComposition *camera = cameraTimeline(parts, count, seconds);
            if (!camera) return false;
            writer = [[AVAssetWriter alloc] initWithURL:localFile(output) fileType:AVFileTypeMPEG4 error:NULL];
            if (!writer || !compose(source, camera, writer, fps, side, margin)) return false;
            AVAsset *result = [AVURLAsset URLAssetWithURL:localFile(output) options:nil];
            return [result tracksWithMediaType:AVMediaTypeVideo].count == 1 &&
                [result tracksWithMediaType:AVMediaTypeAudio].count == [source tracksWithMediaType:AVMediaTypeAudio].count &&
                fabs(CMTimeGetSeconds(result.duration) - seconds) < .2;
        } @catch (NSException *exception) {
            return false;
        } @finally {
            if (writer.status == AVAssetWriterStatusWriting) [writer cancelWriting];
        }
    }
}

#pragma clang diagnostic pop
