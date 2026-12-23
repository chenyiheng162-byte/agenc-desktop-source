// Build for Windows x64. The parent verifies this executable before each launch.
// No profile reuse, project ACL changes, user environment, or host fallback.
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0A00
#endif
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <bcrypt.h>
#include <userenv.h>
#include <sddl.h>
#include <objbase.h>
#include <wchar.h>
#include <stdio.h>
#include <stdlib.h>

#define CAP 32768
#define REFUSED 77
static wchar_t line[CAP], childEnv[CAP], image[CAP], systemDir[CAP], windows[CAP];
static size_t pos;
static BOOL repeat(wchar_t c, size_t n) {
    if (n >= CAP - pos) return FALSE;
    while (n--) line[pos++] = c;
    return TRUE;
}
// Quote one Windows argv element, including trailing slashes and empty values.
static BOOL append(const wchar_t *s) {
    if ((pos && !repeat(L' ', 1)) || !repeat(L'"', 1)) return FALSE;
    size_t slashes = 0;
    for (; *s; ++s) {
        if (*s == L'\\') { ++slashes; continue; }
        if (!repeat(L'\\', *s == L'"' ? 2 * slashes + 1 : slashes) ||
            !repeat(*s, 1)) return FALSE;
        slashes = 0;
    }
    return repeat(L'\\', 2 * slashes) && repeat(L'"', 1);
}
static BOOL isolated(HANDLE process, PSID expected) {
    HANDLE token = NULL;
    if (!OpenProcessToken(process, TOKEN_QUERY, &token)) return FALSE;
    DWORD actual = 0, flag = 0;
    union { TOKEN_APPCONTAINER_INFORMATION info; BYTE bytes[512]; } id;
    union { TOKEN_GROUPS groups; BYTE bytes[512]; } caps;
    BOOL ok = GetTokenInformation(token, TokenIsAppContainer, &flag, sizeof(flag), &actual) && flag &&
        GetTokenInformation(token, TokenAppContainerSid, &id, sizeof(id), &actual) &&
        id.info.TokenAppContainer && EqualSid(id.info.TokenAppContainer, expected) &&
        GetTokenInformation(token, TokenCapabilities, &caps, sizeof(caps), &actual) &&
        caps.groups.GroupCount == 0;
    CloseHandle(token);
    return ok;
}
static int run(PSID sid, const wchar_t *scratch) {
    // Environment strings are sorted, with a second NUL at the end.
    int n = swprintf(childEnv, CAP,
        L"ComSpec=%ls\\cmd.exe%lcHOME=%ls%lcLOCALAPPDATA=%ls%lcPATH=%ls;%ls%lc"
        L"SystemRoot=%ls%lcTEMP=%ls%lcTMP=%ls%lcUSERPROFILE=%ls%lcwindir=%ls%lc",
        systemDir, 0, scratch, 0, scratch, 0, systemDir, windows, 0,
        windows, 0, scratch, 0, scratch, 0, scratch, 0, windows, 0);
    if (n <= 0 || n >= CAP - 1) return REFUSED;
    HANDLE group = CreateJobObjectW(NULL, NULL);
    if (!group) return REFUSED;
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    HANDLE streams[3] = {0};
    DWORD ids[] = {STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE};
    SIZE_T size = 0;
    LPPROC_THREAD_ATTRIBUTE_LIST attrs = NULL;
    BOOL initialized = FALSE;
    DWORD code = REFUSED;
    if (!SetInformationJobObject(group, JobObjectExtendedLimitInformation, &limits, sizeof(limits))) goto done;
    for (int i = 0; i < 3; ++i) {
        HANDLE src = GetStdHandle(ids[i]);
        if (!src || src == INVALID_HANDLE_VALUE) {
            SECURITY_ATTRIBUTES sa = {sizeof(sa), NULL, TRUE};
            streams[i] = CreateFileW(L"NUL", i ? GENERIC_WRITE : GENERIC_READ,
                FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, NULL);
            if (streams[i] == INVALID_HANDLE_VALUE) goto done;
        } else if (!DuplicateHandle(GetCurrentProcess(), src, GetCurrentProcess(),
                       &streams[i], 0, TRUE, DUPLICATE_SAME_ACCESS)) goto done;
    }
    SECURITY_CAPABILITIES caps = {sid, NULL, 0, 0};
    InitializeProcThreadAttributeList(NULL, 3, 0, &size);
    if (!size || !(attrs = malloc(size))) goto done;
    initialized = InitializeProcThreadAttributeList(attrs, 3, 0, &size);
    // Assign the job at creation, even if the parent is cancelled before resume.
    if (!initialized ||
        !UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES, &caps, sizeof(caps), NULL, NULL) ||
        !UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, streams, sizeof(streams), NULL, NULL) ||
        !UpdateProcThreadAttribute(attrs, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, &group, sizeof(group), NULL, NULL)) goto done;
    STARTUPINFOEXW si = {0};
    si.StartupInfo.cb = sizeof(si);
    si.lpAttributeList = attrs;
    si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    si.StartupInfo.hStdInput = streams[0];
    si.StartupInfo.hStdOutput = streams[1];
    si.StartupInfo.hStdError = streams[2];
    PROCESS_INFORMATION child = {0};
    if (!CreateProcessW(image, line, NULL, NULL, TRUE, EXTENDED_STARTUPINFO_PRESENT |
        CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | CREATE_SUSPENDED, childEnv,
        scratch, &si.StartupInfo, &child)) goto done;
    BOOL member = FALSE;
    if (isolated(child.hProcess, sid) && IsProcessInJob(child.hProcess, group, &member) &&
        member && ResumeThread(child.hThread) == 1 && WaitForSingleObject(child.hProcess, INFINITE) == WAIT_OBJECT_0) {
        if (!GetExitCodeProcess(child.hProcess, &code)) code = REFUSED;
    } else {
        TerminateProcess(child.hProcess, REFUSED);
    }
    CloseHandle(child.hThread);
    CloseHandle(child.hProcess);
done:
    // End every descendant before deleting the temporary profile.
    TerminateJobObject(group, REFUSED);
    CloseHandle(group);
    for (int i = 0; i < 3; ++i)
        if (streams[i] && streams[i] != INVALID_HANDLE_VALUE) CloseHandle(streams[i]);
    if (initialized) DeleteProcThreadAttributeList(attrs);
    free(attrs);
    return (int)code;
}
int wmain(int argc, wchar_t **argv) {
    BOOL probe = argc == 2 && !wcscmp(argv[1], L"--probe");
    if (!probe && (argc < 3 || wcscmp(argv[1], L"--"))) return 64;
    UINT sl = GetSystemDirectoryW(systemDir, CAP), wl = GetWindowsDirectoryW(windows, CAP);
    if (!sl || sl >= CAP || !wl || wl >= CAP) return REFUSED;
    if (probe) {
        if (swprintf(image, CAP, L"%ls\\cmd.exe", systemDir) <= 0 ||
            swprintf(line, CAP, L"\"%ls\" /d /q /c exit 0", image) <= 0) return REFUSED;
    } else {
        const wchar_t *file = argv[2];
        size_t len = wcslen(file);
        if (len < 7 || len >= CAP || !((file[0] >= L'A' && file[0] <= L'Z') ||
            (file[0] >= L'a' && file[0] <= L'z')) || file[1] != L':' || file[2] != L'\\' ||
            wcschr(file+2, L':') || _wcsicmp(file + len - 4, L".exe")) return REFUSED;
        wcscpy(image, file);
        for (int i = 2; i < argc; ++i) if (!append(argv[i])) return REFUSED;
    }
    unsigned char nonce[16];
    if (BCryptGenRandom(NULL, nonce, sizeof(nonce), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) return REFUSED;
    wchar_t name[48] = L"AgenC.Core.";
    for (int i = 0; i < 16; ++i) swprintf(name + 11 + 2*i, 3, L"%02x", (unsigned)nonce[i]);
    PSID sid = NULL;
    if (FAILED(CreateAppContainerProfile(name, name, L"AgenC isolated command", NULL, 0, &sid))) return REFUSED;
    PWSTR sidText = NULL, scratch = NULL;
    int code = REFUSED;
    if (ConvertSidToStringSidW(sid, &sidText) && SUCCEEDED(GetAppContainerFolderPath(sidText, &scratch)) &&
        scratch && *scratch) code = run(sid, scratch);
    CoTaskMemFree(scratch);
    LocalFree(sidText);
    FreeSid(sid);
    for (int retry = 0; retry < 5; retry++) {
        if (SUCCEEDED(DeleteAppContainerProfile(name))) {
            if (probe && code == 0) puts("agenc-appcontainer-v1");
            return code;
        }
        Sleep(100);
    }
    fputs("Could not remove the temporary AgenC command profile.\n", stderr);
    return REFUSED;
}
