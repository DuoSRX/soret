// SPDX-License-Identifier: MIT
// No SDK or link-time dependency. Only the immutable prefix of OrtApi used
// here is declared. Field numbers are zero-based in onnxruntime_c_api.h v17.
#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>
#include <math.h>
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
static HMODULE module;
#define lookup(name) GetProcAddress(module,name)
static SRWLOCK init_lock = SRWLOCK_INIT;
#define INIT_LOCK() AcquireSRWLockExclusive(&init_lock)
#define INIT_UNLOCK() ReleaseSRWLockExclusive(&init_lock)
static SRWLOCK lock = SRWLOCK_INIT;
#define LOCK() AcquireSRWLockExclusive(&lock)
#define UNLOCK() ReleaseSRWLockExclusive(&lock)
#else
#include <dlfcn.h>
#include <pthread.h>
static void *module;
#define lookup(name) dlsym(module,name)
static pthread_mutex_t init_lock = PTHREAD_MUTEX_INITIALIZER;
#define INIT_LOCK() pthread_mutex_lock(&init_lock)
#define INIT_UNLOCK() pthread_mutex_unlock(&init_lock)
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
#define LOCK() pthread_mutex_lock(&lock)
#define UNLOCK() pthread_mutex_unlock(&lock)
#endif

#define PATH_BUF_CAP 32768

int32_t soret_ai_enabled(void) {
    const char *v = getenv("SORET_AI");
    return !v || strcmp(v,"0") != 0;
}

uint64_t soret_ai_directory(uint8_t *buf, size_t cap) {
    if (!buf || !cap) return 0;
#ifdef _WIN32
    wchar_t *dir = malloc(PATH_BUF_CAP * sizeof *dir);
    if (!dir) return 0;
    DWORD n = GetEnvironmentVariableW(L"SORET_MODELS_DIR",dir,PATH_BUF_CAP);
    if (!n) {
        n = GetEnvironmentVariableW(L"LOCALAPPDATA",dir,PATH_BUF_CAP);
        if (!n || n + 32 >= PATH_BUF_CAP) { free(dir); return 0; }
        wcscat(dir,L"\\soret-desktop\\models");
    }
    if (n >= PATH_BUF_CAP) { free(dir); return 0; }
    int bytes = WideCharToMultiByte(CP_UTF8,0,dir,-1,(char *)buf,(int)cap,NULL,NULL);
    free(dir);
    return bytes > 1 ? (uint64_t)bytes-1 : 0;
#else
    const char *dir = getenv("SORET_MODELS_DIR");
    int n;
    if (dir && *dir) n = snprintf((char *)buf,cap,"%s",dir);
    else {
        const char *base = getenv("XDG_CACHE_HOME"), *home = getenv("HOME");
        if (base && *base == '/') n = snprintf((char *)buf,cap,"%s/soret-desktop/models",base);
        else if (home && *home == '/') n = snprintf((char *)buf,cap,"%s/.cache/soret-desktop/models",home);
        else return 0;
    }
    return n > 0 && (size_t)n < cap ? (uint64_t)n : 0;
#endif
}

// Compute the sibling without requiring models/ to exist on first install.
// Never turn a relative override into an executable search path.
uint64_t soret_ai_runtime_dir(uint8_t *buf,size_t cap) {
    size_t n = (size_t)soret_ai_directory(buf,cap);
#ifdef _WIN32
    for (size_t i=0;i<n;i++) if (buf[i]=='\\') buf[i]='/';
    if (n<4 || buf[1]!=':' || buf[2]!='/') return 0;
#else
    if (n<2 || buf[0]!='/') return 0;
#endif
    while (n && buf[n-1]=='/') n--;
    while (n && buf[n-1]!='/') n--;
    if (!n || n+sizeof "runtime" > cap) return 0;
    memcpy(buf+n,"runtime",sizeof "runtime");
    return n+7;
}

uint64_t soret_ai_curl(uint8_t *buf,size_t cap) {
    if (!buf || !cap) return 0;
#ifdef _WIN32
    wchar_t *path = malloc(PATH_BUF_CAP * sizeof *path);
    if (!path) return 0;
    UINT n=GetSystemDirectoryW(path,PATH_BUF_CAP);
    if (!n || n+12>=PATH_BUF_CAP) { free(path); return 0; }
    wcscat(path,L"\\curl.exe");
    int bytes=WideCharToMultiByte(CP_UTF8,0,path,-1,(char *)buf,(int)cap,NULL,NULL);
    free(path);
    return bytes>1 ? (uint64_t)bytes-1 : 0;
#else
    if (cap < sizeof "/usr/bin/curl") return 0;
    memcpy(buf,"/usr/bin/curl",sizeof "/usr/bin/curl");
    return sizeof "/usr/bin/curl"-1;
#endif
}

typedef void *Status;
typedef void (*Unused)(void);
typedef struct {
    Unused reserved0[3];
    Status (*env)(int,const char *,void **); // 3
    Unused reserved4[4];
    Status (*session)(void *,const void *,size_t,const void *,void **); // 8
    Status (*run)(void *,const void *,const char *const *,const void *const *,size_t,const char *const *,size_t,void **);
    Status (*options)(void **);
    Unused reserved11[6];
    Status (*disable_mem_pattern)(void *);
    Unused reserved18[18];
    Status (*input_name)(const void *,size_t,void *,char **); // 36
    Status (*output_name)(const void *,size_t,void *,char **);
    Unused reserved38[11];
    Status (*tensor)(const void *,void *,size_t,const int64_t *,size_t,int,void **); // 49
    Unused reserved50[19];
    Status (*cpu_memory)(int,int,void **); // 69
    Unused reserved70[6];
    Status (*free_name)(void *,void *);
    Unused reserved77;
    Status (*allocator)(void **);
    Unused reserved79[13];
    void (*release_env)(void *); // 92
    void (*release_status)(void *);
    void (*release_memory)(void *);
    void (*release_session)(void *);
    void (*release_value)(void *);
    Unused reserved97[3];
    void (*release_options)(void *); // 100
} Api;
typedef struct { const Api *(*get)(uint32_t); const char *(*version)(void); } Base;
static const Api *api;
static const char *runtime_version;
static int failed(Status s) { if (s) api->release_status(s); return s != NULL; }

static int managed;

static void unload(void) {
    if (!module) return;
#ifdef _WIN32
    FreeLibrary(module);
#else
    dlclose(module);
#endif
    module=NULL; api=NULL; runtime_version=NULL; managed=0;
}

static int bind_api(void) {
    if (!module) return 0;
    const Base *(*get_base)(void);
    // Use memcpy for ISO C compatibility with dlsym's object pointer.
#ifdef _WIN32
    FARPROC symbol=lookup("OrtGetApiBase");
#else
    void *symbol=lookup("OrtGetApiBase");
#endif
    memcpy(&get_base,&symbol,sizeof get_base);
    const Base *base = get_base ? get_base() : NULL;
    if (base && base->get && base->version && (api=base->get(17)) && (runtime_version=base->version())) return 1;
    unload();
    return 0;
}

#ifdef _WIN32
static void normalize_slashes_w(wchar_t *s) {
    for (; *s; ++s) if (*s == L'/') *s = L'\\';
}
#endif

// Called under init_lock. A miss is never cached. Only the Blood verifier
// may authorize probing the managed file, after checking its pinned digest.
static int load_locked(int verified) {
    if (!soret_ai_enabled()) return 0;
    if (api) return 1;
    uint8_t *dir = malloc(PATH_BUF_CAP);
    if (!dir) return 0;
#ifdef _WIN32
    wchar_t *path = malloc(PATH_BUF_CAP * sizeof *path);
    if (!path) { free(dir); return 0; }
#endif
    int ok = 0;
    size_t n=verified ? (size_t)soret_ai_runtime_dir(dir,PATH_BUF_CAP) : 0;
#ifdef _WIN32
    DWORD len=GetEnvironmentVariableW(L"SORET_ORT_PATH",path,PATH_BUF_CAP);
    DWORD flags=LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR;
    if (len) {
        if (len<4 || len>=PATH_BUF_CAP || path[1]!=L':' || (path[2]!=L'\\' && path[2]!=L'/')) goto done;
        normalize_slashes_w(path);
        module=LoadLibraryExW(path,NULL,flags);
        if (bind_api()) { ok=1; goto done; }
    }
    if (n && n+sizeof "/onnxruntime.dll" <= PATH_BUF_CAP) {
        memcpy(dir+n,"/onnxruntime.dll",sizeof "/onnxruntime.dll");
        if (MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,(char *)dir,-1,path,PATH_BUF_CAP)) {
            normalize_slashes_w(path);
            module=LoadLibraryExW(path,NULL,flags);
            if (bind_api()) { managed=1; ok=1; goto done; }
        }
    }
    len=GetSystemDirectoryW(path,PATH_BUF_CAP);
    if (len && len+20<PATH_BUF_CAP) {
        wcscat(path,L"\\onnxruntime.dll");
        module=LoadLibraryExW(path,NULL,flags);
        if (bind_api()) { ok=1; goto done; }
    }
#else
    const char *path=getenv("SORET_ORT_PATH");
    if (path && *path) {
        if (*path!='/') goto done;
        module=dlopen(path,RTLD_NOW|RTLD_LOCAL);
        if (bind_api()) { ok=1; goto done; }
    }
#ifdef __APPLE__
    const char suffix[]="/libonnxruntime.dylib";
    const char *paths[]={"/opt/homebrew/lib/libonnxruntime.dylib","/usr/local/lib/libonnxruntime.dylib"};
#else
    const char suffix[]="/libonnxruntime.so";
    const char *paths[]={"/usr/local/lib/libonnxruntime.so","/usr/lib/libonnxruntime.so",
        "/usr/lib/x86_64-linux-gnu/libonnxruntime.so","/usr/lib64/libonnxruntime.so",
        "/usr/local/lib/libonnxruntime.so.1","/usr/lib/x86_64-linux-gnu/libonnxruntime.so.1"};
#endif
    if (n && n+sizeof suffix <= PATH_BUF_CAP) {
        memcpy(dir+n,suffix,sizeof suffix);
        module=dlopen((char *)dir,RTLD_NOW|RTLD_LOCAL);
        if (bind_api()) { managed=1; ok=1; goto done; }
    }
    for (size_t i=0;i<sizeof paths/sizeof *paths;i++) {
        module=dlopen(paths[i],RTLD_NOW|RTLD_LOCAL);
        if (bind_api()) { ok=1; goto done; }
    }
#endif
done:
#ifdef _WIN32
    free(path);
#endif
    free(dir);
    return ok;
}

// Never acquire the session lock on a health/capabilities request.
uint64_t soret_ai_probe(uint8_t *buf,size_t cap,int32_t verified) {
    INIT_LOCK();
    const char *v = (verified<0 ? api!=NULL && soret_ai_enabled() : load_locked(verified)) ? runtime_version : "";
    size_t n = strlen(v);
    if (!buf || n > cap) n = 0;
    if (n) memcpy(buf,v,n);
    INIT_UNLOCK();
    return n;
}

typedef struct Session {
    void *env,*session,*memory,*allocator;
    char *input,*output;
    uint64_t id;
    struct Session *next;
} Session;
typedef struct {
    size_t len;
    uint64_t h1,h2,h3,h4;
} ModelKey;
static Session *sessions;
static Session *seg_cache;
static ModelKey seg_cache_key;
static uint64_t serial;

static void destroy(Session *s) {
    if (s->input) failed(api->free_name(s->allocator,s->input));
    if (s->output) failed(api->free_name(s->allocator,s->output));
    if (s->memory) api->release_memory(s->memory);
    if (s->session) api->release_session(s->session);
    if (s->env) api->release_env(s->env);
    free(s);
}

static uint64_t mix64(uint64_t x) {
    x ^= x >> 30;
    x *= 0xbf58476d1ce4e5b9ULL;
    x ^= x >> 27;
    x *= 0x94d049bb133111ebULL;
    x ^= x >> 31;
    return x;
}

static ModelKey model_key(const uint8_t *data,size_t n) {
    uint64_t s0 = 0x243f6a8885a308d3ULL ^ (uint64_t)n;
    uint64_t s1 = 0x13198a2e03707344ULL ^ mix64((uint64_t)n);
    uint64_t s2 = 0xa4093822299f31d0ULL;
    uint64_t s3 = 0x082efa98ec4e6c89ULL;
    size_t i = 0;
    for (; i + 8 <= n; i += 8) {
        uint64_t w;
        memcpy(&w,data+i,8);
        s0 = (s0 ^ w) * 0x100000001b3ULL;
        s1 = ((s1 << 13) | (s1 >> 51)) ^ (w * 0x9e3779b97f4a7c15ULL);
        s2 = (s2 + w) * 0xbf58476d1ce4e5b9ULL;
        s3 = (s3 ^ (w + (uint64_t)i)) * 0x94d049bb133111ebULL;
    }
    if (i < n) {
        uint64_t tail = 0;
        memcpy(&tail,data+i,n-i);
        s0 = (s0 ^ tail) * 0x100000001b3ULL;
        s1 = ((s1 << 13) | (s1 >> 51)) ^ (tail * 0x9e3779b97f4a7c15ULL);
        s2 = (s2 + tail) * 0xbf58476d1ce4e5b9ULL;
        s3 = (s3 ^ (tail + (uint64_t)i)) * 0x94d049bb133111ebULL;
    }
    ModelKey k = { n, mix64(s0 ^ s2), mix64(s1 ^ s3), mix64(s2 ^ (s0 >> 17)), mix64(s3 ^ (s1 >> 19)) };
    return k;
}

static int model_key_eq(ModelKey a,ModelKey b) {
    return a.len==b.len && a.h1==b.h1 && a.h2==b.h2 && a.h3==b.h3 && a.h4==b.h4;
}

// Windows cannot remove a mapped DLL. Never unmap a live session.
int32_t soret_ai_release_runtime(void) {
    LOCK();
    INIT_LOCK();
    int ok=!managed || !sessions;
    if (ok && seg_cache) {
        destroy(seg_cache);
        seg_cache=NULL;
        memset(&seg_cache_key,0,sizeof seg_cache_key);
    }
    if (managed && ok) unload();
    INIT_UNLOCK();
    UNLOCK();
    return ok;
}

#ifdef _WIN32
#define LOOKUP_PROVIDER(fn,name) do { FARPROC p=lookup(name); memcpy(&fn,&p,sizeof fn); } while (0)
#else
#define LOOKUP_PROVIDER(fn,name) do { void *p=lookup(name); memcpy(&fn,&p,sizeof fn); } while (0)
#endif

static int provider(void *opts,int bayer) {
    typedef Status (*Append)(void *,int);
    (void)bayer;
    if (managed) return 0; // Pinned CPU builds. Avoid FP16 overflow and provider compilation.
#ifdef __APPLE__
    Append core;
    LOOKUP_PROVIDER(core,"OrtSessionOptionsAppendExecutionProvider_CoreML");
    // RawNIND Bayer overflows FP16 on some CoreML devices.
    if (core && !bayer && !failed(core(opts,0))) return 1;
#elif defined(_WIN32)
    Append dml;
    LOOKUP_PROVIDER(dml,"OrtSessionOptionsAppendExecutionProvider_DML");
    if (dml && !failed(api->disable_mem_pattern(opts)) && !failed(dml(opts,0))) return 1;
#endif
    Append cuda;
    LOOKUP_PROVIDER(cuda,"OrtSessionOptionsAppendExecutionProvider_CUDA");
    return cuda && !failed(cuda(opts,0));
}

static Session *create_session_locked(const uint8_t *data,size_t n,int32_t bayer) {
    INIT_LOCK();
    Session *s = load_locked(0) && data && n ? calloc(1,sizeof *s) : NULL;
    INIT_UNLOCK();
    if (!s) return NULL;
    if (failed(api->env(3,"soret",&s->env))) goto error;
    for (int gpu=1; gpu>=0; gpu--) {
        void *opts = NULL;
        if (failed(api->options(&opts))) goto error;
        int accelerated = gpu && provider(opts,bayer);
        int error = failed(api->session(s->env,data,n,opts,&s->session));
        api->release_options(opts);
        if (!error) break;
        if (!accelerated) goto error;
    }
    if (failed(api->cpu_memory(1,0,&s->memory)) || failed(api->allocator(&s->allocator)) ||
        failed(api->input_name(s->session,0,s->allocator,&s->input)) ||
        failed(api->output_name(s->session,0,s->allocator,&s->output))) goto error;
    return s;
error:
    destroy(s);
    return NULL;
}

static int32_t run_session_locked(Session *s,float *in,size_t ni,float *out,size_t no,uint32_t edge,uint32_t channels) {
    if (!s || !soret_ai_enabled()) return -1;
    int size = channels==4 ? 2*(int)edge : (int)edge, planes = edge==320 ? 1 : 3;
    int64_t di[] = {1,channels,edge,edge}, dout[] = {1,planes,size,size};
    int result = -1;
    void *a=NULL,*b=NULL;
    if (!failed(api->tensor(s->memory,in,ni*sizeof(float),di,4,1,&a)) &&
        !failed(api->tensor(s->memory,out,no*sizeof(float),dout,4,1,&b))) {
        const char *input=s->input,*output=s->output;
        const void *value=a;
        if (!failed(api->run(s->session,NULL,&input,&value,1,&output,1,&b))) result = 0;
    }
    if (a) api->release_value(a);
    if (b) api->release_value(b);
    return result;
}

uint64_t soret_ai_open(const uint8_t *data,size_t n,int32_t bayer) {
    LOCK();
    Session *s = create_session_locked(data,n,bayer);
    if (!s) { UNLOCK(); return 0; }
    uint64_t id = s->id = ++serial;
    s->next = sessions; sessions = s;
    UNLOCK();
    return id;
}

void soret_ai_close(uint64_t id) {
    LOCK();
    for (Session **p=&sessions; *p; p=&(*p)->next) {
        if ((*p)->id == id) { Session *s = *p; *p = s->next; destroy(s); break; }
    }
    UNLOCK();
}

// Pre-bound output enforces the expected FP32 NCHW contract inside ORT.
int32_t soret_ai_run(uint64_t id,float *in,size_t ni,float *out,size_t no,uint32_t edge,uint32_t channels) {
    if ((edge!=320 && edge!=512) || (channels!=3 && channels!=4) || !in || !out) return -1;
    int size = channels==4 ? 2*(int)edge : (int)edge, planes = edge==320 ? 1 : 3;
    if (ni!=channels*edge*edge || no!=(size_t)(planes*size*size)) return -1;
    int result = -1;
    LOCK();
    for (Session *s=sessions;s;s=s->next) {
        if (s->id!=id) continue;
        result = run_session_locked(s,in,ni,out,no,edge,channels);
        break;
    }
    UNLOCK();
    return result;
}

static float sample(const void *p,int w,int h,int step,float x,float y) {
    x=fminf(w-1,fmaxf(0,x)); y=fminf(h-1,fmaxf(0,y));
    int i=(int)x,j=(int)y,dx=i<w-1,dy=j<h-1;
    float u=x-i,v=y-j;
    int a=i+j*w,b=a+dy*w;
#define AT(k) (step==1 ? ((const float *)p)[k] : (float)((const uint8_t *)p)[(k)*step])
    return (AT(a)*(1-u)+AT(a+dx)*u)*(1-v)+(AT(b)*(1-u)+AT(b+dx)*u)*v;
#undef AT
}

int32_t soret_ai_segment(const uint8_t *data,size_t n,const uint8_t *rgb,size_t len,
                         uint32_t w,uint32_t h,uint8_t *alpha,size_t cap) {
    if (!data || !n || !rgb || !alpha || !w || !h || w>1024 || h>1024 || len!=(size_t)w*h*3 || cap!=(size_t)w*h) return -1;
    const float mean[]={.485f,.456f,.406f},sd[]={.229f,.224f,.225f};
    const int edge=320, count=edge*edge;
    float *in=malloc(4*(size_t)count*sizeof(float));
    if (!in) return -1;
    float *out=in+3*count;
    for (int c=0;c<3;c++) for (int i=0;i<count;i++) {
        float value=sample(rgb+c,w,h,3,(i%edge+.5f)*w/edge-.5f,(i/edge+.5f)*h/edge-.5f);
        in[c*count+i]=(value/255-mean[c])/sd[c];
    }
    ModelKey key = model_key(data,n);
    int result = -1;
    LOCK();
    if (soret_ai_enabled()) {
        if (!seg_cache || !model_key_eq(seg_cache_key,key)) {
            Session *fresh = create_session_locked(data,n,0);
            if (fresh) {
                if (seg_cache) destroy(seg_cache);
                seg_cache = fresh;
                seg_cache_key = key;
            }
        }
        if (seg_cache && model_key_eq(seg_cache_key,key)) {
            result = run_session_locked(seg_cache,in,3*(size_t)count,out,(size_t)count,edge,3);
        }
    }
    UNLOCK();
    if (!result) {
        float lo=out[0],hi=out[0];
        for (int i=0;i<count;i++) { lo=fminf(lo,out[i]); hi=fmaxf(hi,out[i]); }
        for (uint32_t i=0;i<w*h;i++) {
            float a=sample(out,edge,edge,1,(i%w+.5f)*edge/w-.5f,(i/w+.5f)*edge/h-.5f);
            if (hi-lo>1e-5f) a=(a-lo)/(hi-lo);
            alpha[i]=(uint8_t)roundf(255*fminf(1,fmaxf(0,a)));
        }
    }
    free(in);
    return result;
}
