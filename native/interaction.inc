    bool remoteSession()const{return GetSystemMetrics(SM_REMOTESESSION)||GetSystemMetrics(SM_REMOTECONTROL);}
    void noteInput(){
        if(safe)return;
        INPUT_MESSAGE_SOURCE source={};
        // RustDesk and similar tools inject pointer input in the console
        // session, so SM_REMOTESESSION alone cannot detect them.
        if(GetCurrentInputMessageSource(&source)&&(source.originId==IMO_INJECTED||source.deviceType==IMDT_TOUCH))injectedInputUntil=now()+90000;
    }
    void updateRemoteMode(uint64_t n){
        if(n-lastRemoteCheck<500)return;lastRemoteCheck=n;
        bool desired=remoteFixture>=0?remoteFixture!=0:!safe&&(remoteSession()||flag("remoteCompatibility")||n<injectedInputUntil);
        if(desired==remoteMode)return;remoteMode=desired;
        log(desired?"remote compatibility enabled":"remote compatibility disabled");
        if(desired){cancelOpening();if(animation.active)finishAnimation();invalidateCapture();genie.reset();}
        if(!safe&&initialized&&flag("hideDesktopIcons"))helper(desired?L"show":L"hide");
        for(auto*d:shellDisplays()){
            DisplayScope scope(*this,d);d->dockRegionRect={-1,-1,-1,-1};d->revealTarget=d->reveal=desired?1.f:0.f;
            if(desired){ShowWindow(d->dock.h,SW_SHOWNOACTIVATE);d->topShown=flag("topbarEnabled");ShowWindow(d->top.h,d->topShown?SW_SHOWNOACTIVATE:SW_HIDE);}
            paint(d->dock);paint(d->top);
        }
        pacing(false);dump();
    }
    D2D1_RECT_F dockRevealHandle()const{
        auto& surface=*screen().dock.surface;
        return box((surface.width()-68)/2,surface.height()-10,68,10);
    }
    bool revealDockAt(float x,float y){
        if(shellDockSuppressed||screen().reveal>.12f||!contains(dockRevealHandle(),x,y))return false;
        screen().tapRevealUntil=now()+3500;
        screen().reveal=screen().revealTarget=1;
        paint(screen().dock);
        return true;
    }
    UINT32 touchId=0; HWND touchTarget=nullptr; POINT touchStart={}; uint64_t touchDownAt=0; bool touchRevealOnly=false;
    bool handleShellTouch(Window& window,UINT message,WPARAM wp,LPARAM lp){
        if(window.kind!=0&&window.kind!=1&&window.kind!=10)return false;
        UINT32 id=GET_POINTERID_WPARAM(wp);
        if(message==WM_POINTERCAPTURECHANGED){
            if(touchId==id){touchId=0;touchTarget=nullptr;}
            return false;
        }
        POINTER_INPUT_TYPE type;
        if(!GetPointerType(id,&type)||type!=PT_TOUCH)return false;
        POINT pt={GET_X_LPARAM(lp),GET_Y_LPARAM(lp)};
        ScreenToClient(window.h,&pt);
        if(message==WM_POINTERDOWN){
            if(!IS_POINTER_PRIMARY_WPARAM(wp))return true;
            touchId=id;touchTarget=window.h;touchStart=pt;touchDownAt=now();
            touchRevealOnly=window.kind==0&&revealDockAt(pt.x/window.scale,pt.y/window.scale);
            if(!safe)injectedInputUntil=touchDownAt+90000;
            return true;
        }
        if(id!=touchId||window.h!=touchTarget)return true;
        if(IS_POINTER_CANCELED_WPARAM(wp)||abs(pt.x-touchStart.x)>14*window.scale||abs(pt.y-touchStart.y)>14*window.scale){touchId=0;touchTarget=nullptr;return true;}
        if(message==WM_POINTERUP){
            touchId=0;touchTarget=nullptr;
            float x=pt.x/window.scale,y=pt.y/window.scale;
            if(touchRevealOnly)return true;
            if(window.kind==0&&revealDockAt(x,y))return true;
            if(window.kind==10&&now()-touchDownAt>=550)context(window,x,y);
            else click(window,x,y);
        }
        return true;
    }
    void showDesktop(){
        cancelOpening();if(animation.active)finishAnimation();hidePreview();hideOverview();closePopovers();
        for(Window*w:{&panel,&stack,&options})if(w->h)ShowWindow(w->h,SW_HIDE);
        // Do not synthesize Win+D: remote clients can intercept the Windows
        // key, and a second Win+D can restore windows instead of hiding them.
        // Async requests also keep a stalled application off our input thread.
        int count=0;for(auto&t:listTasks()){
            if(t.minimized||IsHungAppWindow(t.h))continue;
            if(safe&&t.title.rfind(L"Vault shell fixture",0)!=0)continue;
            if(ShowWindowAsync(t.h,SW_MINIMIZE))++count;
        }
        active=lastForeground=nullptr;desktopMethod="async-minimize";++desktopRequests;
        log("show desktop requested windows="+std::to_string(count));paintShells();dump();
    }
    void showWeather(){
        if(!controlWindow.h||!IsWindowVisible(controlWindow.h))controls();
        controlView("weather");
    }
    // Adding WS_EX_LAYERED to a DirectComposition, Chromium, Qt or WinUI
    // window can permanently invalidate its swap chain. Only known GDI
    // window classes support this legacy opening technique reliably.
    bool supportsOpeningMask(HWND h)const{
        if(remoteMode||GetWindowLongPtrW(h,GWL_EXSTYLE)&WS_EX_NOREDIRECTIONBITMAP)return false;
        wchar_t name[128]={};GetClassNameW(h,name,128);std::wstring cls=name;
        return cls.rfind(L"WindowsForms10.",0)==0||cls==L"Notepad";
    }
    void dumpInteraction(Json&j){
        j["remoteCompatibility"]=remoteMode;j["desktopRequests"]=(long long)desktopRequests;j["desktopMethod"]=desktopMethod;
        j["desktopHitX"]=(int)((screen().dockDesktopHit.left+screen().dockDesktopHit.right)/2*screen().dock.scale);
        j["desktopHitY"]=(int)((screen().dockDesktopHit.top+screen().dockDesktopHit.bottom)/2*screen().dock.scale);
        j["weatherHitX"]=(int)((screen().dockWeatherHit.left+screen().dockWeatherHit.right)/2*screen().dock.scale);
        j["weatherHitY"]=(int)((screen().dockWeatherHit.top+screen().dockWeatherHit.bottom)/2*screen().dock.scale);
        j["searchText"]=search?utf8(titleOf(search)):"";
    }
