// Test-only ONNX Runtime for the HTTP cancellation test. Reuse the shim's
// ABI declarations and leave the preallocated output tensor at zero.
#define _POSIX_C_SOURCE 200809L
#include <time.h>
#include "../c/ort_shim.c"

static Status env(int level, const char *name, void **out) { return NULL; }
static Status options(void **out) { return NULL; }
static Status session(void *env, const void *data, size_t n, const void *opts, void **out) {
    *out = out;
    return NULL;
}
static Status memory(int type, int kind, void **out) { return NULL; }
static Status name(const void *session, size_t index, void *allocator, char **out) { return NULL; }
static Status tensor(const void *memory, void *data, size_t n, const int64_t *dims,
                     size_t rank, int type, void **out) {
    *out = data;
    return NULL;
}
static void drop(void *value) {}
static void mark(char event) {
    FILE *f = fopen(getenv("SORET_TEST_TILE_LOG"), "a");
    if (f) { fputc(event, f); fclose(f); }
}
static Status run(void *s, const void *opts, const char *const *names, const void *const *values,
                  size_t count, const char *const *outputs, size_t n, void **dest) {
    mark('T');
    nanosleep(&(struct timespec){0, 250000000}, NULL);
    return NULL;
}
static void finish(void *session) { mark('F'); }
static const Api *get(uint32_t version) {
    static const Api mock = {
        .env=env, .options=options, .session=session, .cpu_memory=memory, .allocator=options,
        .input_name=name, .output_name=name, .tensor=tensor, .run=run,
        .release_value=drop, .release_options=drop, .release_session=finish,
    };
    return &mock;
}
static const char *version(void) { return "slow-test"; }
const Base *OrtGetApiBase(void) {
    static const Base base = {get, version};
    return &base;
}
