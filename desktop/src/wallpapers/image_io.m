#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#include <string.h>

// All inputs are selected from the native stock catalogue. This function
// never resolves a URL from a webview or writes temporary pictures to disk.
size_t StillcutWallpaper(const char *path, uint32_t edge,
                         uint8_t *out, size_t capacity) {
    @autoreleasepool {
        if (!path || !out || !capacity || !edge || edge > 2560) return 0;
        NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path
                                                   isDirectory:NO
                                                 relativeToURL:nil];
        if (!url) return 0;
        CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, NULL);
        if (!source) return 0;
        NSDictionary *options = @{
            (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
            (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @YES,
            (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES,
            (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(edge),
        };
        CGImageRef frame = CGImageSourceCreateThumbnailAtIndex(
            source, 0, (__bridge CFDictionaryRef)options);
        CFRelease(source);
        if (!frame) return 0;

        size_t length = 0;
        for (NSNumber *quality in @[@0.87, @0.76, @0.64]) {
            NSMutableData *data = [NSMutableData data];
            CGImageDestinationRef dest = CGImageDestinationCreateWithData(
                (__bridge CFMutableDataRef)data, CFSTR("public.jpeg"), 1, NULL);
            if (!dest) break;
            NSDictionary *params = @{
                (__bridge NSString *)kCGImageDestinationLossyCompressionQuality: quality,
            };
            CGImageDestinationAddImage(dest, frame, (__bridge CFDictionaryRef)params);
            bool ok = CGImageDestinationFinalize(dest);
            CFRelease(dest);
            if (!ok) break;
            if (data.length && data.length <= capacity) {
                length = data.length;
                memcpy(out, data.bytes, length);
                break;
            }
        }
        CGImageRelease(frame);
        return length;
    }
}
