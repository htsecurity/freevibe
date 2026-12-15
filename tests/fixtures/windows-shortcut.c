/* Isolated integration test helper, not part of either app.
 * Validate the two actual NSIS shell links. Optionally open one in the empty
 * CrossOver trial and close just that new process after its window is ready.
 * No global input, screenshots of the desktop or inspection of other programs. */
#define COBJMACROS
#define WIN32_LEAN_AND_MEAN
#define _WIN32_WINNT 0x0601
#include <windows.h>
#include <shlobj.h>
#include <shellapi.h>
#include <wchar.h>
#include <stdio.h>
static const wchar_t *exe=L"C:\\users\\crossover\\AppData\\Local\\Programs\\Freevibe\\Freevibe.exe";
static const wchar_t *desktop=L"C:\\users\\crossover\\Desktop\\Freevibe.lnk";
static const wchar_t *start=L"C:\\users\\crossover\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Freevibe.lnk";
static HWND mainWindow;
static DWORD pid;

// Some ShellExecute implementations honour SEE_MASK_NOCLOSEPROCESS but still
// return NULL for a .lnk. Accept only the newly opened, unique main window
// whose executable and exact local launch time both match our trial.
static HANDLE candidateProcess;
static DWORD candidateCount;
static ULONGLONG launched;
static BOOL CALLBACK findCandidate(HWND w,LPARAM data){
    (void)data;
    if(!IsWindowVisible(w)||GetWindow(w,GW_OWNER))return TRUE;
    DWORD current=0;GetWindowThreadProcessId(w,&current);
    if(!current)return TRUE;
    HANDLE p=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE,FALSE,current);
    if(!p)return TRUE;
    wchar_t image[1024]={0};DWORD length=1024;
    FILETIME creation,stop,kernel,user;
    int match=QueryFullProcessImageNameW(p,0,image,&length)&&!_wcsicmp(image,exe)
       &&GetProcessTimes(p,&creation,&stop,&kernel,&user);
    if(match){
        ULONGLONG birth=((ULONGLONG)creation.dwHighDateTime<<32)|creation.dwLowDateTime;
        match=birth+20000000ULL>=launched&&birth<=launched+180000000ULL;
    }
    wchar_t kind[60];RECT rect;
    if(match&&GetClassNameW(w,kind,60)&&!wcscmp(kind,L"Chrome_WidgetWin_1")&&
       GetClientRect(w,&rect)&&rect.right>=500&&rect.bottom>=400){
        ++candidateCount;
        if(!candidateProcess){candidateProcess=p;return TRUE;}
    }
    CloseHandle(p);return TRUE;
}

static int validLink(const wchar_t *link){
    IShellLinkW *shortcut=NULL;
    IPersistFile *file=NULL;
    int valid=0;
    if(FAILED(CoCreateInstance(&CLSID_ShellLink,NULL,CLSCTX_INPROC_SERVER,&IID_IShellLinkW,(void**)&shortcut)))return 0;
    if(SUCCEEDED(IShellLinkW_QueryInterface(shortcut,&IID_IPersistFile,(void**)&file))){
        wchar_t target[MAX_PATH]={0}, args[4096]={0};
        if(SUCCEEDED(IPersistFile_Load(file,link,STGM_READ))&&
           SUCCEEDED(IShellLinkW_GetPath(shortcut,target,MAX_PATH,NULL,SLGP_RAWPATH))&&
           SUCCEEDED(IShellLinkW_GetArguments(shortcut,args,4096))&&
           !_wcsicmp(target,exe)&&args[0]==0) valid=1;
        IPersistFile_Release(file);
    }
    IShellLinkW_Release(shortcut);
    return valid;
}

static BOOL CALLBACK findWindow(HWND window,LPARAM data){
    (void)data;
    DWORD current=0;GetWindowThreadProcessId(window,&current);
    if(current!=pid||!IsWindowVisible(window)||GetWindow(window,GW_OWNER))return TRUE;
    wchar_t kind[60];
    RECT rect;
    if(!GetClassNameW(window,kind,60)||wcscmp(kind,L"Chrome_WidgetWin_1")||!GetClientRect(window,&rect))return TRUE;
    if(rect.right<500||rect.bottom<400)return TRUE;
    mainWindow=window;
    return FALSE;
}

// Print only the client area of the test app to an offscreen bitmap. Empty or
// monochrome surfaces are not treated as visual evidence.
static int render(const wchar_t *path) {
    RECT area;DWORD current=0;GetWindowThreadProcessId(mainWindow,&current);
    if(current!=pid||!GetClientRect(mainWindow,&area)||area.right<500||area.bottom<350||area.right>3840||area.bottom>2400)return 0;
    int w=area.right,h=area.bottom;
    BITMAPINFO info={0};
    info.bmiHeader.biSize=sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth=w;info.bmiHeader.biHeight=-h;
    info.bmiHeader.biPlanes=1;info.bmiHeader.biBitCount=32;info.bmiHeader.biCompression=BI_RGB;
    DWORD size=w*h*4;
    info.bmiHeader.biSizeImage=size;
    HDC dc=CreateCompatibleDC(NULL);
    unsigned char *pixels=NULL;
    HBITMAP buffer=CreateDIBSection(dc,&info,DIB_RGB_COLORS,(void**)&pixels,NULL,0);
    if(!buffer){DeleteDC(dc);return 0;}
    HGDIOBJ original=SelectObject(dc,buffer);
    int ok=0;
    memset(pixels,0,size);
    if(PrintWindow(mainWindow,dc,PW_CLIENTONLY|2)){
        unsigned bright=0,dark=0;
        for(DWORD i=0;i<size;i+=4){
            unsigned y=(pixels[i]+pixels[i+1]+pixels[i+2])/3;
            bright+=y>182;dark+=y<86;
        }
        if(bright>size/430&&dark>size/430){
            HANDLE file=CreateFileW(path,GENERIC_WRITE,0,NULL,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,NULL);
            if(file!=INVALID_HANDLE_VALUE){
                DWORD written=0;
                BITMAPFILEHEADER hdr={0};
                hdr.bfType=0x4d42;hdr.bfOffBits=sizeof(hdr)+sizeof(info.bmiHeader);hdr.bfSize=hdr.bfOffBits+size;
                ok=WriteFile(file,&hdr,sizeof(hdr),&written,NULL)&&
                   WriteFile(file,&info.bmiHeader,sizeof(info.bmiHeader),&written,NULL)&&
                   WriteFile(file,pixels,size,&written,NULL)&&written==size;
                CloseHandle(file);
            }
        }
    }
    SelectObject(dc,original);DeleteObject(buffer);DeleteDC(dc);return ok;
}
int wmain(int argc, wchar_t **argv){
    wchar_t path[1024]={0}, proof[50]={0};
    if(!GetModuleFileNameW(NULL,path,1024)||_wcsicmp(path,L"C:\\Freevibe QA\\VerificarAcceso.exe"))return 5;
    if(!GetEnvironmentVariableW(L"FV_TEST_VISIBLE",proof,50)||wcscmp(proof,L"FreevibeQA-061"))return 6;
    if(!GetEnvironmentVariableW(L"USERPROFILE",path,1024)||_wcsicmp(path,L"C:\\users\\crossover"))return 7;
    if(FAILED(CoInitializeEx(NULL,COINIT_APARTMENTTHREADED)))return 8;
    if(!validLink(start)||!validLink(desktop))return 9;
    puts("Shell links verified. Both target Freevibe.exe with no arguments.");fflush(stdout);
    if(argc==1){CoUninitialize();return 0;}
    int first=!wcscmp(argv[1],L"desktop");
    if(argc!=2||(!first&&wcscmp(argv[1],L"start")))return 10;
    SHELLEXECUTEINFOW open={sizeof(open)};
    open.fMask=SEE_MASK_NOCLOSEPROCESS|SEE_MASK_NOASYNC|SEE_MASK_FLAG_NO_UI;
    open.lpVerb=L"open";open.lpFile=first?desktop:start;open.nShow=SW_SHOWNOACTIVATE;
    FILETIME started; GetSystemTimeAsFileTime(&started);
    launched=((ULONGLONG)started.dwHighDateTime<<32)|started.dwLowDateTime;
    wchar_t saved[32]={0};
    if(GetEnvironmentVariableW(L"FV_TEST_OPENED",saved,32)){
        ULONGLONG stamp=wcstoull(saved,NULL,10);
        if(stamp<1600000000ULL||stamp>4000000000ULL)return 18;
        ULONGLONG known=(stamp+11644473600ULL)*10000000ULL;
        if(known>launched||launched-known>9000000000ULL)return 19;
        launched=known;
    }else if(!ShellExecuteExW(&open))return 11;
    if(!open.hProcess){
        for(int tick=0;tick<340&&!candidateProcess;tick++){
            EnumWindows(findCandidate,0);
            if(!candidateProcess)Sleep(140);
        }
        if(candidateCount!=1||!candidateProcess)return 20;
        open.hProcess=candidateProcess;
        puts("Visible own window matched by path and launch time.");
    }
    pid=GetProcessId(open.hProcess);
    DWORD length=1024;
    if(!pid||!QueryFullProcessImageNameW(open.hProcess,0,path,&length)||_wcsicmp(path,exe))return 12;
    int ready=0;
    for(int tick=0;tick<340&&!ready;tick++){
        if(WaitForSingleObject(open.hProcess,0)==WAIT_OBJECT_0)return 13;
        EnumWindows(findWindow,0);
        wchar_t title[260]={0};
        if(mainWindow&&GetWindowTextW(mainWindow,title,260)>0)
            ready=wcsstr(title,L"Bienvenido")||wcsstr(title,L"Welcome")||wcsstr(title,L"freevibe");
        if(!ready)Sleep(140);
    }
    DWORD current=0;GetWindowThreadProcessId(mainWindow,&current);
    if(!mainWindow||pid!=current)return 14;
    Sleep(1800);
    int painted=render(first?L"C:\\Freevibe QA\\InicioEscritorio.bmp":L"C:\\Freevibe QA\\InicioMenu.bmp");
    printf("Visible own window, ready=%d, captured=%d\n",ready,painted);fflush(stdout);
    GetWindowThreadProcessId(mainWindow,&current);
    if(pid!=current||!PostMessageW(mainWindow,WM_CLOSE,0,0))return 15;
    if(WaitForSingleObject(open.hProcess,32000)!=WAIT_OBJECT_0)return 16;
    DWORD code=0;GetExitCodeProcess(open.hProcess,&code);CloseHandle(open.hProcess);
    CoUninitialize();printf("Exit %lu\n",code);return ready&&code==0?0:17;
}
