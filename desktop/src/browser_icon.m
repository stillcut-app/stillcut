#import <AppKit/AppKit.h>

// Resolve application icons through the system. Never launch, activate or
// communicate with a browser, or inspect a tab, history or profile.
size_t stillcut_browser_icon(size_t index, unsigned char *out, size_t capacity) {
    @autoreleasepool {
        NSArray<NSString *> *names = @[
            @"Brave Browser", @"Tor Browser", @"Helium", @"Google Chrome",
            @"Safari", @"Microsoft Edge", @"Arc", @"Dia"
        ];
        if (index >= names.count || !out) return 0;
        NSString *path = [NSString stringWithFormat:@"/Applications/%@.app", names[index]];
        if (![[NSFileManager defaultManager] fileExistsAtPath:path]) return 0;
        NSImage *icon = [[NSWorkspace sharedWorkspace] iconForFile:path];
        if (!icon) return 0;
        NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL
            pixelsWide:96 pixelsHigh:96 bitsPerSample:8 samplesPerPixel:4 hasAlpha:YES
            isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        NSGraphicsContext *context = [NSGraphicsContext graphicsContextWithBitmapImageRep:bitmap];
        if (!context) return 0;
        [NSGraphicsContext saveGraphicsState];
        @try {
            NSGraphicsContext.currentContext = context;
            [icon drawInRect:NSMakeRect(0,0,96,96) fromRect:NSZeroRect
                operation:NSCompositingOperationCopy fraction:1.0];
        } @finally {
            [NSGraphicsContext restoreGraphicsState];
        }
        NSData *bytes = [bitmap representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (!bytes || bytes.length > capacity) return 0;
        memcpy(out, bytes.bytes, bytes.length);
        return bytes.length;
    }
}
