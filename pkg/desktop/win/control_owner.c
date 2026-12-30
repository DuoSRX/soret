#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <aclapi.h>
#include <stdint.h>

// Blood passes a pinned kernel file handle. Compare the owner of that
// specific file with the process token's user and default owner SIDs
// (elevated Administrator tokens assign TokenOwner = BUILTIN\Administrators
// to files they create), never the owner of its directory.
int soret_owns_control_file(uint64_t file) {
    HANDLE token;
    if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 0;
    union {
        TOKEN_USER user;
        BYTE storage[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
    } user_info;
    union {
        TOKEN_OWNER owner;
        BYTE storage[sizeof(TOKEN_OWNER) + SECURITY_MAX_SID_SIZE];
    } owner_info;
    DWORD bytes;
    BOOL has_user = GetTokenInformation(token, TokenUser, &user_info, sizeof(user_info), &bytes);
    BOOL has_owner = GetTokenInformation(token, TokenOwner, &owner_info, sizeof(owner_info), &bytes);
    CloseHandle(token);
    if (!has_user && !has_owner) return 0;
    PSID owner = NULL;
    PSECURITY_DESCRIPTOR descriptor = NULL;
    HANDLE handle = (HANDLE)(uintptr_t)file;
    DWORD status = GetSecurityInfo(handle, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION,
                                   &owner, NULL, NULL, NULL, &descriptor);
    if (status != ERROR_SUCCESS) {
        HANDLE reopened = ReOpenFile(handle, READ_CONTROL,
                                     FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, 0);
        if (reopened == INVALID_HANDLE_VALUE) return 0;
        status = GetSecurityInfo(reopened, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION,
                                 &owner, NULL, NULL, NULL, &descriptor);
        CloseHandle(reopened);
        if (status != ERROR_SUCCESS) return 0;
    }
    BOOL same = owner && ((has_user && EqualSid(owner, user_info.user.User.Sid))
                          || (has_owner && EqualSid(owner, owner_info.owner.Owner)));
    LocalFree(descriptor);
    return same ? 1 : 0;
}
