#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>
#include <stdint.h>

// Blood passes a pinned kernel file handle. Compare the owner of that
// specific file with the process user, never the owner of its directory.
int soret_owns_control_file(uint64_t file) {
    HANDLE token;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 0;
    union {
        TOKEN_USER user;
        BYTE storage[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
    } info;
    DWORD bytes;
    BOOL ok = GetTokenInformation(token, TokenUser, &info, sizeof(info), &bytes);
    CloseHandle(token);
    if (!ok) return 0;
    PSID owner = NULL;
    PSECURITY_DESCRIPTOR descriptor = NULL;
    if (GetSecurityInfo((HANDLE)(uintptr_t)file, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION,
                        &owner, NULL, NULL, NULL, &descriptor) != ERROR_SUCCESS) return 0;
    BOOL same = owner && EqualSid(owner, info.user.User.Sid);
    LocalFree(descriptor);
    return same;
}
