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
extern uint64_t soret_ai_version(uint8_t *,size_t);
int main(void) {
    uint8_t bytes[128];
    uint64_t n=soret_ai_version(bytes,sizeof bytes);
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
