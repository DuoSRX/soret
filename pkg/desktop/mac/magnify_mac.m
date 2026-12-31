#import <AppKit/AppKit.h>
#include <pthread.h>

enum { magnify = 1, smartMagnify = 2, resetMagnify = 3 };
typedef struct { float x, y, delta; int32_t kind; } Sample;
enum { capacity = 64 };
static Sample queue[capacity];
static size_t first, count;
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static id monitor;
static NSRect canvas;
static CGFloat uiScale;

static void enqueue(Sample sample) {
    pthread_mutex_lock(&lock);
    if (count == capacity) {
        first = (first + 1) % capacity;
        --count;
    }
    queue[(first + count++) % capacity] = sample;
    pthread_mutex_unlock(&lock);
}

int32_t soret_magnify_next(float *x, float *y, float *delta) {
    pthread_mutex_lock(&lock);
    if (!count) {
        pthread_mutex_unlock(&lock);
        return 0;
    }
    Sample sample = queue[first];
    first = (first + 1) % capacity;
    --count;
    pthread_mutex_unlock(&lock);
    *x = sample.x;
    *y = sample.y;
    *delta = sample.delta;
    return sample.kind;
}

// Blood's flipped Metal view fills its unflipped content view. Mirror
// convertPoint:fromView:nil and the host's 1/16 logical point quantization.
static NSPoint logicalPoint(NSPoint p, NSRect bounds, BOOL flipped, CGFloat scale) {
    CGFloat x = p.x - NSMinX(bounds);
    CGFloat y = flipped ? p.y - NSMinY(bounds) : NSMaxY(bounds) - p.y;
    return NSMakePoint(round(x * 16 / scale) / 16, round(y * 16 / scale) / 16);
}

// AppKit calls and the canvas snapshot are confined to the window thread.
void soret_magnify_canvas(float x, float y, float width, float height, float scale) {
    canvas = NSMakeRect(x, y, width, height);
    uiScale = scale > 0 ? scale : 1;
    if (monitor || NSIsEmptyRect(canvas)) return;
    monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskMagnify | NSEventMaskSmartMagnify
        handler:^NSEvent *(NSEvent *event) {
            BOOL smart = event.type == NSEventTypeSmartMagnify;
            // Boundary events can have zero delta or arrive outside the canvas.
            if (!smart && (event.phase & (NSEventPhaseBegan | NSEventPhaseCancelled | NSEventPhaseEnded))) {
                enqueue((Sample){.kind = resetMagnify});
                if (event.phase & (NSEventPhaseCancelled | NSEventPhaseEnded)) return event;
            }
            NSWindow *window = event.window;
            if (!window || window != NSApp.keyWindow || window.attachedSheet) return event;
            NSView *view = window.contentView;
            NSPoint local = [view convertPoint:event.locationInWindow fromView:nil];
            NSPoint pt = logicalPoint(local, view.bounds, view.isFlipped, uiScale);
            if (!NSPointInRect(pt, canvas)) return event;
            CGFloat delta = smart ? 0 : event.magnification;
            if (!smart && (!isfinite(delta) || delta == 0)) return event;
            enqueue((Sample){pt.x, pt.y, delta, smart ? smartMagnify : magnify});
            return nil;
        }];
}

void soret_magnify_close(void) {
    if (monitor) [NSEvent removeMonitor:monitor];
    monitor = nil;
    pthread_mutex_lock(&lock);
    first = count = 0;
    pthread_mutex_unlock(&lock);
}

void soret_magnify_hand(int32_t kind) {
    NSCursor *cursor = kind == 1 ? NSCursor.openHandCursor :
        kind == 2 ? NSCursor.closedHandCursor : NSCursor.pointingHandCursor;
    [cursor set];
}
