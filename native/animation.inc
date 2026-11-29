    void requestCapture(HWND h,std::function<void(Screenshot)>done,bool minimized=false){
        auto requestedAt=now();
        if(!minimized&&captureBackoffWindow==h&&captureBackoffCode!=S_OK&&requestedAt<captureBackoffUntil){
            lastCaptureAttempt=requestedAt;done(Screenshot{});return;
        }
        captureBusy=true;lastCaptureAttempt=now();++capturesQueued;uint64_t epoch=captureEpoch;auto key=screen().key;
        captureWorker.add([this,h,done,epoch,key,minimized]{
            Screenshot shot;HRESULT failureCode=S_OK;if(epoch==captureEpoch)shot=minimized?windowCapture.grabMinimized(h):windowCapture.grab(h);
            auto failure=windowCapture.failure;failureCode=windowCapture.failureCode;
            if(!minimized&&epoch==captureEpoch&&(failure=="window changed during capture"||failure=="frame size changed"||failure=="surface bounds changed")){
                Sleep(16);
                if(epoch==captureEpoch){shot=windowCapture.grab(h);failure=windowCapture.failure;failureCode=windowCapture.failureCode;}
            }
            if(shot.pixels.empty())windowCapture.release();
            post([this,h,done,shot=std::move(shot),epoch,failure,failureCode,key]()mutable{
                --capturesQueued;captureBusy=capturesQueued>0;if(epoch!=captureEpoch||recoveryInProgress||systemSuspended||quitting)return;
                DisplayScope scope(*this,displayByKey(key));
                if(!shot.pixels.empty()){
                    captureDeviceHeld=true;++windowCaptures;captureBackoffWindow=nullptr;captureBackoffCode=S_OK;captureBackoffUntil=0;captureBackoffFailures=0;
                }else{
                    captureDeviceHeld=false;
                    if(safe&&IsIconic(h))log("minimized capture: "+failure);
                    if(failureCode!=S_OK){
                        if(captureBackoffWindow==h&&captureBackoffCode==failureCode)++captureBackoffFailures;else{captureBackoffWindow=h;captureBackoffCode=failureCode;captureBackoffFailures=1;}
                        auto delay=(uint64_t)5000<<std::min(captureBackoffFailures-1,2);captureBackoffUntil=now()+std::min<uint64_t>(delay,30000);
                        if(captureBackoffFailures==1||now()-lastCaptureFailureLog>15000){log("capture backoff: "+failure+" retryMs="+std::to_string(captureBackoffUntil-now()));lastCaptureFailureLog=now();}
                    }else if(now()-lastCaptureFailureLog>15000){log("capture unavailable: "+failure);lastCaptureFailureLog=now();}
                }
                done(std::move(shot));
            });
        },minimized);
    }
    void cacheMinimized(Screenshot shot){
        if(warmShot.hwnd==shot.hwnd)warmShot=Screenshot{};
        snapshots.erase(std::remove_if(snapshots.begin(),snapshots.end(),[&](auto& old){return old.hwnd==shot.hwnd||!old.valid(old.hwnd);}),snapshots.end());
        snapshots.push_front(std::move(shot));
        size_t bytes=0;
        for(auto it=snapshots.begin();it!=snapshots.end();++it){
            bytes+=it->pixels.size();
            if(bytes>12*1024*1024||it-snapshots.begin()>=6){snapshots.erase(it,snapshots.end());break;}
        }
    }
    void minimizeShot(HWND h,Screenshot shot,bool external){
        if(animation.active||!shot.valid(h))return;
        if(!external&&IsIconic(h))return;
        beginAnimation(h,shot,false);cacheMinimized(std::move(shot));
        if(!animation.active)return;
        if(!external){graphics.composition->WaitForCommitCompletion();DwmFlush();ShowWindowAsync(h,SW_MINIMIZE);}
        animation.started=now();animation.readyAt=now();
    }
    void minimize(HWND h,bool external=false){
        if(!IsWindow(h)||IsHungAppWindow(h)||animation.active||pendingMinimize==h)return;
        if(!external&&IsIconic(h))return;
        if(!motion()){if(!external)ShowWindowAsync(h,SW_MINIMIZE);return;}
        auto shot=snapshot(h);
        if(external){if(shot)minimizeShot(h,std::move(*shot),true);return;}
        if(shot&&now()-shot->at<500){minimizeShot(h,std::move(*shot),false);return;}
        DWORD pid=0;GetWindowThreadProcessId(h,&pid);
        pendingMinimize=h;requestCapture(h,[this,h,pid](Screenshot fresh){
            if(pendingMinimize!=h)return;
            pendingMinimize=nullptr;
            DWORD owner=0;GetWindowThreadProcessId(h,&owner);
            if(!pid||owner!=pid)return;
            if(!fresh.valid(h)){ShowWindowAsync(h,SW_MINIMIZE);return;}
            minimizeShot(h,std::move(fresh),false);
        });
    }
    void restore(HWND h){
        if(!IsWindow(h)||IsHungAppWindow(h))return;
        pendingMinimize=nullptr;
        if(pendingRestore==h)return;
        pendingRestore=nullptr;
        if(animation.active){
            if(animation.target==h&&animation.restore)return;
            finishAnimation();
        }
        if(!motion()||!IsIconic(h)){focus(h);return;}
        DWORD affinity=0;
        if(GetWindowDisplayAffinity(h,&affinity)&&affinity!=WDA_NONE){focus(h);return;}
        auto shot=snapshot(h);
        if(shot){restoreFrame(h,*shot);return;}
        DWORD pid=0;GetWindowThreadProcessId(h,&pid);
        pendingRestore=h;pendingRestorePid=pid;pendingRestoreForeground=GetForegroundWindow();pendingRestoreAt=now();
        auto request=++restoreRequest;
        requestCapture(h,[this,h,pid,request](Screenshot fresh){
            if(pendingRestore!=h||request!=restoreRequest)return;
            pendingRestore=nullptr;
            DWORD current=0;GetWindowThreadProcessId(h,&current);
            if(current!=pid||!IsWindowVisible(h)||!IsIconic(h))return;
            HWND foreground=GetForegroundWindow();
            if(foreground&&foreground!=pendingRestoreForeground&&foreground!=h&&!appWindow(foreground)){
                ShowWindowAsync(h,SW_SHOWNOACTIVATE);return;
            }
            if(!motion()||!fresh.valid(h)){focus(h);return;}
            restoreFrame(h,fresh);
        },true);
    }
    void restoreFrame(HWND h,const Screenshot& shot){
        if(animation.active)finishAnimation();
        try{beginAnimation(h,shot,true);}
        catch(const std::exception& e){if(animation.active)finishAnimation();log(e.what());}
        if(!animation.active)focus(h);
    }
    void beginAnimation(HWND h,const Screenshot&shot,bool restore){
        if(!shot.valid(h)||(restore&&!IsIconic(h)))return;
        WINDOWPLACEMENT placement={sizeof(placement)};
        if(!GetWindowPlacement(h,&placement))return;
        MONITORINFO mi={sizeof(mi)};
        if(!GetMonitorInfoW(MonitorFromWindow(h,MONITOR_DEFAULTTONEAREST),&mi))return;
        if(!genie)genie=std::make_unique<GenieRenderer>(graphics.d3d.Get());
        genie->upload(shot);
        auto destination=genieDestination(shot.rect,mi.rcMonitor,targetRect(h),IsZoomed(h)||(placement.flags&WPF_RESTORETOMAXIMIZED));
        startGenie(h,shot.rect,destination,restore,false);
    }
    bool beginPanelAnimation(Window& window,ID3D11ShaderResourceView* content,RECT bounds,RECT icon){
        if(!motion()||!content||IsRectEmpty(&bounds)||IsRectEmpty(&icon)||IsWindowVisible(window.h))return false;
        if(pendingRestore){HWND h=pendingRestore;DWORD pid=0;GetWindowThreadProcessId(h,&pid);pendingRestore=nullptr;if(pid==pendingRestorePid&&IsIconic(h))ShowWindowAsync(h,SW_SHOWNOACTIVATE);}
        if(animation.active)finishAnimation();
        if(!genie)genie=std::make_unique<GenieRenderer>(graphics.d3d.Get());
        genie->useImage(content);
        startGenie(window.h,bounds,{icon,GenieDirection::Down},true,true);
        return animation.active;
    }
    void startGenie(HWND h,RECT source,GenieDestination destination,bool restore,bool ownPanel){
        hidePreview();
        if(!flight.h)create(flight,100,100,WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE|WS_EX_TOPMOST|WS_EX_TRANSPARENT|WS_EX_NOREDIRECTIONBITMAP);
        animation=Animation{};auto&a=animation;
        a.active=true;a.restore=restore;a.ownPanel=ownPanel;a.target=h;a.foreground=GetForegroundWindow();GetWindowThreadProcessId(h,&a.targetPid);a.source=source;
        a.destination=destination.rect;a.direction=destination.direction;UnionRect(&a.bounds,&a.source,&a.destination);InflateRect(&a.bounds,2,2);
        a.started=now();a.readyAt=now();
        BOOL yes=TRUE;
        // Some Windows versions expose this attribute as set-only. Re-enable
        // the normal DWM transition at handoff when no prior value is available.
        if(!ownPanel){
            DwmGetWindowAttribute(h,DWMWA_TRANSITIONS_FORCEDISABLED,&a.oldTransition,sizeof(BOOL));
            a.transitionChanged=SUCCEEDED(DwmSetWindowAttribute(h,DWMWA_TRANSITIONS_FORCEDISABLED,&yes,sizeof(yes)));
            if(restore&&(!a.transitionChanged||!IsIconic(h))){finishAnimation();return;}
        }
        auto b=a.bounds;SetWindowPos(flight.h,HWND_TOPMOST,b.left,b.top,b.right-b.left,b.bottom-b.top,SWP_NOACTIVATE);flight.scale=1;flight.surface->scale=1;flight.surface->pw=0;flight.surface->resize(b.right-b.left,b.bottom-b.top);
        ShowWindow(flight.h,SW_SHOWNOACTIVATE);a.started=now();paint(flight);graphics.composition->WaitForCommitCompletion();DwmFlush();
        a.started=now();pacing(true);animationTimer=CreateWaitableTimerExW(nullptr,nullptr,2,TIMER_ALL_ACCESS);if(!animationTimer)animationTimer=CreateWaitableTimerW(nullptr,FALSE,nullptr);stopFrames=CreateEventW(nullptr,TRUE,FALSE,nullptr);LARGE_INTEGER due;due.QuadPart=-160000;SetWaitableTimer(animationTimer,&due,16,nullptr,nullptr,FALSE);
        frameThread=std::thread([this]{HANDLE waiters[]={stopFrames,animationTimer};while(WaitForMultipleObjects(2,waiters,FALSE,INFINITE)==WAIT_OBJECT_0+1){if(!framePosted.exchange(true))PostMessageW(primary.dock.h,WM_APP+6,0,0);}});
        ++animationCount;log(std::string(ownPanel?"animation panel ":"animation WGC/continuous ")+(restore?"restore ":"minimize ")+std::to_string((intptr_t)h));dump();
    }
    void drawAnimation(Surface&s){
        if(!animation.active||!genie)return;auto&a=animation;RECT r;GetClientRect(s.hwnd,&r);s.resize(r.right,r.bottom);graphics.context->SetTarget(nullptr);
        GenieRenderer::Params p={};p.viewport[0]=(float)s.pw;p.viewport[1]=(float)s.ph;
        p.source[0]=(float)(a.source.left-a.bounds.left);p.source[1]=(float)(a.source.top-a.bounds.top);p.source[2]=(float)(a.source.right-a.source.left);p.source[3]=(float)(a.source.bottom-a.source.top);
        p.destination[0]=(float)(a.destination.left-a.bounds.left);p.destination[1]=(float)(a.destination.top-a.bounds.top);p.destination[2]=(float)(a.destination.right-a.destination.left);p.destination[3]=(float)(a.destination.bottom-a.destination.top);
        float raw=std::clamp((now()-a.started)/(a.restore?430.f:480.f),0.f,1.f);p.motion[0]=a.restore?1-raw:raw;p.motion[1]=(float)a.direction;
        ComPtr<ID3D11Texture2D>target;check(s.swap->GetBuffer(0,IID_PPV_ARGS(&target)));genie->draw(target.Get(),p);check(s.swap->Present(0,0));check(graphics.composition->Commit());
    }
    void animationTick(){
        if(!animation.active)return;auto&a=animation;HWND h=a.target;DWORD pid=0;GetWindowThreadProcessId(h,&pid);
        bool vanished=!IsWindow(h)||pid!=a.targetPid||(!a.ownPanel&&!IsWindowVisible(h));
        if(vanished||IsHungAppWindow(h)){finishAnimation();return;}
        if(a.restore){
            HWND foreground=GetForegroundWindow();
            bool shown=a.ownPanel?IsWindowVisible(h):!IsIconic(h);
            if(shown||(foreground&&foreground!=a.foreground&&foreground!=h&&!appWindow(foreground))){
                finishAnimation();return;
            }
            if(!motion()){
                bool ownPanel=a.ownPanel;
                finishAnimation();
                if(!systemSuspended&&!recoveryInProgress){if(ownPanel)presentPanel();else focus(h);}
                return;
            }
        }
        uint64_t elapsed=now()-a.started;if(!a.restore&&!IsIconic(h)&&now()-a.readyAt>250){finishAnimation();return;}
        paint(flight);++a.frames;if(elapsed>=(a.restore?430:480)){
            if(a.ownPanel){finishAnimation();presentPanel();return;}
            if(a.restore){
                if(!a.waiting){
                    a.waiting=true;a.readyAt=now();graphics.composition->WaitForCommitCompletion();
                    ShowWindow(flight.h,SW_HIDE);
                    focus(h);
                }
                if(IsIconic(h)&&now()-a.readyAt<240)return;
            }
            finishAnimation();refreshTasks();
        }
    }
    void finishAnimation(){
        if(stopFrames){SetEvent(stopFrames);if(frameThread.joinable())frameThread.join();CloseHandle(stopFrames);stopFrames=nullptr;}if(animationTimer){CancelWaitableTimer(animationTimer);CloseHandle(animationTimer);animationTimer=nullptr;}framePosted=false;
        if(animation.transitionChanged&&IsWindow(animation.target)){DWORD pid=0;GetWindowThreadProcessId(animation.target,&pid);if(pid==animation.targetPid){DwmFlush();DwmSetWindowAttribute(animation.target,DWMWA_TRANSITIONS_FORCEDISABLED,&animation.oldTransition,sizeof(BOOL));}}
        if(flight.h)ShowWindow(flight.h,SW_HIDE);animationFramesLast=animation.frames;log("animation frames="+std::to_string(animation.frames));if(genie)genie->releaseImage();animation.active=false;
        if(flight.surface){flight.surface.reset();DestroyWindow(flight.h);flight.h=nullptr;}dump();
    }
