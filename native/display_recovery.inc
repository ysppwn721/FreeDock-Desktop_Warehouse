    // The dock owns display/power recovery. Broadcasts also reach every panel;
    // coalesce them without repeatedly removing our AppBar reservation.
    void invalidateCapture(){
        ++captureEpoch;pendingMinimize=nullptr;snapshots.clear();warmShot=Screenshot{};captureBackoffWindow=nullptr;captureBackoffCode=S_OK;captureBackoffUntil=0;captureBackoffFailures=0;lastCaptureFailureLog=0;
        if(captureTrimPending)return;
        captureTrimPending=true;
        captureWorker.add([this]{windowCapture.release();post([this]{captureTrimPending=false;captureDeviceHeld=false;});});
    }
    void prepareDisplayRecovery(){
        if(animation.active)finishAnimation();hidePreview();hideOverview();
        cancelAppDrag(false);sliderDrag=0;sliderValue=-1;screen().drag=-1;screen().dragging=false;
        if(HWND capture=GetCapture();capture&&appWindow(capture))ReleaseCapture();
        closePopovers();gridZoom.clear();gridAnimating=false;
        invalidateCapture();lastCaptureAttempt=now();genie.reset();
        for(auto*d:shellDisplays()){d->dockRegionRect={-1,-1,-1,-1};d->dockLabelRect={};d->hover=-1;d->hoverMix=0;d->edgeAt=d->lastDockOver=0;d->lastActive=nullptr;d->drag=-1;d->dragging=false;d->fullscreen=false;}oldCursor={};active=lastForeground=nullptr;screen().fullscreen=false;
        pacing(false);
    }
    void suspendDisplay(){clearTaskProgress();
        if(quitting||systemSuspended)return;
        systemSuspended=true;recoveryPending=false;recoveryInProgress=false;recoveryWaitingSince=0;
        ++wakeGeneration;++recoverySerial;prepareDisplayRecovery();
        for(auto*d:shellDisplays()){ShowWindow(d->dock.h,SW_HIDE);ShowWindow(d->top.h,SW_HIDE);}
        log("display suspended");dump();
    }
    void scheduleDisplayRecovery(bool wake=false){
        if(quitting)return;
        if(systemSuspended&&!wake)return;
        if(wake&&!systemSuspended&&!recoveryPending)++wakeGeneration;
        systemSuspended=false;uint64_t n=now();bool first=!recoveryPending;
        if(!recoveryPending){
            recoveryStarted=n;recoveryAt=0;recoveryInProgress=true;recoveryPending=true;recoveryWaitingSince=0;
            ++recoverySerial;prepareDisplayRecovery();
        }
        recoveryAt=std::min(std::max(recoveryAt,n+(wake?650:300)),recoveryStarted+2500);
        recoveryGraphics=recoveryGraphics||wake;
        // Keep the primary menu anchored even if the old monitor vanished.
        for(auto*d:shellDisplays())d->taskbarPos=0;lastInputPoll=lastQuick=lastStatus=0;
        if(first){log(wake?"display resume queued":"display change queued");dump();}
    }
    void placeAnchored(Window&w,RECT bounds,int logicalHeight){
        bool previous=placingAnchors;placingAnchors=true;
        auto place=[&]{int height=std::min((int)(bounds.bottom-bounds.top),(int)std::lround(logicalHeight*w.scale));int y=w.kind==0?bounds.bottom-height:bounds.top;
            RECT current={};GetWindowRect(w.h,&current);
            if(current.left!=bounds.left||current.top!=y||current.right!=bounds.right||current.bottom!=y+height)
                SetWindowPos(w.h,HWND_TOPMOST,bounds.left,y,bounds.right-bounds.left,height,SWP_NOACTIVATE|SWP_NOOWNERZORDER);
        };
        place();float scale=w.display&&w.display->fixture?w.display->fixtureScale:GetDpiForWindow(w.h)/96.f;
        if(scale>0&&scale!=w.scale){w.scale=scale;w.surface->scale=scale;w.surface->pw=w.surface->ph=0;}
        place(); // WM_DPICHANGED can have updated scale synchronously above.
        placingAnchors=previous;paint(w);
    }
    void clampPanel(Window&w){
        if(!w.h||!w.surface||!IsWindowVisible(w.h))return;
        MONITORINFO mi={sizeof(mi)};if(!GetMonitorInfoW(MonitorFromWindow(w.h,MONITOR_DEFAULTTONEAREST),&mi))return;
        RECT r={};GetWindowRect(w.h,&r);auto work=mi.rcWork;
        if(flag("topbarEnabled")&&(mi.dwFlags&MONITORINFOF_PRIMARY))work.top=std::max(work.top,mi.rcMonitor.top+(int)(30*screen().top.scale));
        int width=std::min((int)(r.right-r.left),(int)(work.right-work.left));
        int height=std::min((int)(r.bottom-r.top),(int)(work.bottom-work.top));
        if(width<=0||height<=0)return;
        int x=std::clamp((int)r.left,(int)work.left,(int)work.right-width),y=std::clamp((int)r.top,(int)work.top,(int)work.bottom-height);
        if(x!=r.left||y!=r.top||width!=r.right-r.left||height!=r.bottom-r.top)
            SetWindowPos(w.h,nullptr,x,y,width,height,SWP_NOACTIVATE|SWP_NOZORDER);
        if(&w==&panel&&search){MoveWindow(search,(int)(310*w.scale),(int)(27*w.scale),1,1,TRUE);}
        paint(w);
    }
    bool displayDeviceLost(){
        BOOL valid=TRUE;HRESULT hr=graphics.composition->CheckDeviceState(&valid);
        return FAILED(graphics.d3d->GetDeviceRemovedReason())||FAILED(hr)||!valid;
    }
    void resetDisplayGraphics(){
        bool replace=forceGraphicsReset||displayDeviceLost();forceGraphicsReset=false;
        if(replace){
            // Build the replacement first so a failed driver allocation leaves
            // the old objects available for the next explicit recovery.
            Graphics replacement;
            ++iconEpoch;iconPending.clear();iconRetryAt.clear();icons.clear();iconLastUsed.clear();customIconReady.clear();recycleEmptyIcon.Reset();recycleFullIcon.Reset();wallpaper.Reset();trayBitmaps.clear();dockArtwork=DockArtwork{};genie.reset();
            for(Window*w:graphicsWindows())w->surface.reset();
            graphics=std::move(replacement);
            for(Window*w:graphicsWindows())if(w->h){w->surface=std::make_unique<Surface>(graphics);w->surface->attach(w->h,w->scale);}
            loadRecycleIcons();for(auto&i:screen().items)requestIcon(i.path);++graphicsResets;
        }else if(recoveryGraphics){
            // DWM can replace its composition surfaces on resume even while the
            // D3D device is healthy. Recreate buffers without recreating HWNDs.
            for(Window*w:graphicsWindows())if(w->surface){w->surface->invalidate();w->surface->failed=false;}
        }
        recoveryGraphics=false;
    }
    void finishDisplayRecovery(){
        if(!recoveryPending||systemSuspended||quitting)return;
        recoveryPending=false;auto serial=recoverySerial;++recoveryCount;
        try{resetDisplayGraphics();}catch(const std::exception&e){log(std::string("display graphics recovery: ")+e.what());}
        reconcileDisplays();merge();for(auto*d:shellDisplays()){DisplayScope scope(*this,d);chooseMonitor(true);placeTop();}
        for(Window*w:{&panel,&stack,&options,&notifications})clampPanel(*w);
        shellTaskbars=explorerTaskbars();lastTaskbar=lastTaskbarRepair=taskbarRepairAt=taskbarRepairAfter=dockYieldUntil=0;taskbarRepairPending=false;taskbarRepairDegraded=false;taskbarRepairFailures=0;taskbarPresenceKnown=false;taskbarPresenceArmed=false;taskbarPresenceHwnd=nullptr;
        if(safe||!initialized){completeDisplayRecovery(serial);return;}
        // Keep recoveryInProgress while the helper re-registers top-bar AppBars and
        // applies the work area; the syncSystem callback calls completeDisplayRecovery(serial).
        recoveryWaitingSince=now();
        syncSystem(true);
    }
    void completeDisplayRecovery(uint64_t serial){
        if(serial!=recoverySerial||systemSuspended||quitting||recoveryPending||!recoveryInProgress)return;
        recoveryInProgress=false;recoveryWaitingSince=0;
        // Do not blindly show the Dock here: after a DPI change, wake or
        // Explorer restart the real taskbar is often visible again. Decide from
        // live Shell state exactly like shellSessionTick does, then show only
        // when the Dock actually owns the screen edge.
        uint64_t nowMs=now();
        shellTaskbars=explorerTaskbars();lastTaskbar=nowMs;
        bool replace=!safe&&!quitting&&flag("dockReplaceTaskbar");
        bool taskbarVisible=refreshTaskbarPresence(nowMs,true);
        shellDockSuppressed=dockMustYieldToTaskbar(nativeTraySession(),replace,taskbarVisible)||(replace&&nowMs<dockYieldUntil);
        for(auto*d:shellDisplays()){DisplayScope scope(*this,d);d->reveal=d->revealTarget=0;chooseMonitor(true);placeTop();ShowWindow(d->dock.h,shellDockSuppressed?SW_HIDE:SW_SHOWNOACTIVATE);d->topShown=flag("topbarEnabled");ShowWindow(d->top.h,d->topShown?SW_SHOWNOACTIVATE:SW_HIDE);}
        placeNotifications();refreshTasks();pacing(false);
        log("display recovery complete count="+std::to_string(recoveryCount));dump();
    }
    void dumpDisplay(Json&j){
        j["displaySuspended"]=systemSuspended;j["displayRecovery"]=recoveryInProgress;j["displayRecoveryPending"]=recoveryPending;
        j["displayRecoveryCount"]=recoveryCount;j["wakeGeneration"]=(long long)wakeGeneration;j["captureEpoch"]=(long long)captureEpoch.load();
        j["graphicsResets"]=graphicsResets;j["fastPacing"]=fastPacing;j["systemSyncs"]=systemSyncs;
        j["dockScale"]=screen().dock.scale;j["topScale"]=screen().top.scale;
        for(auto pair:{std::make_pair("dockBounds",screen().dock.h),std::make_pair("topBounds",screen().top.h)}){
            RECT r={};GetWindowRect(pair.second,&r);Json bounds=Json::Object{};bounds["left"]=(int)r.left;bounds["top"]=(int)r.top;bounds["right"]=(int)r.right;bounds["bottom"]=(int)r.bottom;j[pair.first]=bounds;
        }
    }
