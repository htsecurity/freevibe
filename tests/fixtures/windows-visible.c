// Optional visual check only for our hidden test window in the disposable CrossOver prefix.
// Does not activate the window, bring it to the front, send input or access any other app.
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0601
#include <windows.h>
#include <wchar.h>
static DWORD own;
static HWND match;
static int matches;
static BOOL CALLBACK check(HWND window,LPARAM data){
    (void)data;
    DWORD pid=0;
    GetWindowThreadProcessId(window,&pid);
    if(pid!=own || GetWindow(window,GW_OWNER) || IsWindowVisible(window))return TRUE;
    wchar_t kind[60];
    RECT rect;
    if(!GetClassNameW(window,kind,60)||wcscmp(kind,L"Chrome_WidgetWin_1")||!GetWindowRect(window,&rect))return TRUE;
    if(rect.right-rect.left<630||rect.bottom-rect.top<470)return TRUE;
    match=window;matches++;
    return TRUE;
}
int wmain(int argc, wchar_t **argv){
    wchar_t path[1024]={0},proof[50]={0};
    if(argc!=2||!GetModuleFileNameW(NULL,path,1024)||_wcsicmp(path,L"C:\\Freevibe QA\\SoloMiVentana.exe"))return 5;
    if(!GetEnvironmentVariableW(L"FV_TEST_VISIBLE",proof,50)||wcscmp(proof,L"FreevibeQA-061"))return 6;
    own=(DWORD)wcstoul(argv[1],0,10);
    if(!own)return 7;
    HANDLE process=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,own);
    if(!process)return 8;
    DWORD count=1024;
    int valid=QueryFullProcessImageNameW(process,0,path,&count)&&!_wcsicmp(path,L"C:\\users\\crossover\\AppData\\Local\\Programs\\Freevibe\\Freevibe.exe");
    CloseHandle(process);
    if(!valid)return 9;
    EnumWindows(check,0);
    if(matches!=1)return matches>0?10:11;
    DWORD verify=0;GetWindowThreadProcessId(match,&verify);if(verify!=own)return 12;
    if(!SetWindowPos(match,HWND_BOTTOM,0,0,0,0,SWP_NOACTIVATE|SWP_SHOWWINDOW|SWP_NOMOVE|SWP_NOSIZE))return 13;
    return IsWindowVisible(match)?0:14;
}
