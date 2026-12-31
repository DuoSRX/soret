#!/bin/sh
# Offline loader regression. A search of the working directory would execute
# the planted constructor before the loader had a chance to reject the ABI.
set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
cd "$dir"
cc=${CC:-cc}
case "$(uname)" in
    Darwin) lib=libonnxruntime.dylib; shared=-dynamiclib ;;
    Linux) lib=libonnxruntime.so; shared=-shared ;;
    *) exit 0 ;;
esac
cat > planted.c <<'C'
#include <stdio.h>
__attribute__((constructor)) static void planted(void) { fclose(fopen("loaded","w")); }
C
cat > check.c <<'C'
#include <assert.h>
#include <stdint.h>
#include <stdlib.h>
extern int32_t soret_ai_enabled(void);
extern int32_t soret_ai_platform_available(void);
extern uint64_t soret_ai_probe(uint8_t *,size_t,int32_t);
int main(void) {
    uint8_t bytes[128];
    uint64_t n=soret_ai_probe(bytes,sizeof bytes,0);
    if (getenv("SORET_AI")) {
        assert(!n && !soret_ai_enabled() && !soret_ai_platform_available());
    }
    return 0;
}
C
"$cc" "$shared" -fPIC planted.c -o "$lib"
"$cc" -std=c11 -Wall -Wextra -Werror check.c "$root/pkg/ai/c/ort_shim.c" "$root/pkg/ai/c/vision_stub.c" -ldl -lpthread -lm -o check
unset SORET_AI SORET_ORT_PATH
./check
SORET_ORT_PATH="./$lib" ./check
SORET_AI=0 SORET_ORT_PATH="$dir/$lib" ./check
test ! -f loaded
# Positive control proves this is a loadable library.
SORET_ORT_PATH="$dir/$lib" ./check
test -f loaded
"$cc" -std=c11 -Wall -Wextra -Werror "$root/pkg/ai/tests/version_test.c" -ldl -lpthread -lm -o version-test
./version-test

# Offline hot load. The real verifier supplies the trusted flag only after
# checking the extracted file. Simulate publication by atomic rename.
mkdir -p managed/runtime
cat > mock.c <<'C'
#include <stdint.h>
static const void *get(uint32_t v) { static const int api=1; return v==17 ? &api : 0; }
static const char *version(void) { return "mock"; }
struct Base { const void *(*get)(uint32_t); const char *(*version)(void); };
const struct Base *OrtGetApiBase(void) {
    static const struct Base base={get,version};
    return &base;
}
C
cat > hot.c <<'C'
#define _POSIX_C_SOURCE 200809L
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
extern uint64_t soret_ai_probe(uint8_t *,size_t,int32_t);
extern int32_t soret_ai_release_runtime(void);
int main(int argc,char **argv) {
    uint8_t buf[128];
    assert(argc==2);
    assert(!soret_ai_probe(buf,sizeof buf,-1));
    assert(!rename("staged",argv[1]));
    assert(!setenv("SORET_ORT_PATH","./relative",1));
    assert(!soret_ai_probe(buf,sizeof buf,1));
    assert(!unsetenv("SORET_ORT_PATH"));
    assert(soret_ai_probe(buf,sizeof buf,1)==4 && !memcmp(buf,"mock",4));
    assert(soret_ai_probe(buf,sizeof buf,-1)==4);
    assert(soret_ai_release_runtime());
    assert(!soret_ai_probe(buf,sizeof buf,-1));
    return 0;
}
C
"$cc" "$shared" -fPIC mock.c -o staged
"$cc" -std=c11 -Wall -Wextra -Werror -pedantic hot.c "$root/pkg/ai/c/ort_shim.c" -ldl -lpthread -lm -o hot
SORET_MODELS_DIR="$dir/managed/models" ./hot "$dir/managed/runtime/$lib"
