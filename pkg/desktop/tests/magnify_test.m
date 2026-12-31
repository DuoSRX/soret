// clang -fobjc-arc -Wall -Wextra -Werror -framework AppKit magnify_test.m -o /tmp/magnify-test
#include "../mac/magnify_mac.m"
#include <assert.h>

int main(void) {
    NSRect bounds = NSMakeRect(3, 4, 1440, 900);
    NSPoint a = logicalPoint(NSMakePoint(403, 734), bounds, NO, 1);
    NSPoint b = logicalPoint(NSMakePoint(403, 174), bounds, YES, 1);
    assert(NSEqualPoints(a, b) && a.x == 400 && a.y == 170);
    assert(logicalPoint(NSMakePoint(3, 704), bounds, NO, 2).y == 100);
    float x, y, delta;
    assert(!soret_magnify_next(&x, &y, &delta));
    for (int i = 0; i < 3 * capacity; ++i) enqueue((Sample){i, -i, 0.25f, 1 + i % 2});
    for (int i = 2 * capacity; i < 3 * capacity; ++i) {
        assert(soret_magnify_next(&x, &y, &delta) == 1 + i % 2);
        assert(x == i && y == -i && delta == 0.25f);
    }
    enqueue((Sample){.kind = resetMagnify});
    assert(soret_magnify_next(&x, &y, &delta) == resetMagnify);
    enqueue((Sample){.kind = magnify});
    soret_magnify_close();
    assert(!soret_magnify_next(&x, &y, &delta));
}
