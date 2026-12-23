// Only built into the isolated, unsigned debug bridge. This test panel is
// placed behind the desktop and cannot become key, change focus or take input.
#import <AppKit/AppKit.h>

static NSPanel *fixture;

uint32_t StillcutCreateTestPanel(void) {
    if ([NSThread isMainThread]) return 0;
    __block uint32_t identifier = 0;
    dispatch_sync(dispatch_get_main_queue(), ^{
        if (fixture) return;
        NSPanel *panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0, 0, 720, 480)
            styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
            backing:NSBackingStoreBuffered defer:NO];
        panel.floatingPanel = NO;
        panel.level = CGWindowLevelForKey(kCGDesktopWindowLevelKey) - 1;
        panel.collectionBehavior = NSWindowCollectionBehaviorStationary |
            NSWindowCollectionBehaviorIgnoresCycle | NSWindowCollectionBehaviorTransient;
        panel.backgroundColor = [NSColor colorWithSRGBRed:0.93 green:0.32 blue:0.12 alpha:1];
        panel.hasShadow = NO;
        panel.ignoresMouseEvents = YES;
        panel.releasedWhenClosed = NO;
        panel.excludedFromWindowsMenu = YES;
        [panel orderBack:nil];
        [panel displayIfNeeded];
        if (panel.windowNumber <= 0) {
            [panel close];
            return;
        }
        fixture = panel;
        identifier = (uint32_t)panel.windowNumber;
    });
    return identifier;
}

void StillcutCloseTestPanel(uint32_t identifier) {
    dispatch_sync(dispatch_get_main_queue(), ^{
        if (fixture && fixture.windowNumber == identifier) {
            [fixture orderOut:nil];
            [fixture close];
            fixture = nil;
        }
    });
}
