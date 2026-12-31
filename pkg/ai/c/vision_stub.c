// SPDX-License-Identifier: MIT
#include <stdint.h>
#include <stddef.h>
int32_t soret_ai_platform_available(void) { return 0; }
int32_t soret_ai_platform_mask(const uint8_t *rgb, size_t n, uint32_t w, uint32_t h,
                               float u, float v, uint8_t *out, size_t cap) {
    (void)rgb; (void)n; (void)w; (void)h; (void)u; (void)v; (void)out; (void)cap;
    return -1;
}
