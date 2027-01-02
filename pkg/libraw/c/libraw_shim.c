// SPDX-License-Identifier: MIT
// Runtime-only binding. The decoder object is opaque across every ABI.
#ifndef _WIN32
#define _POSIX_C_SOURCE 200809L
#else
#define WIN32_LEAN_AND_MEAN
#define _CRT_SECURE_NO_WARNINGS
#include <windows.h>
#endif
#include <math.h>
#include <stdint.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifndef _WIN32
#include <dlfcn.h>
#include <pthread.h>
#include <strings.h>
#endif

typedef struct Decoder Decoder;
typedef struct {
    int32_t type;
    uint16_t height, width, colors, bits;
    uint32_t data_size;
    unsigned char data[];
} Image;

// Accessor prefixes shared by LibRaw 0.21 and 0.22.
typedef struct {
    char guard[4], make[64], model[64], software[64], normalized_make[64], normalized_model[64];
    unsigned maker_index, raw_count, dng_version, is_foveon;
    int colors;
} Camera;
typedef struct { float iso, shutter, aperture, focal; time_t timestamp; } Exposure;
typedef struct { float range[5]; char make[128], model[128]; } Lens;

// Soret-owned value passed to Blood, never a view into LibRaw storage.
typedef struct {
    float iso, shutter, aperture, focal;
    uint32_t jpeg_size;
    char make[64], model[64], lens[128], date[20];
} Metadata;

typedef struct {
    int (*versionNumber)(void);
    const char *(*version)(void);
    Decoder *(*init)(unsigned);
    int (*open_buffer)(Decoder *, const void *, size_t);
    int (*adjust_sizes_info_only)(Decoder *);
    int (*get_iwidth)(Decoder *);
    int (*get_iheight)(Decoder *);
    int (*get_raw_width)(Decoder *);
    int (*get_raw_height)(Decoder *);
    float (*get_cam_mul)(Decoder *, int);
    float (*get_pre_mul)(Decoder *, int);
    void (*set_user_mul)(Decoder *, int, float);
    void (*set_adjust_maximum_thr)(Decoder *, float);
    // The callback's file offset widened in 0.22.
    void (*set_error21)(Decoder *, void (*)(void *, const char *, int), void *);
    void (*set_error22)(Decoder *, void (*)(void *, const char *, long long), void *);
    void (*set_output_bps)(Decoder *, int);
    void (*set_output_color)(Decoder *, int);
    void (*set_gamma)(Decoder *, int, float);
    void (*set_no_auto_bright)(Decoder *, int);
    void (*set_bright)(Decoder *, float);
    void (*set_highlight)(Decoder *, int);
    void (*set_demosaic)(Decoder *, int);
    int (*unpack)(Decoder *);
    int (*unpack_thumb)(Decoder *);
    int (*dcraw_process)(Decoder *);
    Image *(*dcraw_make_mem_image)(Decoder *, int *);
    Image *(*dcraw_make_mem_thumb)(Decoder *, int *);
    void (*dcraw_clear_mem)(Image *);
    void (*close)(Decoder *);
    Camera *(*get_iparams)(Decoder *);
    Exposure *(*get_imgother)(Decoder *);
    Lens *(*get_lensinfo)(Decoder *);
} Api;

static Api api;
static int parallel;
static char version[128];

#ifdef _WIN32
typedef HMODULE Module;
static INIT_ONCE once = INIT_ONCE_STATIC_INIT;
static SRWLOCK mutex = SRWLOCK_INIT;
static void enter(void) { if (!parallel) AcquireSRWLockExclusive(&mutex); }
static void leave(void) { if (!parallel) ReleaseSRWLockExclusive(&mutex); }
#define same _stricmp
#define symbol GetProcAddress
#define unload FreeLibrary
typedef FARPROC Symbol;
#else
typedef void *Module;
static pthread_once_t once = PTHREAD_ONCE_INIT;
static pthread_mutex_t mutex = PTHREAD_MUTEX_INITIALIZER;
static void enter(void) { if (!parallel) pthread_mutex_lock(&mutex); }
static void leave(void) { if (!parallel) pthread_mutex_unlock(&mutex); }
#define same strcasecmp
#define symbol dlsym
#define unload dlclose
typedef void *Symbol;
#endif

static size_t copy_text(char *to, const char *from, size_t size) {
    size_t n = 0;
    while (n + 1 < size && from[n]) { to[n] = from[n]; ++n; }
    to[n] = 0;
    return n;
}

static int supported_abi(int abi) {
    return abi >= 0x001500 && abi < 0x001700;
}

static int bind_library(Module module, int reentrant) {
    if (!module) return 0;
    Api candidate = {0};
    // Copy the symbol representation without type-punning function pointers.
#define LOAD_AS(name, exported) do { \
    Symbol address = symbol(module, "libraw_" #exported); \
    if (!address) goto invalid; \
    memcpy(&candidate.name, &address, sizeof(candidate.name)); \
} while (0)
#define LOAD(name) LOAD_AS(name, name)
    LOAD(versionNumber);
    int abi = candidate.versionNumber();
    if (!supported_abi(abi)) goto invalid;
    if (abi < 0x001600) LOAD_AS(set_error21, set_dataerror_handler);
    else LOAD_AS(set_error22, set_dataerror_handler);
    LOAD(version); LOAD(init); LOAD(open_buffer); LOAD(adjust_sizes_info_only);
    LOAD(get_iwidth); LOAD(get_iheight); LOAD(get_cam_mul); LOAD(set_user_mul);
    LOAD(get_raw_width); LOAD(get_raw_height); LOAD(get_pre_mul); LOAD(set_adjust_maximum_thr);
    LOAD(set_output_bps); LOAD(set_output_color); LOAD(set_gamma);
    LOAD(set_no_auto_bright); LOAD(set_bright); LOAD(set_highlight); LOAD(set_demosaic);
    LOAD(unpack); LOAD(unpack_thumb); LOAD(dcraw_process);
    LOAD(dcraw_make_mem_image); LOAD(dcraw_make_mem_thumb); LOAD(dcraw_clear_mem);
    LOAD(close); LOAD(get_iparams); LOAD(get_imgother); LOAD(get_lensinfo);
#undef LOAD
#undef LOAD_AS
    const char *name = candidate.version();
    if (!name || !copy_text(version, name, sizeof(version))) goto invalid;
    api = candidate;
    parallel = reentrant;
    return 1; // Keep the successfully loaded module for the life of the process.
invalid:
    unload(module);
    return 0;
}

static void load_library(void) {
    const char *enabled = getenv("SORET_LIBRAW");
    if (enabled && (!same(enabled, "0") || !same(enabled, "off") || !same(enabled, "false"))) return;
    const char *path = getenv("SORET_LIBRAW_PATH");
    if (path && !*path) path = NULL;
#ifdef _WIN32
    if (path) {
        wchar_t *wide = malloc(32768 * sizeof(*wide));
        if (!wide) return;
        if (!MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wide, 32768)) { free(wide); return; }
        int drive = (wide[0] >= L'A' && wide[0] <= L'Z') || (wide[0] >= L'a' && wide[0] <= L'z');
        if (!(drive && wide[1] == L':' && (wide[2] == L'\\' || wide[2] == L'/')) &&
            !(wide[0] == L'\\' && wide[1] == L'\\')) { free(wide); return; }
        for (wchar_t *p = wide; *p; ++p) if (*p == L'/') *p = L'\\';
        bind_library(LoadLibraryExW(wide, NULL, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR |
                                     LOAD_LIBRARY_SEARCH_DEFAULT_DIRS), 0);
        free(wide);
        return;
    }
    static const wchar_t *const names[] = {L"raw_r.dll", L"libraw_r.dll", L"raw.dll", L"libraw.dll"};
    for (size_t i = 0; i < sizeof(names) / sizeof(*names); ++i)
        if (bind_library(LoadLibraryExW(names[i], NULL, LOAD_LIBRARY_SEARCH_APPLICATION_DIR |
                                        LOAD_LIBRARY_SEARCH_SYSTEM32), i < 2)) return;
#else
    if (path) {
        if (path[0] == '/') bind_library(dlopen(path, RTLD_LAZY | RTLD_LOCAL), 0);
        return;
    }
    static const char *const names[] = {
#ifdef __APPLE__
        "/opt/homebrew/lib/libraw_r.dylib", "/usr/local/lib/libraw_r.dylib",
        "/opt/homebrew/lib/libraw.dylib", "/usr/local/lib/libraw.dylib"
#else
        "libraw_r.so.25", "libraw_r.so.23", "libraw_r.so",
        "libraw.so.25", "libraw.so.23", "libraw.so"
#endif
    };
    for (size_t i = 0; i < sizeof(names) / sizeof(*names); ++i)
        if (bind_library(dlopen(names[i], RTLD_LAZY | RTLD_LOCAL), i < sizeof(names) / sizeof(*names) / 2)) return;
#endif
}

#ifdef _WIN32
static BOOL CALLBACK initialize(PINIT_ONCE init, PVOID param, PVOID *context) {
    (void)init; (void)param; (void)context;
    load_library();
    return TRUE;
}
static int available(void) { return InitOnceExecuteOnce(&once, initialize, NULL, NULL) && api.init; }
#else
static int available(void) { return !pthread_once(&once, load_library) && api.init; }
#endif

uint64_t soret_libraw_version(uint8_t *out, size_t size) {
    return available() && size ? copy_text((char *)out, version, size) : 0;
}

// LibRaw can zero-fill a short ORF or RW2 sensor read without reporting a
// data error. Check the sensor directory before allocating or unpacking.
static uint32_t u16(const uint8_t *p, int le) {
    return le ? p[0] | p[1] << 8 : p[1] | p[0] << 8;
}

static uint32_t u32(const uint8_t *p, int le) {
    return le ? u16(p, le) | u16(p+2, le) << 16 : u16(p+2, le) | u16(p, le) << 16;
}

typedef struct { const uint8_t *values; uint32_t count, step; } Strips;

static int strip_table(Strips *table, const uint8_t *data, size_t len, const uint8_t *entry, int le) {
    uint32_t type = u16(entry+2, le);
    if (type != 3 && type != 4) return 0;
    table->step = type == 3 ? 2 : 4;
    table->count = u32(entry+4, le);
    uint64_t size = (uint64_t)table->step * table->count;
    if (!size || size > len) return 0;
    table->values = entry+8;
    if (size > 4) {
        uint32_t offset = u32(entry+8, le);
        if (offset > len - size) return 0;
        table->values = data + offset;
    }
    return 1;
}

static uint32_t strip_value(Strips table, uint32_t i, int le) {
    const uint8_t *p = table.values + (size_t)i * table.step;
    return table.step == 2 ? u16(p, le) : u32(p, le);
}

static int subifd_strips_fit(const uint8_t *data, size_t len, uint32_t ifd, int le) {
    if (ifd > len - 2) return 0;
    uint32_t n = u16(data + ifd, le);
    if (n > (len - ifd - 2) / 12) return 0;
    Strips offsets = {0}, sizes = {0};
    for (uint32_t i = 0; i < n; ++i) {
        const uint8_t *entry = data + ifd + 2 + 12 * i;
        uint32_t tag = u16(entry, le);
        if (tag == 273 && !strip_table(&offsets, data, len, entry, le)) return 0;
        if (tag == 279 && !strip_table(&sizes, data, len, entry, le)) return 0;
    }
    if (!offsets.count || !sizes.count) return 1;
    if (offsets.count != sizes.count) return 0;
    for (uint32_t i = 0; i < offsets.count; ++i) {
        uint32_t off = strip_value(offsets, i, le), size = strip_value(sizes, i, le);
        if (size && (off > len || size > len - off)) return 0;
    }
    return 1;
}

static int sensor_fits(const uint8_t *data, size_t len) {
    if (len < 8) return 0;
    int tiff = !memcmp(data, "II*\0", 4) || !memcmp(data, "MM\0*", 4);
    if (tiff) {
        int le = data[0] == 'I';
        uint32_t ifd = u32(data + 4, le);
        if (ifd > len - 2) return 0;
        uint32_t n = u16(data + ifd, le);
        if (n > (len - ifd - 2) / 12) return 0;
        for (uint32_t i = 0; i < n; ++i) {
            const uint8_t *entry = data + ifd + 2 + 12 * i;
            uint32_t tag = u16(entry, le), type = u16(entry + 2, le);
            if (tag != 330 || (type != 4 && type != 13)) continue;
            uint32_t count = u32(entry + 4, le);
            if (!count || count > 32) continue;
            const uint8_t *table = entry + 8;
            if (count > 1) {
                uint32_t off = u32(entry + 8, le);
                if ((uint64_t)count * 4 > len || off > len - (size_t)count * 4) return 0;
                table = data + off;
            }
            for (uint32_t j = 0; j < count; ++j) {
                uint32_t child = u32(table + 4 * j, le);
                if (child && !subifd_strips_fit(data, len, child, le)) return 0;
            }
        }
        return 1;
    }
    int rw2 = !memcmp(data, "IIU\0", 4);
    if (!rw2 && memcmp(data, "IIRO", 4) && memcmp(data, "IIRS", 4) && memcmp(data, "MMOR", 4)) return 1;
    int le = data[0] == 'I';
    uint32_t ifd = u32(data+4, le);
    if (ifd > len-2) return 0;
    uint32_t n = u16(data+ifd, le);
    if (n > (len-ifd-2)/12) return 0;
    Strips offsets = {0}, sizes = {0};
    uint32_t start = 0, w = 0, h = 0, bits = 0, encoding = 0;
    uint32_t stripes = 0, stripe_offsets = 0, stripe_bits = 0;
    for (uint32_t i = 0; i < n; ++i) {
        const uint8_t *entry = data + ifd + 2 + 12*i;
        uint32_t tag = u16(entry, le);
        if (tag == 273 && !strip_table(&offsets, data, len, entry, le)) return 0;
        if (tag == 279 && !strip_table(&sizes, data, len, entry, le)) return 0;
        if (!rw2) continue;
        if (tag == 2) w = u16(entry+8, le);
        if (tag == 3) h = u16(entry+8, le);
        if (tag == 10) bits = u16(entry+8, le);
        if (tag == 45) encoding = u16(entry+8, le);
        if (tag == 66) stripes = u16(entry+8, le);
        if (tag == 68) stripe_offsets = u32(entry+8, le);
        if (tag == 70) stripe_bits = u32(entry+8, le);
        if (tag == 280) start = u32(entry+8, le);
    }
    if (encoding == 8) {
        // RW2 format 8 stores counted tables of offsets and bit lengths.
        if (!stripes || stripes > 5 || !stripe_offsets || !stripe_bits) return 0;
        uint32_t table_size = 2 + 4 * stripes;
        if (stripe_offsets > len || table_size > len - stripe_offsets ||
            stripe_bits > len || table_size > len - stripe_bits) return 0;
        const uint8_t *starts = data + stripe_offsets, *lengths = data + stripe_bits;
        if (u16(starts, le) < stripes || u16(lengths, le) < stripes) return 0;
        for (uint32_t i = 0; i < stripes; ++i) {
            uint32_t off = u32(starts + 2 + 4*i, le);
            uint64_t size = (u32(lengths + 2 + 4*i, le) + 7ull) / 8;
            if (!off || !size || off > len || size > len - off) return 0;
        }
        return 1;
    }
    if (start) {
        // Panasonic replaces StripOffsets with tag 280. StripByteCounts
        // can be zero or refer to the *uncompressed* 16-bit buffer.
        if (start >= len || !w || !h) return 0;
        uint64_t bytes = sizes.count ? strip_value(sizes, 0, le) : 0;
        if (bytes == (uint64_t)w * h * 2) bytes = 0;
        if (bytes > len - start) return 0;
        if (encoding < 4 || encoding > 7) return bytes > 0;
        unsigned block = 14;
        if (encoding == 6) block = bits == 12 ? 14 : 11;
        else if (encoding == 5 || encoding == 7) block = bits == 12 ? 10 : 9;
        uint64_t packed = (uint64_t)((w + block - 1) / block) * 16 * h;
        // Formats 4 and 5 interleave both halves of each 16 KiB page.
        if (encoding <= 5) packed = (packed + 16383) / 16384 * 16384;
        return packed && packed <= len - start;
    }
    if (!offsets.count || offsets.count != sizes.count) return 0;
    for (uint32_t i = 0; i < offsets.count; ++i) {
        uint32_t off = strip_value(offsets, i, le), size = strip_value(sizes, i, le);
        if (!off || !size || off > len || size > len - off) return 0;
    }
    return 1;
}

// adjust_sizes_info_only advances the processing state past unpack and may
// mutate Fuji geometry. Probe on a disposable handle, then reopen the same
// immutable slice for the actual decode. No borrowed pointer escapes a call.
int32_t soret_libraw_probe(const uint8_t *data, size_t len, uint64_t limit, uint32_t *width, uint32_t *height) {
    if (!available()) return -1;
    if (!sensor_fits(data, len)) return -2;
    int status = -2;
    enter();
    Decoder *d = api.init(0);
    if (d && !api.open_buffer(d, data, len)) {
        // Cover the uncropped sensor (including masked borders), initial
        // raster and orientation/aspect-adjusted output before unpacking.
        int rw = api.get_raw_width(d), rh = api.get_raw_height(d);
        int w = api.get_iwidth(d), h = api.get_iheight(d);
        if ((rw > 0 && rh > 0 && (uint64_t)rw * rh > limit) ||
            (w > 0 && h > 0 && (uint64_t)w * h > limit)) status = -3;
        else if (!api.adjust_sizes_info_only(d)) {
            w = api.get_iwidth(d);
            h = api.get_iheight(d);
            if (w > 0 && h > 0) {
                if ((uint64_t)w * h > limit) status = -3;
                else { *width = (uint32_t)w; *height = (uint32_t)h; status = 0; }
            }
        }
    }
    if (d) api.close(d);
    leave();
    return status;
}

static void metadata(Decoder *d, Metadata *out) {
    const Camera *camera = api.get_iparams(d);
    const Lens *lens = api.get_lensinfo(d);
    const Exposure *exp = api.get_imgother(d);
    if (camera && !memcmp(camera->guard, "\0\0\0\0", 4)) {
        copy_text(out->make, camera->make, sizeof(out->make));
        copy_text(out->model, camera->model, sizeof(out->model));
    }
    if (lens) copy_text(out->lens, lens->model, sizeof(out->lens));
    if (!exp) return;
    out->iso = exp->iso;
    out->shutter = exp->shutter;
    out->aperture = exp->aperture;
    out->focal = exp->focal;
    if (exp->timestamp > 0) {
        struct tm date;
#ifdef _WIN32
        if (!localtime_s(&date, &exp->timestamp))
#else
        if (localtime_r(&exp->timestamp, &date))
#endif
            strftime(out->date, sizeof(out->date), "%Y:%m:%d %H:%M:%S", &date);
    }
}

static float gains(Decoder *d, float (*get)(Decoder *, int), float m[4]) {
    for (int i = 0; i < 4; ++i) m[i] = get(d, i);
    for (int i = 0; i < 3; ++i) if (!isfinite(m[i]) || m[i] <= 0) return 0;
    if (!isfinite(m[3]) || m[3] <= 0) m[3] = m[1];
    float low = m[0], high = m[0];
    for (int i = 1; i < 4; ++i) {
        if (m[i] > high) high = m[i];
        if (i < 3 && m[i] < low) low = m[i];
    }
    return high / low <= 65535.0f ? high / low : 0;
}

static float configure(Decoder *d) {
    api.set_output_bps(d, 16);
    api.set_output_color(d, 4); // ProPhoto RGB, D50
    api.set_gamma(d, 0, 1.0f);
    api.set_gamma(d, 1, 1.0f);
    api.set_no_auto_bright(d, 1);
    api.set_adjust_maximum_thr(d, 0.0f); // Use sensor white, never the frame maximum.
    api.set_bright(d, 1.0f);
    api.set_highlight(d, 2);
    api.set_demosaic(d, 3);
    const Camera *camera = api.get_iparams(d);
    if (!camera || camera->colors <= 1) return 1;
    float m[4];
    float gain = gains(d, api.get_cam_mul, m);
    if (gain) {
        for (int i = 0; i < 4; ++i) api.set_user_mul(d, i, m[i]);
    } else {
        // Leave LibRaw's daylight balance in place and undo its scaling too.
        gain = gains(d, api.get_pre_mul, m);
    }
    // Blend normalizes to the largest gain. Heme anchors the weakest
    // channel at sensor white. Restore that scale after 16-bit processing.
    return gain ? gain : 1;
}

static void linear_p3(const Image *image, float gain, float *out, size_t count) {
    // dcraw_make_mem_image writes oriented, host-endian unsigned shorts.
    if (image->colors == 1) {
        for (size_t i = 0; i < count / 3; ++i) {
            uint16_t y;
            memcpy(&y, image->data + 2 * i, sizeof(y));
            out[3*i] = out[3*i+1] = out[3*i+2] = y / 65535.0f;
        }
        return;
    }
    // ProPhoto RGB -> XYZ D50 -> Bradford D65 -> linear Display P3.
    // Keep signed and above-white results in the floating point raster.
    const float scale = gain / 65535.0f;
    for (size_t i = 0; i < count; i += 3) {
        uint16_t rgb[3];
        memcpy(rgb, image->data + 2 * i, sizeof(rgb));
        float r = rgb[0] * scale, g = rgb[1] * scale, b = rgb[2] * scale;
        out[i]     =  1.632564476f*r - 0.379768609f*g - 0.252795867f*b;
        out[i + 1] = -0.153701875f*r + 1.166713086f*g - 0.013011210f*b;
        out[i + 2] =  0.010393259f*r - 0.062807871f*g + 1.052414612f*b;
    }
}

static void data_error21(void *ctx, const char *file, int offset) {
    (void)file; (void)offset;
    atomic_store((atomic_int *)ctx, 1);
}

static void data_error22(void *ctx, const char *file, long long offset) {
    (void)offset;
    data_error21(ctx, file, 0);
}

int32_t soret_libraw_decode(const uint8_t *data, size_t len, uint32_t width, uint32_t height,
                            float *out, size_t count, uint8_t *jpeg, size_t capacity, Metadata *info) {
    if (!available() || !width || !height || (uint64_t)width * height != count / 3 || count % 3) return -1;
    if (!sensor_fits(data, len)) return -2;
    int status = -2, error = 0;
    atomic_int corrupt = 0;
    memset(info, 0, sizeof(*info));
    enter();
    Decoder *d = api.init(0);
    if (!d) goto done;
    if (api.set_error21) api.set_error21(d, data_error21, &corrupt);
    else api.set_error22(d, data_error22, &corrupt);
    if (api.open_buffer(d, data, len) || corrupt) goto done;
    float gain = configure(d);
    if (api.unpack(d) || corrupt || api.dcraw_process(d) || corrupt) goto done;
    Image *image = api.dcraw_make_mem_image(d, &error);
    if (!image) goto done;
    if (!error && !corrupt && image->type == 2 && (image->colors == 3 || image->colors == 1) && image->bits == 16 &&
        image->width == width && image->height == height && image->data_size >= (uint64_t)width * height * image->colors * 2) {
        linear_p3(image, gain, out, count);
        metadata(d, info);
        status = 0;
    }
    api.dcraw_clear_mem(image);
    if (!status && capacity && !api.unpack_thumb(d)) {
        Image *thumb = api.dcraw_make_mem_thumb(d, &error);
        if (thumb) {
            if (!error && thumb->type == 1 && thumb->data_size <= capacity &&
                thumb->data_size >= 2 && thumb->data[0] == 0xff && thumb->data[1] == 0xd8) {
                memcpy(jpeg, thumb->data, thumb->data_size);
                info->jpeg_size = thumb->data_size;
            }
            api.dcraw_clear_mem(thumb);
        }
    }
done:
    if (d) api.close(d);
    leave();
    return corrupt ? -2 : status;
}
