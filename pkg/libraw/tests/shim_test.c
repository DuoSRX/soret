// SPDX-License-Identifier: MIT
// Observe every attempted path, even on hosts where the first one exists.
#define _POSIX_C_SOURCE 200809L
#include <assert.h>
#include <dlfcn.h>
#include <string.h>

static unsigned attempts;
static void *observe_open(const char *path, int flags) {
    (void)flags;
#ifdef __APPLE__
    static const char *const expected[] = {
        "/opt/homebrew/lib/libraw_r.dylib", "/usr/local/lib/libraw_r.dylib",
        "/opt/homebrew/lib/libraw.dylib", "/usr/local/lib/libraw.dylib"
    };
    assert(attempts < 4 && !strcmp(path, expected[attempts]));
#else
    assert(!strncmp(path, "libraw", 6));
#endif
    ++attempts;
    return NULL;
}

#define dlopen observe_open
#include "../c/libraw_shim.c"

int main(void) {
    assert(!supported_abi(0x0014ff) && supported_abi(0x001500));
    assert(supported_abi(0x001603) && !supported_abi(0x001700));
    unsetenv("SORET_LIBRAW");
    setenv("SORET_LIBRAW_PATH", "", 1);
    load_library();
#ifdef __APPLE__
    assert(attempts == 4);
#else
    assert(attempts > 0);
#endif
    attempts = 0;
    setenv("SORET_LIBRAW_PATH", "./libraw.dylib", 1);
    load_library();
    assert(!attempts);

    // Two ORF strips with out-of-line LONG offsets and inline SHORT sizes.
    const uint8_t orf[] = {
        'I','I','R','O', 8,0,0,0, 2,0,
        17,1,4,0, 2,0,0,0, 38,0,0,0,
        23,1,3,0, 2,0,0,0, 2,0,2,0,
        0,0,0,0, 46,0,0,0, 48,0,0,0, 1,2,3,4
    };
    assert(sensor_fits(orf, sizeof(orf)));
    for (size_t n = 0; n < sizeof(orf); ++n) assert(!sensor_fits(orf, n));

    // RW2 format 4 uses tag 280 and interleaved 16 KiB pages. Some cameras
    // leave StripByteCounts at zero or report the unpacked size.
    uint8_t rw2[88+16384] = {
        'I','I','U',0, 24,0,0,0, [24] = 5,0,
        2,0,3,0, 1,0,0,0, 112,0,0,0,
        3,0,3,0, 1,0,0,0, 128,0,0,0,
        45,0,3,0, 1,0,0,0, 4,0,0,0,
        23,1,4,0, 1,0,0,0, 0,0,0,0,
        24,1,4,0, 1,0,0,0, 88,0,0,0
    };
    assert(sensor_fits(rw2, sizeof(rw2)));
    assert(!sensor_fits(rw2, sizeof(rw2)-1));
    rw2[71] = 112; // 112 * 128 * 2 bytes uncompressed
    assert(sensor_fits(rw2, sizeof(rw2)));
    assert(!sensor_fits(rw2, sizeof(rw2)-1));

    // Format 8 gives a compressed bit length for each stripe.
    const uint8_t rw8[180] = {
        'I','I','U',0, 24,0,0,0, [24] = 4,0,
        45,0,3,0, 1,0,0,0, 8,0,0,0,
        66,0,3,0, 1,0,0,0, 2,0,0,0,
        68,0,7,0, 50,0,0,0, 78,0,0,0,
        70,0,7,0, 50,0,0,0, 128,0,0,0,
        [78] = 2,0, 178,0,0,0, 179,0,0,0,
        [128] = 2,0, 8,0,0,0, 7,0,0,0
    };
    assert(sensor_fits(rw8, sizeof(rw8)));
    assert(!sensor_fits(rw8, sizeof(rw8)-1));
    return 0;
}
