    bool captureMayBeTransient(const std::string& failure,bool minimized)const{
        if(minimized)return failure=="no retained thumbnail"||failure=="only a system icon is available"||
               failure=="no compositor frame"||failure=="transparent compositor frame"||
               failure=="thumbnail registration unavailable"||failure=="thumbnail update unavailable"||failure=="no thumbnail dimensions"||
               failure.rfind("capture session setup",0)==0;
        return failure=="no compositor frame"||failure=="transparent compositor frame"||
               failure=="window changed during capture"||failure=="frame size changed"||failure=="surface bounds changed"||
               failure.rfind("capture session setup",0)==0;
    }
    void requestCapture(HWND h,std::function<void(Screenshot)>done,bool minimized=false){
        auto requestedAt=now();
        if(!minimized&&captureBackoffWindow==h&&captureBackoffCode!=S_OK&&requestedAt<captureBackoffUntil){
            lastCaptureAttempt=requestedAt;done(Screenshot{});return;
        }
        captureBusy=true;lastCaptureAttempt=now();++capturesQueued;uint64_t epoch=captureEpoch;auto key=screen().key;
        captureWorker.add([this,h,done,epoch,key,minimized]{
            Screenshot shot;HRESULT failureCode=S_OK;std::string failure="capture cancelled";
            // DWM can need a compositor update to expose a newly-created
            // minimized frame, and WGC can hand out an empty transition frame
            // before the first painted frame. Retry only those bounded,
            // transient states, still reading the window itself (never a
            // screenshot of the desktop). Unsupported/protected windows keep
            // their existing direct-show fallback.
            const int attempts=minimized?4:3;
            for(int attempt=0;attempt<attempts&&epoch==captureEpoch;++attempt){
                if(attempt)Sleep(minimized?36:24);
                if(epoch!=captureEpoch)break;
                shot=minimized?windowCapture.grabMinimized(h):windowCapture.grab(h);
                failure=windowCapture.failure;failureCode=windowCapture.failureCode;
                if(!shot.pixels.empty()||!captureMayBeTransient(failure,minimized))break;
            }
            if(shot.pixels.empty())windowCapture.release();
            post([this,h,done,shot=std::move(shot),epoch,failure,failureCode,key,minimized]()mutable{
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
                    }else if(!(minimized&&failure=="only a system icon is available")&&now()-lastCaptureFailureLog>15000){log("capture unavailable: "+failure);lastCaptureFailureLog=now();}
                }
                done(std::move(shot));
            });
        },minimized);
    }
    void forgetWarm(HWND h){if(warmShot.hwnd==h)warmShot=Screenshot{};}
    void forgetSnapshot(HWND h){
        snapshots.erase(std::remove_if(snapshots.begin(),snapshots.end(),[h](const Screenshot& old){
            return old.hwnd==h||!old.valid(old.hwnd);
        }),snapshots.end());
        snapshotRetryAt.erase(h);snapshotRetryCount.erase(h);
    }
    void cacheMinimized(Screenshot shot){
        HWND h=shot.hwnd;forgetWarm(h);
        snapshots.erase(std::remove_if(snapshots.begin(),snapshots.end(),[h](const Screenshot& old){return old.hwnd==h||!old.valid(old.hwnd);}),snapshots.end());
        snapshotRetryAt.erase(h);snapshotRetryCount.erase(h);
        if(shot.pixels.capacity()>snapshotBudget)return;
        snapshots.push_front(std::move(shot));trimSnapshots();
    }
    // Background refresh of an already-minimized window's retained frame. If a
    // minimize-time capture failed (busy app, transient DWM state, another
    // animation in progress) the entry stays missing; retry from the DWM
    // thumbnail until a frame is available. Runs at most once per window per
    // retry interval and never blocks the UI thread.
    void recaptureMinimized(uint64_t n){
        if(!motion()||animation.active||captureBusy||systemSuspended||recoveryInProgress||n-lastCaptureAttempt<700||n-lastSnapshotRecapture<1200)return;
        for(auto*d:shellDisplays())for(auto&item:d->items)for(auto&t:item.windows){
            if(!IsWindow(t.h)||!IsIconic(t.h)||!IsWindowVisible(t.h))continue;
            DWORD pid=0;GetWindowThreadProcessId(t.h,&pid);if(!pid||pid!=t.pid)continue;
            bool have=false;for(auto&s:snapshots)if(s.valid(t.h)){have=true;break;}
            if(have)continue;
            auto retry=snapshotRetryAt.find(t.h);if(retry!=snapshotRetryAt.end()){if(n<retry->second)continue;snapshotRetryAt.erase(retry);}
            DWORD affinity=0;if(GetWindowDisplayAffinity(t.h,&affinity)&&affinity!=WDA_NONE)continue;
            lastSnapshotRecapture=n;
            HWND h=t.h;auto key=d->key;
            requestCapture(h,[this,h,key](Screenshot fresh){
                if(!fresh.valid(h)||!IsIconic(h)||!IsWindowVisible(h)){
                    // Some apps only expose a system icon through DWM. Do not
                    // hammer them: back off 20s, 60s, then 5 minutes.
                    int&count=snapshotRetryCount[h];++count;
                    snapshotRetryAt[h]=now()+(count<=1?20000:(count<=3?60000:300000));
                    if(count==1){wchar_t title[96]={};GetWindowTextW(h,title,96);log("minimized frame unavailable (DWM offers only the app icon), title="+utf8(title));}
                    return;
                }
                DisplayScope scope(*this,displayByKey(key));
                for(auto&s:snapshots)if(s.hwnd==h)return;
                ++snapshotRecaptures;
                snapshotRetryAt.erase(h);snapshotRetryCount.erase(h);
                cacheMinimized(std::move(fresh));
            },true);
            return;
        }
    }
    void settlePendingMinimize(HWND next){
        HWND h=pendingMinimize;pendingMinimize=nullptr;
        if(!h||h==next)return;
        DWORD owner=0;GetWindowThreadProcessId(h,&owner);
        if(owner&&owner==pendingMinimizePid){forgetWarm(h);ShowWindowAsync(h,SW_MINIMIZE);}
    }
    void minimizeShot(HWND h,Screenshot shot,bool external){
        if(!external&&IsIconic(h))return;
        if(!shot.valid(h))return;
        if(animation.active){
            if(animation.restore&&!(animation.ownPanel&&animation.closing)){
                // Do not cancel a window that is coming back. An unrelated
                // minimize can still hide itself without stealing that frame.
                if(!external&&animation.target!=h)ShowWindowAsync(h,SW_MINIMIZE);
                return;
            }
            finishAnimation();
        }
        try{beginAnimation(h,shot,false);}
        catch(const std::exception& e){if(animation.active)finishAnimation();log(e.what());}
        cacheMinimized(std::move(shot));
        if(!animation.active){if(!external)ShowWindowAsync(h,SW_MINIMIZE);return;}
        if(!external){graphics.composition->WaitForCommitCompletion();DwmFlush();ShowWindowAsync(h,SW_MINIMIZE);}
        animation.started=now();animation.readyAt=now();
    }
    void minimize(HWND h,bool external=false){
        if(!IsWindow(h)||IsHungAppWindow(h)||pendingMinimize==h)return;
        if(!external&&IsIconic(h))return;
        if(!motion()){if(!external)ShowWindowAsync(h,SW_MINIMIZE);return;}
        if(animation.active&&animation.target!=h){
            if(animation.restore&&!(animation.ownPanel&&animation.closing)){
                // A restore owns its target. For another app's explicit
                // minimize, start no second flight: finish the request
                // directly so the click is never swallowed.
                if(!external)ShowWindowAsync(h,SW_MINIMIZE);
                return;
            }
            finishAnimation();
        }
        settlePendingMinimize(h);
        auto shot=snapshot(h);
        if(external){
            if(shot){minimizeShot(h,std::move(*shot),true);return;}
            // No fresh foreground frame (e.g. a maximized window left idle past the warm
            // expiry, or a failed prewarm): no minimize animation, but grab the DWM
            // retained thumbnail now so the later Dock restore still animates.
            forgetWarm(h);
            DWORD affinity=0;if(IsWindow(h)&&IsWindowVisible(h)&&IsIconic(h)&&!(GetWindowDisplayAffinity(h,&affinity)&&affinity!=WDA_NONE))
                requestCapture(h,[this,h](Screenshot fresh){if(fresh.valid(h)&&IsIconic(h)&&IsWindowVisible(h)){cacheMinimized(std::move(fresh));}},true);
            return;
        }
        if(shot&&now()-shot->at<500){minimizeShot(h,std::move(*shot),false);return;}
        DWORD pid=0;GetWindowThreadProcessId(h,&pid);
        pendingMinimize=h;pendingMinimizePid=pid;auto request=++minimizeRequest;
        requestCapture(h,[this,h,pid,request](Screenshot fresh){
            if(pendingMinimize!=h||request!=minimizeRequest)return;
            pendingMinimize=nullptr;
            DWORD owner=0;GetWindowThreadProcessId(h,&owner);
            if(!pid||owner!=pid)return;
            if(!fresh.valid(h)){forgetWarm(h);ShowWindowAsync(h,SW_MINIMIZE);return;}
            minimizeShot(h,std::move(fresh),false);
        });
    }
    void restore(HWND h){
        if(!IsWindow(h)||IsHungAppWindow(h))return;
        settlePendingMinimize(h);
        if(pendingRestore==h)return;
        if(pendingRestore){
            HWND previous=pendingRestore;pendingRestore=nullptr;
            DWORD previousPid=0;GetWindowThreadProcessId(previous,&previousPid);
            if(previous!=h&&previousPid&&previousPid==pendingRestorePid&&IsWindow(previous)&&IsIconic(previous))ShowWindowAsync(previous,SW_SHOWNOACTIVATE);
        }
        if(animation.active){
            if(animation.target==h&&animation.restore)return;
            HWND previous=animation.target;bool finishRestore=animation.restore&&!animation.ownPanel;
            finishAnimation();
            // Switching to another restore is a new gesture, not permission
            // to strand the previous app minimized after hiding its flight.
            if(finishRestore&&IsWindow(previous)&&IsIconic(previous))ShowWindowAsync(previous,SW_SHOWNOACTIVATE);
        }
        if(!motion()||!IsIconic(h)){focus(h);return;}
        DWORD affinity=0;
        if(GetWindowDisplayAffinity(h,&affinity)&&affinity!=WDA_NONE){focus(h);return;}
        // Prefer the dedicated minimized-frame cache; the single warm frame is
        // only a fallback (it expires a few seconds after focus leaves a window).
        Screenshot* shot=nullptr;
        for(auto&s:snapshots)if(s.valid(h)){shot=&s;break;}
        if(!shot&&warmShot.fresh(h))shot=&warmShot;
        if(shot){
            // The old minimized image is consumed by this restore. Once the
            // window is visible again the next foreground prewarm replaces it
            // with a fresh frame, so a later minimize cannot replay stale UI.
            Screenshot frame=std::move(*shot);forgetWarm(h);forgetSnapshot(h);restoreFrame(h,frame);return;
        }
        DWORD pid=0;GetWindowThreadProcessId(h,&pid);
        pendingRestore=h;pendingRestorePid=pid;pendingRestoreForeground=GetForegroundWindow();pendingRestoreAt=now();
        auto request=++restoreRequest;
        requestCapture(h,[this,h,pid,request](Screenshot fresh){
            if(pendingRestore!=h||request!=restoreRequest)return;
            pendingRestore=nullptr;
            DWORD current=0;GetWindowThreadProcessId(h,&current);
            if(current!=pid||!IsWindowVisible(h))return;
            // The window may have been restored by another path while its frame was
            // being captured. Previously this returned silently, leaving it behind.
            if(!IsIconic(h)){focus(h);refreshTasks();return;}
            // The user asked for this window (Dock/notification click). A foreground
            // change while the frame was being captured must not downgrade the
            // restore to a non-activated ShowWindow: bring it forward instead.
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
        if(shot.w<16||shot.h<16)return;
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
        if(!motion()||!content||IsRectEmpty(&bounds)||IsRectEmpty(&icon)||!window.h||!window.surface||IsWindowVisible(window.h))return false;
        if(pendingRestore){HWND h=pendingRestore;DWORD pid=0;GetWindowThreadProcessId(h,&pid);pendingRestore=nullptr;if(pid==pendingRestorePid&&IsIconic(h))ShowWindowAsync(h,SW_SHOWNOACTIVATE);}
        if(animation.active)finishAnimation();
        try{
            if(!genie)genie=std::make_unique<GenieRenderer>(graphics.d3d.Get());
            genie->useImage(content);
            startGenie(window.h,bounds,{icon,GenieDirection::Down},true,true);
            return animation.active;
        }catch(const std::exception& e){
            if(animation.active)finishAnimation();
            log(std::string("panel opening renderer: ")+e.what());
            return false;
        }
    }
    bool beginPanelCloseAnimation(Window& window,ID3D11ShaderResourceView* content,RECT bounds,RECT icon){
        if(!motion()||!content||IsRectEmpty(&bounds)||IsRectEmpty(&icon)||!window.h||!window.surface||!IsWindowVisible(window.h))return false;
        if(animation.active)finishAnimation();
        try{
            if(!genie)genie=std::make_unique<GenieRenderer>(graphics.d3d.Get());
            genie->useImage(content);
            startGenie(window.h,bounds,{icon,GenieDirection::Down},true,true,true);
            if(!animation.active)return false;
            // Hide the real window only after the compositor surface is live;
            // a setup failure leaves the panel intact instead of dropping it.
            ShowWindow(window.h,SW_HIDE);
            return true;
        }catch(const std::exception& e){
            if(animation.active)finishAnimation();
            log(std::string("panel closing renderer: ")+e.what());
            return false;
        }
    }
    bool reversePanelFlight(){
        if(!animation.active||animation.target!=panel.h||!animation.ownPanel)return false;
        auto at=now();float phase=std::clamp((at-animation.started)/430.f,0.f,1.f);
        animation.closing=!animation.closing;
        // Both directions are inverse flights. Preserve the sampled progress
        // and the GPU texture so a repeated click never cuts or restarts at
        // the icon with a flash.
        animation.started=at-(uint64_t)std::lround((1.f-phase)*430.f);
        animation.readyAt=animation.started;
        if(animation.closing&&IsWindowVisible(panel.h))ShowWindow(panel.h,SW_HIDE);
        ++animationCount;log(std::string("animation panel ")+(animation.closing?"closing reversed":"opening reversed"));dump();
        return true;
    }
    void startGenie(HWND h,RECT source,GenieDestination destination,bool restore,bool ownPanel,bool closing=false){
        hidePreview();
        if(!flight.h)create(flight,100,100,WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE|WS_EX_TOPMOST|WS_EX_TRANSPARENT|WS_EX_NOREDIRECTIONBITMAP);
        animation=Animation{};auto&a=animation;
        a.active=true;a.restore=restore;a.ownPanel=ownPanel;a.closing=closing;a.target=h;a.foreground=GetForegroundWindow();GetWindowThreadProcessId(h,&a.targetPid);a.source=source;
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
        ++animationCount;log(std::string(ownPanel?(closing?"animation panel closing ":"animation panel opening "):(restore?"animation WGC/continuous restore ":"animation WGC/continuous minimize "))+std::to_string((intptr_t)h));dump();
    }
    void drawAnimation(Surface&s){
        if(!animation.active||!genie)return;auto&a=animation;RECT r;GetClientRect(s.hwnd,&r);s.resize(r.right,r.bottom);graphics.context->SetTarget(nullptr);
        GenieRenderer::Params p={};p.viewport[0]=(float)s.pw;p.viewport[1]=(float)s.ph;
        p.source[0]=(float)(a.source.left-a.bounds.left);p.source[1]=(float)(a.source.top-a.bounds.top);p.source[2]=(float)(a.source.right-a.source.left);p.source[3]=(float)(a.source.bottom-a.source.top);
        p.destination[0]=(float)(a.destination.left-a.bounds.left);p.destination[1]=(float)(a.destination.top-a.bounds.top);p.destination[2]=(float)(a.destination.right-a.destination.left);p.destination[3]=(float)(a.destination.bottom-a.destination.top);
        float raw=std::clamp((now()-a.started)/(a.restore?430.f:480.f),0.f,1.f);
        // A panel opening starts as the Dock icon and unfolds into the panel;
        // closing is the inverse. Keep the sampled progress continuous when
        // the user reverses a flight mid-way.
        p.motion[0]=a.ownPanel&&a.closing?raw:(a.restore?1-raw:raw);p.motion[1]=(float)a.direction;
        ComPtr<ID3D11Texture2D>target;check(s.swap->GetBuffer(0,IID_PPV_ARGS(&target)));genie->draw(target.Get(),p);check(s.swap->Present(0,0));check(graphics.composition->Commit());
    }
    void animationTick(){
        if(!animation.active)return;auto&a=animation;HWND h=a.target;DWORD pid=0;GetWindowThreadProcessId(h,&pid);
        bool vanished=!IsWindow(h)||pid!=a.targetPid||(!a.ownPanel&&!IsWindowVisible(h));
        if(vanished||IsHungAppWindow(h)){
            bool reopen=a.ownPanel&&!a.closing&&a.target==panel.h&&panel.h&&panel.surface&&IsWindow(panel.h);
            finishAnimation();
            if(reopen&&!systemSuspended&&!recoveryInProgress)presentPanel();
            return;
        }
        if(a.restore){
            bool shown=a.ownPanel?IsWindowVisible(h):!IsIconic(h);
            // Before hand-off the target must stay minimized while the genie plays.
            // After hand-off (a.waiting) the hand-off block below decides when the
            // restore is really complete: visible AND foreground.
            // A foreground change during the flight (another app's popup, an
            // always-on-top overlay, the desktop pet, ...) must NOT abort the
            // restore: the user just asked for this window from the Dock, so the
            // hand-off below still has to bring it forward. Previously such a
            // change only called ShowWindowAsync(SW_SHOWNOACTIVATE), which left
            // the restored window behind the current page.
            if(shown&&!a.waiting){finishAnimation();focus(h);refreshTasks();return;}
            if(!motion()){
                bool openPanel=a.ownPanel&&!a.closing;
                finishAnimation();
                if(!systemSuspended&&!recoveryInProgress){if(openPanel)presentPanel();else if(!a.ownPanel)focus(h);}
                return;
            }
        }
        uint64_t elapsed=now()-a.started;if(!a.restore&&!IsIconic(h)&&now()-a.readyAt>250){finishAnimation();return;}
        paint(flight);++a.frames;if(elapsed>=(a.restore?430:480)){
            if(a.ownPanel){finishAnimation();if(!a.closing)presentPanel();return;}
            if(a.restore){
                if(!a.waiting){
                    a.waiting=true;a.readyAt=now();graphics.composition->WaitForCommitCompletion();
                    ShowWindow(flight.h,SW_HIDE);
                    // Hand-off: the overlay is gone; now make the real window visible
                    // and foreground. A busy application may take longer than a few
                    // hundred milliseconds to answer SW_RESTORE, and its activation
                    // request can be lost in the meantime. Keep re-asserting until it
                    // is actually shown and foreground, or give up with a direct
                    // non-animated reveal instead of leaving it minimized behind the
                    // current page.
                    focus(h);
                    a.handoffTried=true;a.handoffAttempts=1;
                }
                HWND current=GetForegroundWindow();
                bool shown=!IsIconic(h)&&IsWindowVisible(h);
                if(shown&&current==h){finishAnimation();refreshTasks();return;}
                uint64_t waited=now()-a.readyAt;
                // Retry schedule (ms since the overlay was hidden): a slow app may
                // need longer than a few frames to answer SW_RESTORE, and an
                // activation request sent while it is still minimized can be lost.
                static const uint64_t retryAt[]={180,600,1000,1400};
                while(a.handoffAttempts>0&&a.handoffAttempts<=4&&waited>=retryAt[a.handoffAttempts-1]){
                    ++a.handoffAttempts;
                    if(IsIconic(h))ShowWindowAsync(h,SW_RESTORE);
                    focus(h); // native AttachThreadInput + helper fallback when foreground is denied
                    if(!IsIconic(h)&&IsWindowVisible(h)&&GetForegroundWindow()==h){finishAnimation();refreshTasks();return;}
                }
                if(waited>=1800){
                    // The application never confirmed. Reveal it directly (no animation)
                    // and hand it the foreground once more, then log for diagnosis.
                    if(IsIconic(h))ShowWindowAsync(h,SW_SHOWNORMAL);
                    focus(h);
                    log(std::string("restore handoff fallback hwnd=")+std::to_string((intptr_t)h)+" waited="+std::to_string(waited)+"ms attempts="+std::to_string(a.handoffAttempts)+" iconic="+(IsIconic(h)?"1":"0")+" foreground="+(GetForegroundWindow()==h?"1":"0"));
                    finishAnimation();refreshTasks();return;
                }
                return;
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
    void settlePanelFlight(){
        if(!animation.active||!animation.ownPanel||animation.target!=panel.h)return;
        bool reopen=!animation.closing;
        finishAnimation();
        if(reopen&&panel.h&&panel.surface&&!systemSuspended&&!recoveryInProgress)presentPanel();
    }
