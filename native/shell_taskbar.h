#pragma once

// The tray host also owns a Shell_TrayWnd. Only Explorer's windows are Shell UI.
inline bool explorerProcess(DWORD pid){
    if(!pid||pid==GetCurrentProcessId())return false;
    HANDLE h=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);
    if(!h)return false;
    wchar_t path[1024]={};DWORD size=1024;
    bool ok=QueryFullProcessImageNameW(h,0,path,&size)&&size>0;
    CloseHandle(h);
    if(!ok)return false;
    const wchar_t* base=wcsrchr(path,L'\\');base=base?base+1:path;
    return _wcsicmp(base,L"explorer.exe")==0;
}
inline bool isTaskbarClass(HWND h){
    wchar_t name[80]={};if(!GetClassNameW(h,name,80))return false;
    return !wcscmp(name,L"Shell_TrayWnd")||!wcscmp(name,L"Shell_SecondaryTrayWnd");
}
inline DWORD explorerShellPid(){
    DWORD pid=0;HWND shell=GetShellWindow();
    if(shell)GetWindowThreadProcessId(shell,&pid);
    if(pid)return pid;
    // GetShellWindow can be null briefly while Explorer restarts. In that gap
    // find the new Explorer-owned taskbar directly instead of treating every
    // taskbar as gone (which used to let the Dock appear next to the new bar).
    struct Search{DWORD pid;}search{0};
    EnumWindows([](HWND h,LPARAM p)->BOOL{
        if(!isTaskbarClass(h))return TRUE;
        DWORD pid=0;GetWindowThreadProcessId(h,&pid);
        if(explorerProcess(pid)){((Search*)p)->pid=pid;return FALSE;}
        return TRUE;
    },(LPARAM)&search);
    return search.pid;
}
inline bool explorerWindow(HWND h,DWORD shellPid){
    DWORD pid=0;GetWindowThreadProcessId(h,&pid);return shellPid&&pid==shellPid;
}
inline bool isExplorerTaskbarWindow(HWND h){
    if(!h||!isTaskbarClass(h))return false;
    DWORD pid=0;GetWindowThreadProcessId(h,&pid);
    return explorerProcess(pid);
}
inline std::vector<HWND> explorerTaskbars(){
    struct Search{std::vector<HWND> windows;DWORD shellPid=0;} search{};
    search.shellPid=explorerShellPid();
    EnumWindows([](HWND h,LPARAM p)->BOOL{
        auto&s=*(Search*)p;
        if(!isTaskbarClass(h))return TRUE;
        DWORD pid=0;GetWindowThreadProcessId(h,&pid);
        if(pid==GetCurrentProcessId())return TRUE;
        if(explorerProcess(pid)||(s.shellPid&&pid==s.shellPid))s.windows.push_back(h);
        return TRUE;
    },(LPARAM)&search);return search.windows;
}
inline bool shellTaskbarOnscreen(HWND h){
    if(!IsWindow(h)||!IsWindowVisible(h))return false;
    DWORD cloaked=0;DwmGetWindowAttribute(h,DWMWA_CLOAKED,&cloaked,sizeof(cloaked));if(cloaked)return false;
    RECT r={},intersection={};if(!GetWindowRect(h,&r))return false;
    MONITORINFO mi={sizeof(mi)};if(!GetMonitorInfoW(MonitorFromWindow(h,MONITOR_DEFAULTTONEAREST),&mi))return false;
    if(!IntersectRect(&intersection,&r,&mi.rcMonitor))return false;
    int visibleW=intersection.right-intersection.left,visibleH=intersection.bottom-intersection.top;
    if(visibleW<=0||visibleH<=0)return false;
    // Auto-hide keeps a 2-DIP activation strip at the monitor edge. A fixed 4 px
    // threshold misfired at 250% DPI (5 px strip) and hid the Dock forever. Measure
    // the thickness along the taskbar's short axis against the window's DPI instead.
    double scale=1.0;UINT dpi=GetDpiForWindow(h);if(dpi>=96)scale=dpi/96.0;
    int minThickness=std::max(6,(int)std::lround(8.0*scale));
    bool horizontal=(r.right-r.left)>=(r.bottom-r.top);
    return (horizontal?visibleH:visibleW)>=minThickness;
}
// An auto-hide taskbar can be IsWindowVisible()==true while only its 2-DIP
// activation strip intersects the monitor. shellTaskbarOnscreen() correctly
// calls that state "not on screen" for side-by-side exclusion, but Explorer
// will still slide that armed strip up when the pointer reaches the bottom
// edge. Replacement mode must actively disarm it (helper taskbar-hide), not
// leave it waiting to steal the user's first hover from our Dock.
inline bool shellTaskbarArmed(HWND h){
    if(!h||!IsWindow(h)||!IsWindowVisible(h))return false;
    DWORD cloaked=0;if(SUCCEEDED(DwmGetWindowAttribute(h,DWMWA_CLOAKED,&cloaked,sizeof(cloaked)))&&cloaked)return false;
    RECT r={},intersection={};if(!GetWindowRect(h,&r))return false;
    MONITORINFO mi={sizeof(mi)};if(!GetMonitorInfoW(MonitorFromWindow(h,MONITOR_DEFAULTTONEAREST),&mi))return false;
    return IntersectRect(&intersection,&r,&mi.rcMonitor)&&intersection.right>intersection.left&&intersection.bottom>intersection.top;
}
inline bool nativeTrayFlyoutVisible(){
    DWORD pid=explorerShellPid();
    for(auto name:{L"TopLevelWindowForOverflowXamlIsland",L"NotifyIconOverflowWindow"})
        for(HWND h=nullptr;(h=FindWindowExW(nullptr,h,name,nullptr));)
            if(explorerWindow(h,pid)&&IsWindowVisible(h))return true;
    return false;
}
// Replacement mode has exactly one bar on screen: whenever Explorer's real
// taskbar is onscreen the Dock yields, independent of remote-compat or retries.
inline bool dockMustYieldToTaskbar(bool traySession,bool replaceActive,bool taskbarOnscreen){
    return traySession||(replaceActive&&taskbarOnscreen);
}
inline std::string trimTaskbarReply(const std::string&reply){
    auto first=reply.find_first_not_of(" \t\r\n"),last=reply.find_last_not_of(" \t\r\n");
    return first==std::string::npos?std::string():reply.substr(first,last-first+1);
}
inline bool taskbarRepairSucceeded(const std::string&reply){
    auto text=trimTaskbarReply(reply);
    if(text=="HIDDEN")return true;
    return parseOr(text)["ok"].boolean();
}
// Retry with bounded exponential backoff instead of giving up permanently.
inline uint64_t taskbarRepairRetryDelay(int failures){
    unsigned shift=failures<=1?0u:(unsigned)std::min(failures-1,4);
    return std::min<uint64_t>(8000,800ULL<<shift);
}
