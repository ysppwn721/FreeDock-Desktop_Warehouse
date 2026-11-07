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
        helper(L"native-tray open",[this](std::string raw){
            auto result=parseOr(raw);
            if(nativeTrayPhase!=NativeTrayPhase::Opening)return;
            log("native tray open: "+raw);
            if(!result["ok"].boolean()||!result["opened"].boolean()){closeNativeTray();return;}
            nativeTrayPhase=NativeTrayPhase::Open;nativeTrayAt=now();dump();
        });
    }
    void closeNativeTray(){
        if(!nativeTraySession()||nativeTrayPhase==NativeTrayPhase::Closing)return;
        nativeTrayPhase=NativeTrayPhase::Closing;hideDockForShell();dump();
        helper(flag("dockReplaceTaskbar")?L"native-tray close":L"native-tray close --keep-taskbar",[this](std::string raw){
            log("native tray close: "+raw);
            nativeTrayPhase=NativeTrayPhase::Idle;nativeTrayMissingAt=0;
            shellTaskbars=explorerTaskbars();lastTaskbar=now();dump();
        });
    }
    void shellSessionTick(uint64_t n){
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
        // Keep the Dock hidden until Explorer has processed the asynchronous hide.
        shellDockSuppressed=nativeTraySession()||(replace&&visible);
        if(shellDockSuppressed)hideDockForShell();
        if(replace&&visible&&!nativeTraySession()&&!taskbarRepairPending&&n-lastTaskbarRepair>800){
            taskbarRepairPending=true;lastTaskbarRepair=n;
            helper(L"taskbar-hide",[this](std::string){taskbarRepairPending=false;});
        }
    }
