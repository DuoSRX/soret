#define WIN32_LEAN_AND_MEAN
#define COBJMACROS
#include <windows.h>
#include <aclapi.h>
#include <shobjidl.h>
#include <stdint.h>
#include <stddef.h>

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

static const GUID SORET_CLSID_FileOpenDialog = {
    0xDC1C5A9C, 0xE88A, 0x4DDE, {0xA5, 0xA1, 0x60, 0xF8, 0x2A, 0x20, 0xAE, 0xF7}
};
static const GUID SORET_IID_IFileOpenDialog = {
    0xD57C7288, 0xD4AD, 0x4768, {0xBE, 0x02, 0x9D, 0x96, 0x95, 0x32, 0xD9, 0x60}
};

// Native Windows folder/file picker via IFileOpenDialog.
// Returns >0 UTF-8 bytes written on selection, 0 on cancel, -1 on error.
int32_t soret_pick_path(const uint8_t *title, size_t title_len, int32_t folder, uint8_t *out, size_t cap) {
    if (!out || cap == 0) return -1;
    HRESULT init = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
    if (FAILED(init) && init != RPC_E_CHANGED_MODE) return -1;
    int32_t result = -1;
    IFileOpenDialog *dialog = NULL;
    if (SUCCEEDED(CoCreateInstance(&SORET_CLSID_FileOpenDialog, NULL, CLSCTX_INPROC_SERVER,
                                   &SORET_IID_IFileOpenDialog, (void **)&dialog)) && dialog) {
        DWORD options = 0;
        if (SUCCEEDED(IFileOpenDialog_GetOptions(dialog, &options))) {
            options |= FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST;
            if (folder == 1) options |= FOS_PICKFOLDERS;
            else options |= FOS_FILEMUSTEXIST;
            IFileOpenDialog_SetOptions(dialog, options);
        }
        if (title && title_len > 0 && title_len <= 256) {
            WCHAR wtitle[257];
            int wn = MultiByteToWideChar(CP_UTF8, 0, (const char *)title, (int)title_len, wtitle, 256);
            if (wn > 0) {
                wtitle[wn] = L'\0';
                IFileOpenDialog_SetTitle(dialog, wtitle);
            }
        }
        if (folder == 2) {
            const COMDLG_FILTERSPEC cube = { L"Cube LUT", L"*.cube" };
            IFileOpenDialog_SetFileTypes(dialog, 1, &cube);
        }
        HRESULT shown = IFileOpenDialog_Show(dialog, NULL);
        if (shown == HRESULT_FROM_WIN32(ERROR_CANCELLED)) {
            result = 0;
        } else if (SUCCEEDED(shown)) {
            IShellItem *item = NULL;
            if (SUCCEEDED(IFileOpenDialog_GetResult(dialog, &item)) && item) {
                PWSTR wide = NULL;
                if (SUCCEEDED(IShellItem_GetDisplayName(item, SIGDN_FILESYSPATH, &wide)) && wide) {
                    int n = WideCharToMultiByte(CP_UTF8, 0, wide, -1, (char *)out, (int)(cap > 0x7fffffff ? 0x7fffffff : cap), NULL, NULL);
                    if (n > 1) result = (int32_t)(n - 1);
                    CoTaskMemFree(wide);
                }
                IShellItem_Release(item);
            }
        }
        IFileOpenDialog_Release(dialog);
    }
    if (SUCCEEDED(init)) CoUninitialize();
    return result;
}
