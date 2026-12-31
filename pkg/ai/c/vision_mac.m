// SPDX-License-Identifier: MIT
#import <Vision/Vision.h>
#import <CoreVideo/CoreVideo.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

int32_t soret_ai_platform_available(void) {
    const char *setting = getenv("SORET_AI");
    if (setting && !strcmp(setting, "0")) return 0;
    if (@available(macOS 14.4, *)) return 1;
    return 0;
}

// Both CVPixelBuffers use top-left origin, like Soret's oriented source UVs.
static NSUInteger instance_at(CVPixelBufferRef map, float u, float v) {
    if (!map || CVPixelBufferGetPixelFormatType(map) != kCVPixelFormatType_OneComponent8 ||
        CVPixelBufferLockBaseAddress(map, kCVPixelBufferLock_ReadOnly)) return 0;
    int w = (int)CVPixelBufferGetWidth(map), h = (int)CVPixelBufferGetHeight(map);
    int x = MIN(w-1, (int)(u*w)), y = MIN(h-1, (int)(v*h));
    const uint8_t *p = CVPixelBufferGetBaseAddress(map);
    size_t stride = CVPixelBufferGetBytesPerRow(map);
    int best = 17;
    NSUInteger label = 0;
    for (int j = MAX(0,y-4); j <= MIN(h-1,y+4); j++) {
        for (int i = MAX(0,x-4); i <= MIN(w-1,x+4); i++) {
            int d = (x-i)*(x-i)+(y-j)*(y-j);
            if (d < best && p[j*stride+i]) { best = d; label = p[j*stride+i]; }
        }
    }
    CVPixelBufferUnlockBaseAddress(map, kCVPixelBufferLock_ReadOnly);
    return label;
}

int32_t soret_ai_platform_mask(const uint8_t *rgb, size_t n, uint32_t w, uint32_t h,
                               float u, float v, uint8_t *out, size_t cap) {
    if (!soret_ai_platform_available() || !rgb || !out || !w || !h || w > 1024 || h > 1024 ||
        n != w*h*3 || cap != w*h || !(u == -1 || (u >= 0 && u <= 1 && v >= 0 && v <= 1))) return -1;
    if (@available(macOS 14.4, *)) {
        @autoreleasepool {
            CVPixelBufferRef src = NULL;
            if (CVPixelBufferCreate(NULL,w,h,kCVPixelFormatType_32BGRA,NULL,&src)) return -1;
            if (CVPixelBufferLockBaseAddress(src,0)) { CVPixelBufferRelease(src); return -1; }
            for (size_t y = 0; y < h; y++) {
                uint8_t *row = (uint8_t *)CVPixelBufferGetBaseAddress(src)+y*CVPixelBufferGetBytesPerRow(src);
                for (size_t x = 0; x < w; x++, rgb += 3, row += 4) {
                    row[0] = rgb[2]; row[1] = rgb[1]; row[2] = rgb[0]; row[3] = 255;
                }
            }
            CVPixelBufferUnlockBaseAddress(src,0);
            VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCVPixelBuffer:src options:@{}];
            CVPixelBufferRelease(src);
            VNGenerateForegroundInstanceMaskRequest *req = [VNGenerateForegroundInstanceMaskRequest new];
            if (![handler performRequests:@[req] error:NULL]) return -1;
            VNInstanceMaskObservation *obs = req.results.firstObject;
            NSIndexSet *instances = obs.allInstances;
            if (!instances.count) return -2;
            if (u >= 0) {
                NSUInteger label = instance_at(obs.instanceMask,u,v);
                if (!label || ![instances containsIndex:label]) return -2;
                instances = [NSIndexSet indexSetWithIndex:label];
            }
            CVPixelBufferRef mask = [obs generateScaledMaskForImageForInstances:instances
                                                           fromRequestHandler:handler error:NULL];
            if (!mask) return -1;
            int result = -1;
            OSType format = CVPixelBufferGetPixelFormatType(mask);
            if (CVPixelBufferGetWidth(mask) == w && CVPixelBufferGetHeight(mask) == h &&
                (format == kCVPixelFormatType_OneComponent8 || format == kCVPixelFormatType_OneComponent32Float) &&
                !CVPixelBufferLockBaseAddress(mask,kCVPixelBufferLock_ReadOnly)) {
                const uint8_t *p = CVPixelBufferGetBaseAddress(mask);
                for (size_t y = 0; y < h; y++) {
                    const uint8_t *row = p+y*CVPixelBufferGetBytesPerRow(mask);
                    if (format == kCVPixelFormatType_OneComponent8) memcpy(out+y*w,row,w);
                    else for (size_t x = 0; x < w; x++) {
                        float a = ((const float *)row)[x];
                        out[y*w+x] = (uint8_t)roundf(255*fminf(1,fmaxf(0,a)));
                    }
                }
                CVPixelBufferUnlockBaseAddress(mask,kCVPixelBufferLock_ReadOnly);
                result = 0;
            }
            CVPixelBufferRelease(mask);
            return result;
        }
    }
    return -1;
}
