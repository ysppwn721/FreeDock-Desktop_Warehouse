    void requestCapture(HWND h,std::function<void(Screenshot)>done){
        auto requestedAt=now();
        if(captureBackoffWindow==h&&captureBackoffCode!=S_OK&&requestedAt<captureBackoffUntil){
            lastCaptureAttempt=requestedAt;done(Screenshot{});return;
        }
        captureBusy=true;lastCaptureAttempt=now();++capturesQueued;uint64_t epoch=captureEpoch;auto key=screen().key;
        captureWorker.add([this,h,done,epoch,key]{
            Screenshot shot;HRESULT failureCode=S_OK;if(epoch==captureEpoch)shot=windowCapture.grab(h);
            auto failure=windowCapture.failure;failureCode=windowCapture.failureCode;
            // A restored window can publish its final bounds one compositor
            // frame later. Discard the mismatched frame, then retry once using
            // the same HWND; never substitute pixels from the desktop.
            if(epoch==captureEpoch&&(failure=="window changed during capture"||failure=="frame size changed"||failure=="surface bounds changed")){
                Sleep(12);if(epoch==captureEpoch)shot=windowCapture.grab(h);failure=windowCapture.failure;failureCode=windowCapture.failureCode;
            }
            if(shot.pixels.empty())windowCapture.release();
            post([this,h,done,shot=std::move(shot),epoch,failure,failureCode,key]()mutable{
                --capturesQueued;captureBusy=capturesQueued>0;if(epoch!=captureEpoch||recoveryInProgress||systemSuspended||quitting)return;
                DisplayScope scope(*this,displayByKey(key));
                if(!shot.pixels.empty()){
                    captureDeviceHeld=true;++windowCaptures;captureBackoffWindow=nullptr;captureBackoffCode=S_OK;captureBackoffUntil=0;captureBackoffFailures=0;
                }else{
                    captureDeviceHeld=false;
                    if(failureCode!=S_OK){
                        if(captureBackoffWindow==h&&captureBackoffCode==failureCode)++captureBackoffFailures;else{captureBackoffWindow=h;captureBackoffCode=failureCode;captureBackoffFailures=1;}
                        auto delay=(uint64_t)5000<<std::min(captureBackoffFailures-1,2);captureBackoffUntil=now()+std::min<uint64_t>(delay,30000);
                        if(captureBackoffFailures==1||now()-lastCaptureFailureLog>15000){log("capture backoff: "+failure+" retryMs="+std::to_string(captureBackoffUntil-now()));lastCaptureFailureLog=now();}
                    }else if(now()-lastCaptureFailureLog>15000){log("capture unavailable: "+failure);lastCaptureFailureLog=now();}
                }
                done(std::move(shot));
            });
        });
    }
    void cacheMinimized(Screenshot shot){if(warmShot.hwnd==shot.hwnd)warmShot=Screenshot{};snapshots.clear();snapshots.push_front(std::move(shot));}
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
        if(pendingLaunch.active)cancelOpening();
        if(!external&&IsIconic(h))return;
        if(!motion()){if(!external)ShowWindowAsync(h,SW_MINIMIZE);return;}
        auto shot=snapshot(h);
        if(external){if(shot)minimizeShot(h,std::move(*shot),true);return;}
        if(shot&&now()-shot->at<500){minimizeShot(h,std::move(*shot),false);return;}
        pendingMinimize=h;requestCapture(h,[this,h](Screenshot fresh){pendingMinimize=nullptr;if(!fresh.valid(h)){log("animation fallback: window-only capture unavailable");if(IsWindow(h))ShowWindowAsync(h,SW_MINIMIZE);return;}minimizeShot(h,std::move(fresh),false);});
    }
    void restore(HWND h){if(!IsWindow(h)||IsHungAppWindow(h))return;if(animation.active)finishAnimation();cancelOpening();if(!motion()){focus(h);return;}auto s=snapshot(h);if(IsIconic(h)&&s){beginAnimation(h,*s,true);return;}revealAnimated(h);}
    void beginAnimation(HWND h,const Screenshot&shot,bool restore,bool opening=false,RECT origin={}){
        if(!shot.valid(h))return;hidePreview();
        if(!genie)genie=std::make_unique<GenieRenderer>(graphics.d3d.Get());genie->upload(shot);
        if(!flight.h)create(flight,100,100,WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE|WS_EX_TOPMOST|WS_EX_TRANSPARENT|WS_EX_NOREDIRECTIONBITMAP);
        animation=Animation{};auto&a=animation;
        if(opening&&openingMask.masked&&openingMask.target==h){a=openingMask;openingMask=Animation{};}
        a.active=true;a.restore=restore;a.opening=opening;a.target=h;GetWindowThreadProcessId(h,&a.targetPid);a.source=shot.rect;
        MONITORINFO mi={sizeof(mi)};GetMonitorInfoW(MonitorFromRect(&a.source,MONITOR_DEFAULTTONEAREST),&mi);
        WINDOWPLACEMENT placement={sizeof(placement)};GetWindowPlacement(h,&placement);
        auto destination=genieDestination(a.source,mi.rcMonitor,opening?origin:targetRect(h),IsZoomed(h)||(placement.flags&WPF_RESTORETOMAXIMIZED));
        a.destination=destination.rect;a.direction=destination.direction;UnionRect(&a.bounds,&a.source,&a.destination);InflateRect(&a.bounds,2,2);
        a.started=now();a.readyAt=now();if(!a.masked)DwmGetWindowAttribute(h,DWMWA_TRANSITIONS_FORCEDISABLED,&a.oldTransition,sizeof(BOOL));BOOL yes=TRUE;DwmSetWindowAttribute(h,DWMWA_TRANSITIONS_FORCEDISABLED,&yes,sizeof(yes));
        auto b=a.bounds;SetWindowPos(flight.h,HWND_TOPMOST,b.left,b.top,b.right-b.left,b.bottom-b.top,SWP_NOACTIVATE);flight.scale=1;flight.surface->scale=1;flight.surface->pw=0;flight.surface->resize(b.right-b.left,b.bottom-b.top);
        ShowWindow(flight.h,SW_SHOWNOACTIVATE);a.started=now();paint(flight);graphics.composition->WaitForCommitCompletion();DwmFlush();
        if(opening){if(!a.masked&&!maskOpening(a)){finishAnimation();return;}DwmFlush();++openingCount;}
        a.started=now();pacing(true);animationTimer=CreateWaitableTimerExW(nullptr,nullptr,2,TIMER_ALL_ACCESS);if(!animationTimer)animationTimer=CreateWaitableTimerW(nullptr,FALSE,nullptr);stopFrames=CreateEventW(nullptr,TRUE,FALSE,nullptr);LARGE_INTEGER due;due.QuadPart=-160000;SetWaitableTimer(animationTimer,&due,16,nullptr,nullptr,FALSE);
        frameThread=std::thread([this]{HANDLE waiters[]={stopFrames,animationTimer};while(WaitForMultipleObjects(2,waiters,FALSE,INFINITE)==WAIT_OBJECT_0+1){if(!framePosted.exchange(true))PostMessageW(primary.dock.h,WM_APP+6,0,0);}});
        ++animationCount;log(std::string("animation WGC/continuous ")+(opening?"opening ":restore?"restore ":"minimize ")+std::to_string((intptr_t)h));dump();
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
        if(!animation.active)return;auto&a=animation;HWND h=a.target;DWORD pid=0;GetWindowThreadProcessId(h,&pid);if(!IsWindow(h)||pid!=a.targetPid||IsHungAppWindow(h)){finishAnimation();return;}
        uint64_t elapsed=now()-a.started;if(!a.restore&&!IsIconic(h)&&now()-a.readyAt>250){finishAnimation();return;}
        paint(flight);++a.frames;if(elapsed>=(a.restore?430:480)){
            if(a.restore&&!a.opening){if(!a.waiting){a.waiting=true;a.readyAt=now();graphics.composition->WaitForCommitCompletion();focus(h);}if(IsIconic(h)&&now()-a.readyAt<240)return;}
            finishAnimation();refreshTasks();
        }
    }
    void finishAnimation(){
        if(stopFrames){SetEvent(stopFrames);if(frameThread.joinable())frameThread.join();CloseHandle(stopFrames);stopFrames=nullptr;}if(animationTimer){CancelWaitableTimer(animationTimer);CloseHandle(animationTimer);animationTimer=nullptr;}framePosted=false;
        if(animation.target&&IsWindow(animation.target)){DWORD pid=0;GetWindowThreadProcessId(animation.target,&pid);if(pid==animation.targetPid){if(animation.masked)unmaskOpening(animation);DwmFlush();DwmSetWindowAttribute(animation.target,DWMWA_TRANSITIONS_FORCEDISABLED,&animation.oldTransition,sizeof(BOOL));}}
        if(animation.opening)DeleteFileW((data/L"tmp"/(L"native-opening-"+std::to_wstring(GetCurrentProcessId())+L".json")).c_str());
        if(flight.h)ShowWindow(flight.h,SW_HIDE);animationFramesLast=animation.frames;log("animation frames="+std::to_string(animation.frames));if(genie)genie->releaseImage();animation.active=false;
        if(flight.surface){flight.surface.reset();DestroyWindow(flight.h);flight.h=nullptr;}dump();
    }
