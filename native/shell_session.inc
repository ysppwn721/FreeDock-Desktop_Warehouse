    bool nativeTraySession()const{return nativeTrayPhase!=NativeTrayPhase::Idle;}
    void hideDockForShell(){
        shellDockSuppressed=true;
        hidePreview();for(auto*d:shellDisplays()){d->reveal=d->revealTarget=d->hoverMix=0;d->hover=-1;d->edgeAt=d->lastDockOver=0;ShowWindow(d->dock.h,SW_HIDE);}
    }
    void openNativeTray(){
        if(safe)return;
        if(nativeTraySession()){closeNativeTray();return;}
        nativeTrayPhase=NativeTrayPhase::Opening;nativeTrayAt=now();nativeTrayMissingAt=0;
        closePopovers();hideDockForShell();dump();
        helper(flag("dockReplaceTaskbar")?L"native-tray open":L"native-tray open --keep-taskbar",[this](std::string raw){
            auto result=parseOr(raw);
            if(nativeTrayPhase!=NativeTrayPhase::Opening)return;
            log("native tray open: "+raw);
            if(!result["ok"].boolean()||!result["opened"].boolean()){
                std::string error=result["error"].str();
                closeNativeTray();
                // A failed automatic open used to close silently. Tell the user to tap the
                // tray arrow/icon again; the toast lives on the Dock, which returns on close.
                if(error=="NO_FLYOUT")message(L"系统托盘未能自动展开，请再点一次托盘图标");
                else if(error=="NO_BUTTON")message(L"暂未找到隐藏的托盘图标，请在任务栏设置里让图标显示出来");
                else if(error=="NO_TRAY"||error=="NO_TRAY_DOCKED")message(L"系统任务栏暂未就绪，请稍后再点一次托盘图标");
                return;
            }
            nativeTrayPhase=NativeTrayPhase::Open;nativeTrayAt=now();dump();
        });
    }
    void closeNativeTray(){
        if(!nativeTraySession()||nativeTrayPhase==NativeTrayPhase::Closing)return;
        nativeTrayPhase=NativeTrayPhase::Closing;nativeTrayAt=now();hideDockForShell();dump();
        helper(flag("dockReplaceTaskbar")?L"native-tray close":L"native-tray close --keep-taskbar",[this](std::string raw){
            log("native tray close: "+raw);
            nativeTrayPhase=NativeTrayPhase::Idle;nativeTrayMissingAt=0;
            shellTaskbars=explorerTaskbars();lastTaskbar=now();taskbarRepairAfter=0;taskbarPresenceKnown=false;taskbarPresenceHwnd=nullptr;dump();
        });
    }
    // Explorer can rebuild or restart its taskbar at any time. Re-read the
    // handles when a cached HWND died, not only on the periodic refresh.
    static constexpr uint64_t TaskbarPresenceCacheMs=64;
    // Short cache for the DWM cloak/rect/monitor queries. Event hooks and state
    // transitions invalidate it immediately; polling without changes does only
    // one geometry probe per ~64ms instead of on every 16ms heartbeat.
    bool refreshTaskbarPresence(uint64_t n,bool force=false){
        if(!force&&taskbarPresenceKnown&&n>=taskbarPresenceAt&&n-taskbarPresenceAt<TaskbarPresenceCacheMs)return taskbarPresenceVisible;
        bool alive=!shellTaskbars.empty();
        for(HWND h:shellTaskbars)if(!IsWindow(h)){alive=false;break;}
        if(force||!alive||n-lastTaskbar>1600||shellTaskbars.empty()){lastTaskbar=n;shellTaskbars=explorerTaskbars();}
        bool visible=false,armed=false;HWND visibleHandle=nullptr;
        for(HWND h:shellTaskbars){
            if(shellTaskbarOnscreen(h)){visible=true;visibleHandle=h;break;}
            if(shellTaskbarArmed(h))armed=true;
        }
        taskbarPresenceKnown=true;taskbarPresenceVisible=visible;taskbarPresenceArmed=armed;taskbarPresenceAt=n;taskbarPresenceHwnd=visibleHandle;
        return visible;
    }
    static constexpr uint64_t TaskbarRepairTimeoutMs=12500;
    // After Explorer's taskbar goes away, keep the Dock hidden for a short grace
    // period. Without it a bar that re-appears right after a hide request made
    // the Dock toggle on/off (and look like both bars were visible together).
    static constexpr uint64_t TaskbarYieldGraceMs=450;
    uint64_t taskbarYieldRemaining(uint64_t n)const{return dockYieldUntil>n?dockYieldUntil-n:0;}
    void noteTaskbarRepairFailure(){
        ++taskbarRepairFailures;
        taskbarRepairDegraded=false;
        taskbarRepairAfter=now()+taskbarRepairRetryDelay(taskbarRepairFailures);
    }
    // Called when an Explorer taskbar window raises EVENT_OBJECT_SHOW. Explains
    // the 16-80 ms polling gap for free: the Dock is gone before the taskbar
    // slide-in animation is finished.
    void externalTaskbarShown(){
        if(safe||quitting||systemSuspended||recoveryInProgress||!flag("dockReplaceTaskbar"))return;
        uint64_t n=now();
        // A Shell show/hide/location event must bypass the short geometry cache.
        taskbarPresenceKnown=false;taskbarPresenceHwnd=nullptr;
        shellTaskbars=explorerTaskbars();lastTaskbar=n;
        bool visible=refreshTaskbarPresence(n,true);
        if(visible)dockYieldUntil=std::max(dockYieldUntil,n+TaskbarYieldGraceMs);
        shellSessionTick(n);
    }
    void shellSessionTick(uint64_t n){
        if((nativeTrayPhase==NativeTrayPhase::Opening||nativeTrayPhase==NativeTrayPhase::Closing)&&n-nativeTrayAt>15000){nativeTrayPhase=NativeTrayPhase::Idle;nativeTrayMissingAt=0;shellDockSuppressed=false;log("native tray request expired; dock input restored");}
        if(nativeTrayPhase==NativeTrayPhase::Open){
            if(nativeTrayFlyoutVisible())nativeTrayMissingAt=0;
            else{
                if(!nativeTrayMissingAt)nativeTrayMissingAt=n;
                // Right-click menus can outlive the flyout. Let their callbacks finish.
                GUITHREADINFO gui={sizeof(gui)};DWORD thread=GetWindowThreadProcessId(GetForegroundWindow(),nullptr);
                bool shellMenu=thread&&GetGUIThreadInfo(thread,&gui)&&(gui.flags&(GUI_INMENUMODE|GUI_POPUPMENUMODE));
                if(!shellMenu&&n-nativeTrayMissingAt>180)closeNativeTray();
            }
            if(n-nativeTrayAt>120000)closeNativeTray();
        }
        bool visible=refreshTaskbarPresence(n);
        // "visible" is an on-screen taskbar (Dock must yield). "armed" is the
        // offscreen-but-visible auto-hide strip: Dock may own the edge, but the
        // replacement-mode helper must hide it so Explorer cannot win the next
        // bottom-edge hover and show the system taskbar instead of the Dock.
        bool armed=taskbarPresenceArmed&&!visible;
        bool replace=!safe&&!quitting&&flag("dockReplaceTaskbar");
        // Replacement mode owns the screen edge whenever Explorer's taskbar is
        // onscreen, independent of remote-compat, initialization or retries.
        // While initialized is still false the Dock also yields (there is no
        // helper yet to hide the real taskbar) and the hide request is deferred.
        if(!replace||nativeTraySession()){
            taskbarRepairPending=false;taskbarRepairAt=0;taskbarRepairFailures=0;taskbarRepairDegraded=false;taskbarRepairAfter=0;dockYieldUntil=0;
        }else if(!visible){
            taskbarRepairPending=false;taskbarRepairAt=0;taskbarRepairFailures=0;taskbarRepairDegraded=false;taskbarRepairAfter=0;
        }else{
            dockYieldUntil=std::max(dockYieldUntil,n+TaskbarYieldGraceMs);
            if(taskbarRepairPending&&n-taskbarRepairAt>TaskbarRepairTimeoutMs){
                // The request is still queued or the helper never answered. The
                // callback is ignored once pending is cleared, so a late hide can
                // never be mistaken for success of a newer request.
                taskbarRepairPending=false;taskbarRepairAt=0;
                log("taskbar hide request timed out attempt="+std::to_string(taskbarRepairFailures+1));
                noteTaskbarRepairFailure();
            }
        }
        uint64_t grace=replace?taskbarYieldRemaining(n):0;
        shellDockSuppressed=dockMustYieldToTaskbar(nativeTraySession(),replace,visible)||grace!=0;
        if(shellDockSuppressed)hideDockForShell();
        if(replace&&initialized&&(visible||armed)&&!nativeTraySession()&&!taskbarRepairPending&&n>=taskbarRepairAfter&&n-lastTaskbarRepair>800){
            taskbarRepairPending=true;taskbarRepairAt=n;lastTaskbarRepair=n;auto requestAt=taskbarRepairAt;
            if(armed&&!visible)log("taskbar auto-hide strip armed; disarming");
            helper(L"taskbar-hide",[this,requestAt](std::string raw){
                if(!taskbarRepairPending||taskbarRepairAt!=requestAt)return;
                taskbarRepairPending=false;taskbarRepairAt=0;
                if(taskbarRepairSucceeded(raw)){
                    taskbarRepairFailures=0;taskbarRepairDegraded=false;taskbarRepairAfter=0;
                }else{
                    log("taskbar hide failed: "+(raw.empty()?std::string("no response"):raw));
                    noteTaskbarRepairFailure();
                    log("taskbar hide retry in "+std::to_string(taskbarRepairAfter-now())+"ms attempt="+std::to_string(taskbarRepairFailures));
                }
            });
        }
    }
