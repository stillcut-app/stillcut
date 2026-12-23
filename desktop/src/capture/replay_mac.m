// Copy the short final segment in decode order. A presentation-time edit
// alone can leave trailing reference frames in the MP4's underlying media.
// No camera, microphone, capture session or codec is opened here.
#import <AVFoundation/AVFoundation.h>
#import <dispatch/dispatch.h>
#include <math.h>
#include <stdbool.h>
#include <time.h>

// 1 = continue, 0 = prefix complete, -1 = fail the save. Stop at the first
// future reference frame, including any B-frames that depend on it. AAC
// packets have to end before the boundary, not just start before it.
static int copyPacket(AVAssetWriterInput *input, CMSampleBufferRef packet, bool audio,
                      CMTime limit, bool *wrote) {
    CMItemCount count = CMSampleBufferGetNumSamples(packet);
    if (count == 0) return 1; // reader timing marker
    CMItemIndex keep = 0;
    for (; keep < count; ++keep) {
        CMSampleTimingInfo timing;
        if (CMSampleBufferGetSampleTimingInfo(packet, keep, &timing) != 0 ||
            !CMTIME_IS_NUMERIC(timing.presentationTimeStamp)) return -1;
        if (CMTimeCompare(timing.presentationTimeStamp, limit) >= 0) break;
        if (audio) {
            if (!CMTIME_IS_NUMERIC(timing.duration) || timing.duration.value <= 0) return -1;
            if (CMTimeCompare(CMTimeAdd(timing.presentationTimeStamp, timing.duration), limit) > 0) break;
        }
    }
    if (keep == 0) return 0;
    CMSampleBufferRef prefix = NULL;
    if (keep < count && (CMSampleBufferCopySampleBufferForRange(kCFAllocatorDefault,
            packet, CFRangeMake(0, keep), &prefix) != 0 || !prefix)) return -1;
    BOOL ok = NO;
    @try {
        ok = [input appendSampleBuffer:prefix ? prefix : packet];
    } @finally {
        if (prefix) CFRelease(prefix);
    }
    if (!ok) return -1;
    *wrote = true;
    return keep == count;
}

// Synchronous track metadata is only read on the replay export worker, for
// a short local file whose recording delegate already confirmed closure.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static bool copyTracks(AVAsset *asset, AVAssetReader *reader, AVAssetWriter *writer, CMTime limit) {
    NSArray *video = [asset tracksWithMediaType:AVMediaTypeVideo];
    NSArray *audio = [asset tracksWithMediaType:AVMediaTypeAudio];
    if (video.count != 1 || audio.count > 2) return false;
    NSArray<AVAssetTrack *> *tracks = [video arrayByAddingObjectsFromArray:audio];
    NSMutableArray<AVAssetReaderTrackOutput *> *outputs = [NSMutableArray array];
    NSMutableArray<AVAssetWriterInput *> *inputs = [NSMutableArray array];
    for (AVAssetTrack *track in tracks) {
        CMFormatDescriptionRef hint = (__bridge CMFormatDescriptionRef)track.formatDescriptions.firstObject;
        if (!hint) return false;
        AVAssetReaderTrackOutput *samples =
            [AVAssetReaderTrackOutput assetReaderTrackOutputWithTrack:track outputSettings:nil];
        samples.alwaysCopiesSampleData = NO;
        AVAssetWriterInput *input = [AVAssetWriterInput assetWriterInputWithMediaType:track.mediaType
            outputSettings:nil sourceFormatHint:hint];
        if ([track.mediaType isEqual:AVMediaTypeVideo]) {
            // AVAssetWriter defaults to a 600 Hz video clock. Keep the
            // original media's ticks and display geometry, including HiDPI
            // dimensions and any rotation. Audio determines its own scale.
            input.mediaTimeScale = track.naturalTimeScale;
            input.naturalSize = track.naturalSize;
            input.transform = track.preferredTransform;
        }
        if (![reader canAddOutput:samples] || ![writer canAddInput:input]) return false;
        [reader addOutput:samples];
        [writer addInput:input];
        [outputs addObject:samples];
        [inputs addObject:input];
    }
    if (![reader startReading] || ![writer startWriting]) return false;
    [writer startSessionAtSourceTime:kCMTimeZero];
    bool finished[3] = {false}, wrote[3] = {false};
    NSUInteger pending = inputs.count;
    uint64_t deadline = clock_gettime_nsec_np(CLOCK_MONOTONIC) + 12 * NSEC_PER_SEC;
    while (pending) {
        if (writer.status != AVAssetWriterStatusWriting || reader.status == AVAssetReaderStatusFailed ||
            clock_gettime_nsec_np(CLOCK_MONOTONIC) > deadline) return false;
        bool advanced = false;
        for (NSUInteger i = 0; i < inputs.count; ++i) {
            if (finished[i] || !inputs[i].readyForMoreMediaData) continue;
            advanced = true;
            @autoreleasepool {
                CMSampleBufferRef packet = [outputs[i] copyNextSampleBuffer];
                int status = 0;
                if (packet) {
                    @try {
                        status = copyPacket(inputs[i], packet, i != 0, limit, &wrote[i]);
                    } @finally {
                        CFRelease(packet);
                    }
                }
                if (status < 0 || reader.status == AVAssetReaderStatusFailed) return false;
                if (status == 0) {
                    if (!wrote[i]) return false;
                    [inputs[i] markAsFinished];
                    finished[i] = true;
                    --pending;
                }
            }
        }
        if (!advanced) [NSThread sleepForTimeInterval:.002];
    }
    [writer endSessionAtSourceTime:limit];
    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    [writer finishWritingWithCompletionHandler:^{ dispatch_semaphore_signal(done); }];
    return dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 12 * NSEC_PER_SEC)) == 0
        && writer.status == AVAssetWriterStatusCompleted;
}

// Automatic asset insertion is allowed to create another video track for
// a segment with a different time base or format description. Build the
// replay with one persistent video track and one per original audio source.
bool stillcut_replay_insert(const void *timelineRef, const void *assetRef) {
    @autoreleasepool {
        @try {
            AVMutableComposition *timeline = (__bridge AVMutableComposition *)timelineRef;
            AVAsset *asset = (__bridge AVAsset *)assetRef;
            NSArray *video = [asset tracksWithMediaType:AVMediaTypeVideo];
            NSArray *audio = [asset tracksWithMediaType:AVMediaTypeAudio];
            if (video.count != 1 || audio.count > 2) return false;
            NSArray<AVAssetTrack *> *sources = [video arrayByAddingObjectsFromArray:audio];
            NSArray<AVMutableCompositionTrack *> *targets = [[timeline tracksWithMediaType:AVMediaTypeVideo]
                arrayByAddingObjectsFromArray:[timeline tracksWithMediaType:AVMediaTypeAudio]];
            BOOL first = targets.count == 0;
            if (!first && targets.count != sources.count) return false;
            CMTime base = first ? kCMTimeZero : timeline.duration;
            CMTimeRange clip = CMTimeRangeMake(kCMTimeZero, asset.duration);
            for (NSUInteger i = 0; i < sources.count; ++i) {
                AVAssetTrack *source = sources[i];
                AVMutableCompositionTrack *target = first
                    ? [timeline addMutableTrackWithMediaType:source.mediaType
                          preferredTrackID:kCMPersistentTrackID_Invalid] : targets[i];
                if (!target || ![target.mediaType isEqual:source.mediaType]) return false;
                if (first) {
                    target.naturalTimeScale = source.naturalTimeScale;
                    if (i == 0) target.preferredTransform = source.preferredTransform;
                } else if (i == 0 && !CGAffineTransformEqualToTransform(
                               target.preferredTransform, source.preferredTransform)) {
                    return false;
                }
                // Preserve positive per-track delays and AAC priming edits
                // instead of sliding each microphone track to the start.
                CMTimeRange span = CMTimeRangeGetIntersection(clip, source.timeRange);
                if (!CMTIMERANGE_IS_VALID(span) || CMTIMERANGE_IS_EMPTY(span)) return false;
                if (![target insertTimeRange:span ofTrack:source
                        atTime:CMTimeAdd(base, span.start) error:NULL]) return false;
            }
            return true;
        } @catch (NSException *exception) {
            return false;
        }
    }
}

bool stillcut_replay_tracks_match(const void *timelineRef, const void *assetRef) {
    @autoreleasepool {
        @try {
            AVAsset *timeline = (__bridge AVAsset *)timelineRef;
            AVAsset *result = (__bridge AVAsset *)assetRef;
            NSArray *video = [result tracksWithMediaType:AVMediaTypeVideo];
            AVAssetTrack *track = video.firstObject;
            AVAssetTrack *expected = [timeline tracksWithMediaType:AVMediaTypeVideo].firstObject;
            if (video.count != 1 || !expected) return false;
            double actualEnd = CMTimeGetSeconds(CMTimeRangeGetEnd(track.timeRange));
            double expectedEnd = CMTimeGetSeconds(CMTimeRangeGetEnd(expected.timeRange));
            return fabs(actualEnd - expectedEnd) <= .15 &&
                CGAffineTransformEqualToTransform(track.preferredTransform, expected.preferredTransform) &&
                [result tracksWithMediaType:AVMediaTypeAudio].count ==
                    [timeline tracksWithMediaType:AVMediaTypeAudio].count;
        } @catch (NSException *exception) {
            return false;
        }
    }
}
#pragma clang diagnostic pop

bool stillcut_replay_prefix(const char *source, const char *destination, double seconds) {
    @autoreleasepool {
        AVAssetReader *reader = nil;
        AVAssetWriter *writer = nil;
        @try {
            NSURL *url = [NSURL fileURLWithFileSystemRepresentation:source isDirectory:NO relativeToURL:nil];
            NSURL *output = [NSURL fileURLWithFileSystemRepresentation:destination isDirectory:NO relativeToURL:nil];
            AVAsset *asset = [AVURLAsset URLAssetWithURL:url options:nil];
            reader = [AVAssetReader assetReaderWithAsset:asset error:NULL];
            writer = [AVAssetWriter assetWriterWithURL:output fileType:AVFileTypeMPEG4 error:NULL];
            return reader && writer && copyTracks(asset, reader, writer, CMTimeMakeWithSeconds(seconds, 90000));
        } @catch (NSException *exception) {
            return false;
        } @finally {
            if (reader.status == AVAssetReaderStatusReading) [reader cancelReading];
            if (writer.status == AVAssetWriterStatusWriting) [writer cancelWriting];
        }
    }
}
