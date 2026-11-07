#pragma once

// The tray host also owns a Shell_TrayWnd. Only Explorer's windows are Shell UI.
inline DWORD explorerShellPid(){DWORD pid=0;GetWindowThreadProcessId(GetShellWindow(),&pid);return pid;}
inline bool explorerWindow(HWND h,DWORD shellPid){
    DWORD pid=0;GetWindowThreadProcessId(h,&pid);return shellPid&&pid==shellPid;
}
inline std::vector<HWND> explorerTaskbars(){
    struct Search{DWORD pid;std::vector<HWND> windows;} search{explorerShellPid(),{}};
    EnumWindows([](HWND h,LPARAM p)->BOOL{
        auto&s=*(Search*)p;if(!explorerWindow(h,s.pid))return TRUE;
        wchar_t name[80]={};GetClassNameW(h,name,80);
        if(!wcscmp(name,L"Shell_TrayWnd")||!wcscmp(name,L"Shell_SecondaryTrayWnd"))s.windows.push_back(h);
        return TRUE;
    },(LPARAM)&search);return search.windows;
}
inline bool shellTaskbarOnscreen(HWND h){
    if(!IsWindow(h)||!IsWindowVisible(h))return false;
    DWORD cloaked=0;DwmGetWindowAttribute(h,DWMWA_CLOAKED,&cloaked,sizeof(cloaked));if(cloaked)return false;
    RECT r={},intersection={};if(!GetWindowRect(h,&r))return false;
    MONITORINFO mi={sizeof(mi)};if(!GetMonitorInfoW(MonitorFromWindow(h,MONITOR_DEFAULTTONEAREST),&mi))return false;
    // Auto-hide keeps a thin activation strip at the monitor edge.
    return IntersectRect(&intersection,&r,&mi.rcMonitor)&&intersection.right-intersection.left>4&&intersection.bottom-intersection.top>4;
}
inline bool nativeTrayFlyoutVisible(){
    DWORD pid=explorerShellPid();
    for(auto name:{L"TopLevelWindowForOverflowXamlIsland",L"NotifyIconOverflowWindow"})
        for(HWND h=nullptr;(h=FindWindowExW(nullptr,h,name,nullptr));)
            if(explorerWindow(h,pid)&&IsWindowVisible(h))return true;
    return false;
}
