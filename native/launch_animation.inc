    static auto launchRecord(const fs::path& root,DWORD dockPid){
        return root/L"data"/L"tmp"/(L"native-starting-"+std::to_wstring(dockPid)+L".json");
    }
    static std::string processStamp(HANDLE process){
        FILETIME created,exit,kernel,user;
        if(!GetProcessTimes(process,&created,&exit,&kernel,&user))return {};
        ULARGE_INTEGER value;value.LowPart=created.dwLowDateTime;value.HighPart=created.dwHighDateTime;
        return std::to_string(value.QuadPart);
    }
    void saveStarting(){
        if(safe)return;
        auto file=launchRecord(root,GetCurrentProcessId());
        if(launchProcesses.empty()){DeleteFileW(file.c_str());return;}
        Json entries=Json::Array{};
        for(auto& process:launchProcesses){
            Json row=Json::Object{};row["pid"]=(long long)process.pid;row["created"]=processStamp(process.process);
            entries.items().push_back(row);
        }
        try{atomicWrite(file,entries.dump());}catch(const std::exception& e){log(e.what());}
    }
    // If the Dock exits before the requested application creates its main
    // window, the existing watchdog completes the unminimize with no activation.
    static void finishStarting(const fs::path& root,DWORD dockPid){
        auto file=launchRecord(root,dockPid);std::vector<std::pair<DWORD,HANDLE>> waiting;
        try{
            auto entries=Json::parse(readFile(file));
            for(auto& row:entries.items()){
                DWORD pid=(DWORD)row["pid"].num();auto stamp=row["created"].str();
                HANDLE p=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE,FALSE,pid);
                if(!p)continue;
                if(!stamp.empty()&&processStamp(p)==stamp)waiting.emplace_back(pid,p);
                else CloseHandle(p);
            }
        }catch(...){}
        DeleteFileW(file.c_str());
        auto until=now()+45000;
        while(!waiting.empty()&&now()<until){
            for(auto it=waiting.begin();it!=waiting.end();){
                bool exited=WaitForSingleObject(it->second,0)!=WAIT_TIMEOUT;
                HWND h=exited?nullptr:launchedWindow(it->first);
                if(!h&&!exited){++it;continue;}
                if(h&&IsIconic(h))ShowWindowAsync(h,SW_SHOWNOACTIVATE);
                CloseHandle(it->second);it=waiting.erase(it);
            }
            if(!waiting.empty())Sleep(500);
        }
        for(auto& item:waiting)CloseHandle(item.second);
    }
    bool startMinimized(const std::wstring& path){
        auto extension=lower(fs::path(path).extension().wstring());
        if(extension!=L".exe"&&extension!=L".lnk")return false;
        auto target=resolve(path);
        if(target.exe.empty()||lower(fs::path(target.exe).extension().wstring())!=L".exe")return false;
        auto exePath=fs::path(target.exe);
        if(!exePath.is_absolute()||GetDriveTypeW(exePath.root_path().c_str())!=DRIVE_FIXED)return false;
        auto zoneMarked=[](const std::wstring& name){
            HANDLE marker=CreateFileW((name+L":Zone.Identifier").c_str(),GENERIC_READ,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,
                nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS,nullptr);
            if(marker==INVALID_HANDLE_VALUE){auto error=GetLastError();return error!=ERROR_FILE_NOT_FOUND&&error!=ERROR_PATH_NOT_FOUND;}
            CloseHandle(marker);return true;
        };
        if(zoneMarked(path)||(extension==L".lnk"&&zoneMarked(target.exe)))return false;
        // The high word contains the Windows version only for a GUI executable.
        // Shell documents, console programs and protocol/application brokers keep
        // their own window activation behavior.
        if(!HIWORD(SHGetFileInfoW(target.exe.c_str(),0,nullptr,0,SHGFI_EXETYPE)))return false;
        if(extension==L".lnk"){
            ComPtr<IShellLinkW> link;ComPtr<IPersistFile> file;ComPtr<IShellLinkDataList> dataList;DWORD flags=0;int show=SW_SHOWNORMAL;WORD hotkey=0;
            if(FAILED(CoCreateInstance(CLSID_ShellLink,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&link)))||
                FAILED(link.As(&file))||FAILED(file->Load(path.c_str(),STGM_READ))||
                FAILED(link->GetShowCmd(&show))||show!=SW_SHOWNORMAL||FAILED(link->GetHotkey(&hotkey))||hotkey||FAILED(link.As(&dataList))||
                FAILED(dataList->GetFlags(&flags))||(flags&(SLDF_RUNAS_USER|SLDF_HAS_DARWINID|SLDF_HAS_EXP_SZ)))return false;
        }
        // An existing single-instance app can forward the request to a hidden
        // tray window. Never change its initial show command.
        auto name=fs::path(target.exe).filename().wstring();
        HANDLE snapshot=CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0);
        if(snapshot==INVALID_HANDLE_VALUE)return false;
        PROCESSENTRY32W process={sizeof(process)};
        bool fresh=Process32FirstW(snapshot,&process)!=FALSE;
        if(fresh)do{
            if(!_wcsicmp(name.c_str(),process.szExeFile)){fresh=false;break;}
        }while(Process32NextW(snapshot,&process));
        CloseHandle(snapshot);if(!fresh)return false;
        // Preserve shortcuts' working directory/arguments and the Shell's
        // elevation, attachment and app-compat checks.
        HWND foreground=GetForegroundWindow();
        SHELLEXECUTEINFOW info={sizeof(info)};
        info.fMask=SEE_MASK_NOCLOSEPROCESS|SEE_MASK_NOASYNC;info.lpFile=path.c_str();info.lpVerb=L"open";info.nShow=SW_SHOWMINNOACTIVE;
        if(!ShellExecuteExW(&info))throw std::runtime_error("Cannot open "+utf8(path));
        if(info.hProcess){
            DWORD pid=GetProcessId(info.hProcess);
            wchar_t image[32768]={};DWORD length=(DWORD)std::size(image);
            if(pid&&QueryFullProcessImageNameW(info.hProcess,0,image,&length)&&pathKey(image)==pathKey(target.exe)){
                auto started=now();launchProcesses.push_back({info.hProcess,pid,started,started,foreground,true});saveStarting();
            }else CloseHandle(info.hProcess);
        }
        return true;
    }
    void launchApplication(const std::wstring& path){
        if(animation.active&&animation.ownPanel)finishAnimation();
        if(motion()&&startMinimized(path))return;
        if(lower(path).rfind(L"shell:appsfolder\\",0)==0)launch(L"explorer.exe",path);
        else launch(path);
    }
    static HWND launchedWindow(DWORD pid){
        struct Match{DWORD pid;HWND window=nullptr;};
        Match match{pid};
        EnumWindows([](HWND h,LPARAM data)->BOOL{
            auto& match=*(Match*)data;DWORD owner=0;GetWindowThreadProcessId(h,&owner);
            if(owner!=match.pid||!IsWindowVisible(h))return TRUE;
            auto ex=GetWindowLongPtrW(h,GWL_EXSTYLE);
            if(ex&(WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE))return TRUE;
            if(GetWindow(h,GW_OWNER)&&!(ex&WS_EX_APPWINDOW)&&!IsIconic(h))return TRUE;
            DWORD cloaked=0;DwmGetWindowAttribute(h,DWMWA_CLOAKED,&cloaked,sizeof(cloaked));
            if(cloaked)return TRUE;
            match.window=h;return FALSE;
        },(LPARAM)&match);
        return match.window;
    }
    void noticeLaunchWindow(HWND h){
        if(launchProcesses.empty())return;
        DWORD pid=0;GetWindowThreadProcessId(h,&pid);
        for(auto& item:launchProcesses)if(item.pid==pid&&item.nextCheck==UINT64_MAX)item.nextCheck=0;
    }
    void updateLaunching(uint64_t n,bool closing=false){
        for(auto it=launchProcesses.begin();it!=launchProcesses.end();){
            auto& item=*it;
            bool exited=WaitForSingleObject(item.process,0)!=WAIT_TIMEOUT;
            if(n<item.nextCheck&&!closing&&!exited){++it;continue;}
            HWND h=exited?nullptr:launchedWindow(item.pid);
            if(exited||(h&&!IsIconic(h))){
                CloseHandle(item.process);it=launchProcesses.erase(it);saveStarting();continue;
            }
            if(h){
                bool presenting=(animation.active&&animation.target==h)||pendingRestore==h;
                // Keep launches queued through a short panel close or another restore.
                // Bound the wait so a busy renderer cannot hold an app indefinitely.
                bool defer=item.animate&&motion()&&(animation.active||pendingRestore)&&n-item.started<1200;
                if(closing||(!presenting&&!defer)){
                    HWND foreground=GetForegroundWindow();
                    if(closing||!item.animate||!motion()||animation.active||pendingRestore||
                        (foreground&&foreground!=item.foreground&&foreground!=h&&!appWindow(foreground)))
                        ShowWindowAsync(h,SW_SHOWNOACTIVATE);
                    else restore(h);
                    item.animate=false;
                }
                // Give our restore (including capture and animation) a chance
                // to complete. If it was canceled, deliver without taking focus.
                item.nextCheck=n+100;++it;continue;
            }
            // Stop attempting an effect for a slow starter. Still deliver the
            // requested window when it appears or discard the exited process.
            if(n-item.started>10000)item.animate=false;
            // Late launches are noticed by normal window events. A process
            // which never opens a window needs no polling of the desktop.
            item.nextCheck=item.animate?n+60:UINT64_MAX;++it;
        }
        if(pendingRestore&&(closing||n-pendingRestoreAt>550)){
            HWND h=pendingRestore;pendingRestore=nullptr;DWORD pid=0;GetWindowThreadProcessId(h,&pid);
            if(pid==pendingRestorePid&&IsIconic(h)&&IsWindowVisible(h)){
                // pendingRestore is only armed by an explicit restore request, so a
                // foreground change during the wait must not strand the window.
                if(closing||!motion())ShowWindowAsync(h,SW_SHOWNOACTIVATE);
                else focus(h);
            }
        }
    }
    bool updateGridHover(float frameDtSeconds){bool changed=false;gridAnimating=false;HWND under=GetAncestor(WindowFromPoint(cursor),GA_ROOT);float gridBlend=1.f-std::exp(-frameDtSeconds/0.0449f);
        for(Window*w:{&panel,&stack}){int target=-1;if(w->h&&IsWindowVisible(w->h)&&under==w->h&&!(w==&panel&&appDragging)&&flag("dockMagnify")){POINT p=cursor;ScreenToClient(w->h,&p);for(auto&hit:gridHits[w->kind])if(contains(hit.rect,p.x/w->scale,p.y/w->scale)){target=hit.index;break;}}
            if(target>=0)gridZoom.try_emplace({w->kind,target},0.f);bool repaint=false;for(auto it=gridZoom.begin();it!=gridZoom.end();){if(it->first.first!=w->kind){++it;continue;}float desired=it->first.second==target?1.f:0.f;float&value=it->second;float before=value;value+=(desired-value)*gridBlend;if(std::abs(desired-value)<.006f)value=desired;if(value!=before){gridAnimating=true;repaint=true;}if(value==0)it=gridZoom.erase(it);else ++it;}if(repaint){paint(*w);changed=true;}
        }return changed;
    }
