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

int32_t soret_ai_enabled(void) {
    const char *v = getenv("SORET_AI");
    return !v || strcmp(v,"0") != 0;
}

uint64_t soret_ai_directory(uint8_t *buf, size_t cap) {
#ifdef _WIN32
    wchar_t dir[32768];
    DWORD n = GetEnvironmentVariableW(L"SORET_MODELS_DIR",dir,32768);
    if (!n) {
        n = GetEnvironmentVariableW(L"LOCALAPPDATA",dir,32768);
        if (!n || n + 32 >= 32768) return 0;
        wcscat(dir,L"\\soret-desktop\\models");
    }
    if (n >= 32768) return 0;
    int bytes = WideCharToMultiByte(CP_UTF8,0,dir,-1,(char *)buf,(int)cap,NULL,NULL);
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
#ifdef _WIN32
    wchar_t path[32768];
    UINT n=GetSystemDirectoryW(path,32768);
    if (!n || n+12>=32768) return 0;
    wcscat(path,L"\\curl.exe");
    int bytes=WideCharToMultiByte(CP_UTF8,0,path,-1,(char *)buf,(int)cap,NULL,NULL);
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

// Called under init_lock. A miss is never cached. Only the Blood verifier
// may authorize probing the managed file, after checking its pinned digest.
static int load_locked(int verified) {
    if (!soret_ai_enabled()) return 0;
    if (api) return 1;
    uint8_t dir[32768];
    size_t n=verified ? (size_t)soret_ai_runtime_dir(dir,sizeof dir) : 0;
#ifdef _WIN32
    wchar_t path[32768];
    DWORD len=GetEnvironmentVariableW(L"SORET_ORT_PATH",path,32768);
    DWORD flags=LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR;
    if (len) {
        if (len<4 || len>=32768 || path[1]!=L':' || (path[2]!=L'\\' && path[2]!=L'/')) return 0;
        module=LoadLibraryExW(path,NULL,flags);
        if (bind_api()) return 1;
    }
    if (n && n+sizeof "/onnxruntime.dll" <= sizeof dir) {
        memcpy(dir+n,"/onnxruntime.dll",sizeof "/onnxruntime.dll");
        if (MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,(char *)dir,-1,path,32768)) {
            module=LoadLibraryExW(path,NULL,flags);
            if (bind_api()) { managed=1; return 1; }
        }
    }
    len=GetSystemDirectoryW(path,32768);
    if (len && len+20<32768) {
        wcscat(path,L"\\onnxruntime.dll");
        module=LoadLibraryExW(path,NULL,flags);
        if (bind_api()) return 1;
    }
#else
    const char *path=getenv("SORET_ORT_PATH");
    if (path && *path) {
        if (*path!='/') return 0;
        module=dlopen(path,RTLD_NOW|RTLD_LOCAL);
        if (bind_api()) return 1;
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
    if (n && n+sizeof suffix <= sizeof dir) {
        memcpy(dir+n,suffix,sizeof suffix);
        module=dlopen((char *)dir,RTLD_NOW|RTLD_LOCAL);
        if (bind_api()) { managed=1; return 1; }
    }
    for (size_t i=0;i<sizeof paths/sizeof *paths;i++) {
        module=dlopen(paths[i],RTLD_NOW|RTLD_LOCAL);
        if (bind_api()) return 1;
    }
#endif
    return 0;
}

// Never acquire the session lock on a health/capabilities request.
uint64_t soret_ai_probe(uint8_t *buf,size_t cap,int32_t verified) {
    INIT_LOCK();
    const char *v = (verified<0 ? api!=NULL && soret_ai_enabled() : load_locked(verified)) ? runtime_version : "";
    size_t n = strlen(v);
    if (n > cap) n = 0;
    memcpy(buf,v,n);
    INIT_UNLOCK();
    return n;
}

typedef struct Session {
    void *env,*session,*memory,*allocator;
    char *input,*output;
    uint64_t id;
    struct Session *next;
} Session;
static Session *sessions;
static uint64_t serial;

// Windows cannot remove a mapped DLL. Never unmap a live session.
int32_t soret_ai_release_runtime(void) {
    LOCK();
    INIT_LOCK();
    int ok=!managed || !sessions;
    if (managed && ok) unload();
    INIT_UNLOCK();
    UNLOCK();
    return ok;
}
static void destroy(Session *s) {
    if (s->input) failed(api->free_name(s->allocator,s->input));
    if (s->output) failed(api->free_name(s->allocator,s->output));
    if (s->memory) api->release_memory(s->memory);
    if (s->session) api->release_session(s->session);
    if (s->env) api->release_env(s->env);
    free(s);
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

uint64_t soret_ai_open(const uint8_t *data,size_t n,int32_t bayer) {
    LOCK();
    INIT_LOCK();
    Session *s = load_locked(0) && data && n ? calloc(1,sizeof *s) : NULL;
    INIT_UNLOCK();
    if (!s) { UNLOCK(); return 0; }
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
    uint64_t id = s->id = ++serial;
    s->next = sessions; sessions = s;
    UNLOCK();
    return id;
error:
    destroy(s);
    UNLOCK();
    return 0;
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
    int64_t di[] = {1,channels,edge,edge}, dout[] = {1,planes,size,size};
    int result = -1;
    LOCK();
    for (Session *s=sessions;s;s=s->next) {
        if (s->id!=id || !soret_ai_enabled()) continue;
        void *a=NULL,*b=NULL;
        if (!failed(api->tensor(s->memory,in,ni*sizeof(float),di,4,1,&a)) &&
            !failed(api->tensor(s->memory,out,no*sizeof(float),dout,4,1,&b))) {
            const char *input=s->input,*output=s->output;
            const void *value=a;
            if (!failed(api->run(s->session,NULL,&input,&value,1,&output,1,&b))) result = 0;
        }
        if (a) api->release_value(a);
        if (b) api->release_value(b);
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
    if (!w || !h || w>1024 || h>1024 || len!=w*h*3 || cap!=w*h) return -1;
    uint64_t id = soret_ai_open(data,n,0);
    if (!id) return -1;
    const float mean[]={.485f,.456f,.406f},sd[]={.229f,.224f,.225f};
    const int edge=320, count=edge*edge;
    float *in=malloc(4*count*sizeof(float));
    if (!in) { soret_ai_close(id); return -1; }
    float *out=in+3*count;
    for (int c=0;c<3;c++) for (int i=0;i<count;i++) {
        float value=sample(rgb+c,w,h,3,(i%edge+.5f)*w/edge-.5f,(i/edge+.5f)*h/edge-.5f);
        in[c*count+i]=(value/255-mean[c])/sd[c];
    }
    int result=soret_ai_run(id,in,3*count,out,count,edge,3);
    soret_ai_close(id);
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
