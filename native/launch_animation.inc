    fs::path openingRecord(){return data/L"tmp"/(L"native-opening-"+std::to_wstring(GetCurrentProcessId())+L".json");}
    bool maskOpening(Animation&a){
        HWND h=a.target;a.oldEx=GetWindowLongPtrW(h,GWL_EXSTYLE);
        if(a.oldEx&WS_EX_LAYERED){if(!GetLayeredWindowAttributes(h,&a.oldColor,&a.oldAlpha,&a.oldAlphaFlags))return false;}
        Json record=Json::Object{};record["hwnd"]=(long long)(intptr_t)h;record["pid"]=(int)a.targetPid;record["transition"]=a.oldTransition!=FALSE;record["ex"]=(long long)a.oldEx;record["alphaFlags"]=(long long)a.oldAlphaFlags;record["alpha"]=(int)a.oldAlpha;record["color"]=(long long)a.oldColor;
        try{atomicWrite(openingRecord(),record.dump());}catch(...){return false;}
        SetLastError(0);
        if(!(a.oldEx&WS_EX_LAYERED)){SetWindowLongPtrW(h,GWL_EXSTYLE,a.oldEx|WS_EX_LAYERED);if(GetLastError()!=0){DeleteFileW(openingRecord().c_str());return false;}}
        if(!SetLayeredWindowAttributes(h,0,0,LWA_ALPHA)){if(!(a.oldEx&WS_EX_LAYERED))SetWindowLongPtrW(h,GWL_EXSTYLE,a.oldEx);DeleteFileW(openingRecord().c_str());return false;}
        a.masked=true;return true;
    }
    void unmaskOpening(Animation&a){
        if(!a.masked)return;DWORD pid=0;GetWindowThreadProcessId(a.target,&pid);
        if(IsWindow(a.target)&&pid==a.targetPid){if(a.oldEx&WS_EX_LAYERED)SetLayeredWindowAttributes(a.target,a.oldColor,a.oldAlpha,a.oldAlphaFlags);else SetWindowLongPtrW(a.target,GWL_EXSTYLE,GetWindowLongPtrW(a.target,GWL_EXSTYLE)&~WS_EX_LAYERED);RedrawWindow(a.target,nullptr,nullptr,RDW_INVALIDATE|RDW_FRAME);}
        a.masked=false;
    }
    void cancelOpening(){
        pendingLaunch.active=false;KillTimer(primary.dock.h,4);
        if(openingMask.masked){DWORD pid=0;GetWindowThreadProcessId(openingMask.target,&pid);unmaskOpening(openingMask);if(pid==openingMask.targetPid)DwmSetWindowAttribute(openingMask.target,DWMWA_TRANSITIONS_FORCEDISABLED,&openingMask.oldTransition,sizeof(BOOL));DwmFlush();DeleteFileW(openingRecord().c_str());}
        openingMask=Animation{};
    }
    bool prepareOpening(HWND h){
        if(openingMask.masked)return openingMask.target==h;
        if(!supportsOpeningMask(h))return false;
        auto&a=openingMask;a=Animation{};a.target=h;GetWindowThreadProcessId(h,&a.targetPid);
        DwmGetWindowAttribute(h,DWMWA_TRANSITIONS_FORCEDISABLED,&a.oldTransition,sizeof(BOOL));
        if(!maskOpening(a)){a=Animation{};return false;}
        BOOL yes=TRUE;DwmSetWindowAttribute(h,DWMWA_TRANSITIONS_FORCEDISABLED,&yes,sizeof(yes));DwmFlush();return true;
    }
    RECT launchOrigin(const std::wstring&path){for(auto&i:screen().items)if(pathKey(i.path)==pathKey(path)){int size=(int)(iconSize()*screen().dock.scale);int cx=windowX(screen().dock)+(int)((i.hit.left+i.hit.right)*screen().dock.scale/2),y=screen().monitor.rcMonitor.bottom-size-20;return RECT{cx-size/2,y,cx+size/2,y+size};}int size=(int)(iconSize()*screen().dock.scale),cx=(screen().monitor.rcMonitor.left+screen().monitor.rcMonitor.right)/2,y=screen().monitor.rcMonitor.bottom-size-20;return RECT{cx-size/2,y,cx+size/2,y+size};}
    void revealAnimated(HWND h){
        cancelOpening();if(!motion()){focus(h);return;}pendingLaunch=LaunchRequest{};pendingLaunch.active=true;pendingLaunch.at=now();pendingLaunch.ticket=++launchSerial;pendingLaunch.expected=h;GetWindowThreadProcessId(h,&pendingLaunch.expectedPid);pendingLaunch.origin=targetRect(h);pendingLaunch.target.exe=exeOf(h);
        // Mask before restoring: capture still reads the HWND's own compositor
        // content while the desktop never sees its full-sized first frame.
        if(!prepareOpening(h)){cancelOpening();focus(h);return;}
        log("opening track existing hwnd="+std::to_string((intptr_t)h));focus(h);SetTimer(primary.dock.h,4,16,nullptr);openingTick();
    }
    void launchFamily(){
        auto&p=pendingLaunch;if(now()-p.familyAt<200)return;p.familyAt=now();
        HANDLE snapshot=CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0);if(snapshot==INVALID_HANDLE_VALUE)return;
        PROCESSENTRY32W entry={sizeof(entry)};std::vector<std::pair<DWORD,DWORD>> parents;
        if(Process32FirstW(snapshot,&entry))do{parents.emplace_back(entry.th32ProcessID,entry.th32ParentProcessID);}while(Process32NextW(snapshot,&entry));CloseHandle(snapshot);
        for(int i=0;i<8;++i){bool added=false;for(auto&pair:parents)if(p.family.count(pair.second)&&!p.family.count(pair.first)){p.family.insert(pair.first);added=true;}if(!added)break;}
    }
    void launchAnimated(const std::wstring&path,RECT origin={}){
        if(animation.active)finishAnimation();cancelOpening();pendingLaunch=LaunchRequest{};pendingLaunch.at=now();pendingLaunch.ticket=++launchSerial;bool packaged=lower(path).rfind(L"shell:appsfolder\\",0)==0;pendingLaunch.target=resolve(path);pendingLaunch.origin=origin.right>origin.left?origin:launchOrigin(path);pendingLaunch.active=motion();
        if(pendingLaunch.active)for(auto&t:listTasks()){if(!t.minimized)pendingLaunch.visible.insert(t.h);if(!pendingLaunch.target.exe.empty()&&pathKey(t.exe)==pathKey(pendingLaunch.target.exe)){DWORD pid=0;GetWindowThreadProcessId(t.h,&pid);pendingLaunch.family.insert(pid);}}
        std::wstring packagedArgs=packaged?path:L"";SHELLEXECUTEINFOW info={sizeof(info)};info.fMask=SEE_MASK_NOCLOSEPROCESS|SEE_MASK_FLAG_NO_UI;info.lpVerb=L"open";info.lpFile=packaged?L"explorer.exe":path.c_str();info.lpParameters=packaged?packagedArgs.c_str():nullptr;info.nShow=SW_SHOWNORMAL;
        if(!ShellExecuteExW(&info)){pendingLaunch.active=false;throw std::runtime_error("Cannot open "+utf8(path));}if(info.hProcess){if(!packaged){pendingLaunch.pid=GetProcessId(info.hProcess);pendingLaunch.family.insert(pendingLaunch.pid);}CloseHandle(info.hProcess);}log("opening track launch pid="+std::to_string(pendingLaunch.pid)+" target="+utf8(pendingLaunch.target.exe));if(pendingLaunch.active){SetTimer(primary.dock.h,4,16,nullptr);openingTick();}
    }
    bool launchWindow(HWND h){
        if(!h||appWindow(h)||!IsWindowVisible(h)||IsIconic(h)||pendingLaunch.visible.count(h)||IsHungAppWindow(h))return false;
        LONG ex=GetWindowLongW(h,GWL_EXSTYLE);if(ex&(WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE)||titleOf(h).empty())return false;
        DWORD pid=0;GetWindowThreadProcessId(h,&pid);if(pendingLaunch.expected)return h==pendingLaunch.expected&&pid==pendingLaunch.expectedPid;
        if(pendingLaunch.pid&&pendingLaunch.pid==pid||pendingLaunch.family.count(pid))return true;
        if(!pendingLaunch.target.exe.empty()&&pathKey(exeOf(h))==pathKey(pendingLaunch.target.exe))return true;
        if(!pendingLaunch.target.appId.empty()){HANDLE process=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);if(process){UINT32 count=0;GetApplicationUserModelId(process,&count,nullptr);if(count&&count<32768){std::wstring appId(count,0);if(GetApplicationUserModelId(process,&count,&appId[0])==ERROR_SUCCESS){appId.resize(count-1);CloseHandle(process);return lower(appId)==lower(pendingLaunch.target.appId);}}CloseHandle(process);}}
        return false;
    }
    void openingTick(){
        if(!pendingLaunch.active||quitting){cancelOpening();return;}if(now()-pendingLaunch.at>12000){log("opening timeout target="+utf8(pendingLaunch.target.exe));cancelOpening();return;}if(animation.active)return;
        launchFamily();HWND h=GetForegroundWindow();
        // Shell launchers and single-instance apps sometimes publish their
        // window without activating it. Focus only a matching new/restored
        // window from this explicit launch request before capturing it.
        if(!launchWindow(h)){
            HWND candidate=nullptr;if(pendingLaunch.expected)candidate=pendingLaunch.expected;
            else {std::pair<App*,HWND*> context{this,&candidate};EnumWindows([](HWND window,LPARAM lp)->BOOL{auto self=(std::pair<App*,HWND*>*)lp;if(self->first->launchWindow(window)){*self->second=window;return FALSE;}return TRUE;},(LPARAM)&context);}
            if(candidate&&launchWindow(candidate))h=candidate;else return;
        }
        RECT r={};GetWindowRect(h,&r);if(r.right-r.left<180||r.bottom-r.top<100)return;
        if(captureBusy)return;if(!prepareOpening(h)){cancelOpening();focus(h);return;}if(GetForegroundWindow()!=h)focus(h);auto ticket=pendingLaunch.ticket;auto origin=pendingLaunch.origin;
        requestCapture(h,[this,h,ticket,origin](Screenshot shot){
            if(!pendingLaunch.active||pendingLaunch.ticket!=ticket)return;
            if(animation.active||!shot.valid(h)){log("opening fallback: window-only capture unavailable");cancelOpening();return;}
            pendingLaunch.active=false;KillTimer(primary.dock.h,4);active=h;
            try{beginAnimation(h,shot,true,true,origin);remember(std::move(shot));}
            catch(...){if(animation.active)finishAnimation();cancelOpening();throw;}
        });
    }
    bool updateGridHover(){bool changed=false;gridAnimating=false;HWND under=GetAncestor(WindowFromPoint(cursor),GA_ROOT);
        for(Window*w:{&panel,&stack}){int target=-1;if(w->h&&IsWindowVisible(w->h)&&under==w->h&&!(w==&panel&&appDragging)&&flag("dockMagnify")){POINT p=cursor;ScreenToClient(w->h,&p);for(auto&hit:gridHits[w->kind])if(contains(hit.rect,p.x/w->scale,p.y/w->scale)){target=hit.index;break;}}
            if(target>=0)gridZoom.try_emplace({w->kind,target},0.f);bool repaint=false;for(auto it=gridZoom.begin();it!=gridZoom.end();){if(it->first.first!=w->kind){++it;continue;}float desired=it->first.second==target?1.f:0.f;float&value=it->second;float before=value;value+=(desired-value)*.30f;if(std::abs(desired-value)<.006f)value=desired;if(value!=before){gridAnimating=true;repaint=true;}if(value==0)it=gridZoom.erase(it);else ++it;}if(repaint){paint(*w);changed=true;}
        }return changed;
    }
