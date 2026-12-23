// Only built into the isolated, unsigned debug bridge. This test panel is
// stays behind the user's desktop. The hosted runner can present its own
// panel, as the VM need not composite a window behind its desktop picture.
#import <AppKit/AppKit.h>

@interface StillcutTestSurface : NSView
@end
@implementation StillcutTestSurface
- (BOOL)isOpaque { return YES; }
- (void)drawRect:(NSRect)dirty {
    [[NSColor colorWithSRGBRed:0.93 green:0.32 blue:0.12 alpha:1] setFill];
    NSRectFill(dirty);
}
@end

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
        NSDictionary *env = NSProcessInfo.processInfo.environment;
        BOOL hosted = [env[@"GITHUB_ACTIONS"] isEqualToString:@"true"] &&
            [env[@"RUNNER_ENVIRONMENT"] isEqualToString:@"github-hosted"];
        panel.hidesOnDeactivate = NO;
        panel.level = hosted ? NSNormalWindowLevel : CGWindowLevelForKey(kCGDesktopWindowLevelKey) - 1;
        panel.collectionBehavior = NSWindowCollectionBehaviorStationary |
            NSWindowCollectionBehaviorIgnoresCycle | NSWindowCollectionBehaviorTransient;
        panel.backgroundColor = [NSColor colorWithSRGBRed:0.93 green:0.32 blue:0.12 alpha:1];
        panel.contentView = [[StillcutTestSurface alloc] initWithFrame:panel.contentView.bounds];
        panel.hasShadow = NO;
        panel.ignoresMouseEvents = YES;
        panel.releasedWhenClosed = NO;
        panel.excludedFromWindowsMenu = YES;
        if (hosted) {
            [panel center];
            [panel orderFront:nil];
        } else {
            [panel orderBack:nil];
        }
        [panel display];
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
