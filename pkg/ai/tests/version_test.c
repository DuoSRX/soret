// Keep a real shim run inside a fake OrtRun while polling the health path.
#define _POSIX_C_SOURCE 200809L
#include <assert.h>
#include <stdatomic.h>
#include <time.h>
#include "../c/ort_shim.c"

static atomic_int entered, done;
static float in[3*320*320], out[320*320];
static Status tensor(const void *m,void *data,size_t n,const int64_t *dims,size_t rank,int type,void **value) {
    (void)m; (void)n; (void)dims; (void)rank; (void)type;
    *value=data;
    return NULL;
}
static void drop(void *value) { (void)value; }
static Status run(void *s,const void *opts,const char *const *names,const void *const *values,
                  size_t count,const char *const *outputs,size_t n,void **dest) {
    (void)s; (void)opts; (void)names; (void)values; (void)count; (void)outputs; (void)n; (void)dest;
    atomic_store(&entered,1);
    for (int i=0;i<500 && !atomic_load(&done);i++) nanosleep(&(struct timespec){0,1000000},NULL);
    return NULL;
}
static void *infer(void *arg) {
    (void)arg;
    assert(soret_ai_run(1,in,3*320*320,out,320*320,320,3)==0);
    return NULL;
}
int main(void) {
    static const Api mock={.run=run,.tensor=tensor,.release_value=drop};
    Session session={.id=1};
    sessions=&session;
    api=&mock;
    runtime_version="test";
    pthread_t thread;
    assert(pthread_create(&thread,NULL,infer,NULL)==0);
    for (int i=0;i<3000 && !atomic_load(&entered);i++) nanosleep(&(struct timespec){0,1000000},NULL);
    assert(atomic_load(&entered));
    struct timespec a,b;
    uint8_t buf[16];
    clock_gettime(CLOCK_MONOTONIC,&a);
    assert(soret_ai_version(buf,sizeof buf)==4 && memcmp(buf,"test",4)==0);
    clock_gettime(CLOCK_MONOTONIC,&b);
    atomic_store(&done,1);
    assert(pthread_join(thread,NULL)==0);
    double ms=(b.tv_sec-a.tv_sec)*1000.0+(b.tv_nsec-a.tv_nsec)/1e6;
    printf("ORT version during inference: %.3f ms\n",ms);
    assert(ms<50);
    return 0;
}
