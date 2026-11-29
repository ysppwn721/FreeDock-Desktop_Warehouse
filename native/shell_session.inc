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
            if(!result["ok"].boolean()||!result["opened"].boolean()){closeNativeTray();return;}
            nativeTrayPhase=NativeTrayPhase::Open;nativeTrayAt=now();dump();
        });
    }
    void closeNativeTray(){
        if(!nativeTraySession()||nativeTrayPhase==NativeTrayPhase::Closing)return;
        nativeTrayPhase=NativeTrayPhase::Closing;nativeTrayAt=now();hideDockForShell();dump();
        helper(flag("dockReplaceTaskbar")?L"native-tray close":L"native-tray close --keep-taskbar",[this](std::string raw){
            log("native tray close: "+raw);
            nativeTrayPhase=NativeTrayPhase::Idle;nativeTrayMissingAt=0;
            shellTaskbars=explorerTaskbars();lastTaskbar=now();dump();
        });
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
        if(n-lastTaskbar>1600||shellTaskbars.empty()){lastTaskbar=n;shellTaskbars=explorerTaskbars();}
        bool visible=false;for(HWND h:shellTaskbars)if(shellTaskbarOnscreen(h)){visible=true;break;}
        bool replace=!safe&&initialized&&flag("dockReplaceTaskbar");
        // A helper request can be delayed or lose its completion callback. Never
        // let that leave the Dock hidden forever: expire the request and fall
        // back to a visible coexistence mode after a few consecutive failures.
        if(!replace||nativeTraySession()){
            taskbarRepairPending=false;taskbarRepairAt=0;taskbarRepairFailures=0;taskbarRepairDegraded=false;
        }else if(!visible){
            taskbarRepairPending=false;taskbarRepairAt=0;taskbarRepairFailures=0;taskbarRepairDegraded=false;
        }else if(taskbarRepairPending&&n-taskbarRepairAt>3500){
            taskbarRepairPending=false;taskbarRepairAt=0;++taskbarRepairFailures;
            log("taskbar hide request timed out attempt="+std::to_string(taskbarRepairFailures));
            if(taskbarRepairFailures>=3){taskbarRepairDegraded=true;log("taskbar hide degraded to coexistence");}
        }
        // Keep the Dock hidden only while Explorer is actually being repaired.
        shellDockSuppressed=nativeTraySession()||(replace&&visible&&!taskbarRepairDegraded&&!remoteMode);
        if(shellDockSuppressed)hideDockForShell();
        if(replace&&visible&&!nativeTraySession()&&!taskbarRepairDegraded&&!taskbarRepairPending&&n-lastTaskbarRepair>800){
            taskbarRepairPending=true;taskbarRepairAt=n;lastTaskbarRepair=n;auto requestAt=taskbarRepairAt;
            helper(L"taskbar-hide",[this,requestAt](std::string raw){
                if(!taskbarRepairPending||taskbarRepairAt!=requestAt)return;
                taskbarRepairPending=false;taskbarRepairAt=0;
                auto result=parseOr(raw);
                if(raw!="HIDDEN"&&!result["ok"].boolean()){
                    ++taskbarRepairFailures;log("taskbar hide failed: "+(raw.empty()?std::string("no response"):raw));
                    if(taskbarRepairFailures>=3){taskbarRepairDegraded=true;log("taskbar hide degraded to coexistence");}
                }
            });
        }
    }
