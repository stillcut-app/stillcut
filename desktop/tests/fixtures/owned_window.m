// Only built into the isolated, unsigned debug bridge. This test panel
// stays behind the user's desktop. The hosted runner can present its own
// panel, as the VM need not composite a window behind its desktop picture.
#import <AppKit/AppKit.h>

@interface StillcutTestSurface : NSView
@property(nonatomic) uint32_t step;
@end
@implementation StillcutTestSurface
- (BOOL)isOpaque { return YES; }
- (void)drawRect:(NSRect)dirty {
    NSColor *color = [NSColor colorWithSRGBRed:0.93 green:0.32 blue:0.12 alpha:1];
    if (self.step >= 28) {
        color = [NSColor colorWithSRGBRed:0.14 green:0.30 blue:0.94 alpha:1];
    } else if (self.step >= 14) {
        color = [NSColor colorWithSRGBRed:0.08 green:0.82 blue:0.61 alpha:1];
    }
    [color setFill];
    NSRectFill(dirty);
    if (!self.step) return;
    // The movie verifier checks both the ordered fields and real movement
    // within them. Keep the centre clear for the still's colour check.
    CGFloat width = NSWidth(self.bounds);
    [NSColor.whiteColor setFill];
    NSRectFill(NSMakeRect(width * (0.04 + (self.step % 14) * 0.024), 0,
                          width * 0.07, NSHeight(self.bounds)));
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

uint32_t StillcutPaintTestPanel(uint32_t identifier, uint32_t step) {
    if ([NSThread isMainThread] || step >= 42) return 0;
    __block uint32_t painted = 0;
    dispatch_sync(dispatch_get_main_queue(), ^{
        if (!fixture || fixture.windowNumber != identifier ||
            ![fixture.contentView isKindOfClass:StillcutTestSurface.class]) return;
        StillcutTestSurface *surface = (StillcutTestSurface *)fixture.contentView;
        surface.step = step;
        [surface setNeedsDisplay:YES];
        [fixture display];
        painted = 1;
    });
    return painted;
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
