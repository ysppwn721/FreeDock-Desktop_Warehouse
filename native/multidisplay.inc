    std::vector<ShellDisplay*> shellDisplays(){std::vector<ShellDisplay*> out{&primary};for(auto&d:displays)out.push_back(d.get());return out;}
    ShellDisplay* displayByKey(const std::wstring&key){for(auto*d:shellDisplays())if(d->key==key)return d;return &primary;}
    ShellDisplay* displayForHwnd(HWND h){
        RECT r={};if(!h||!GetWindowRect(h,&r))return &primary;
        if(IsIconic(h)){WINDOWPLACEMENT p={sizeof(p)};if(GetWindowPlacement(h,&p))r=p.rcNormalPosition;}
        HMONITOR monitor=MonitorFromWindow(h,MONITOR_DEFAULTTONEAREST);
        ShellDisplay* best=&primary;long long area=-1;
        for(auto*d:shellDisplays()){
            if(!d->fixture&&d->handle==monitor)return d;
            RECT overlap={};IntersectRect(&overlap,&r,&d->monitor.rcMonitor);long long n=(long long)(overlap.right-overlap.left)*(overlap.bottom-overlap.top);
            if(n>area){area=n;best=d;}
        }return best;
    }
    ShellDisplay* displayFor(Window&w){return w.display?w.display:displayForHwnd(w.h);}
    bool localTask(const Task&t){return !flag("multiDisplayShell",true)||!flag("dockLocalWindows",true)||displayForHwnd(t.h)==&screen();}
    HWND screenActive(){if(active&&IsWindow(active)&&IsWindowVisible(active)&&!IsIconic(active)&&displayForHwnd(active)==&screen())return active;HWND h=screen().lastActive;if(IsWindow(h)&&IsWindowVisible(h)&&!IsIconic(h)&&displayForHwnd(h)==&screen())return h;return nullptr;}
    void trackActive(HWND h){if(h&&!appWindow(h)){active=h;displayForHwnd(h)->lastActive=h;}paintShells();}
    void paintShells(){for(auto*d:shellDisplays()){DisplayScope scope(*this,d);paint(d->dock);paint(d->top);}}
    void destroyDisplay(ShellDisplay&d){
        if(previewDisplay==d.key)hidePreview();
        if(!safe&&!quitting&&d.top.h)helper(L"topbar-release "+std::to_wstring((intptr_t)d.top.h));
        for(Window*w:{&d.top,&d.dock})if(w->h){w->surface.reset();DestroyWindow(w->h);w->h=nullptr;}
    }
    bool fixtureDisplays=false;
    void reconcileDisplays(){
        struct Description{std::wstring key;HMONITOR handle;MONITORINFO info;bool fixture=false;float scale=1;};std::vector<Description> found;
        if(safe&&fixtureDisplays){
            auto fixture=parseOr(readFile(data/L"tmp"/L"native-displays-fixture.json"));
            for(auto&v:fixture["displays"].items()){
                if(found.size()>=8)break;Description d;d.key=wide(v["key"].str());d.handle=nullptr;d.info={sizeof(MONITORINFO)};
                d.info.rcMonitor={(LONG)v["left"].num(),(LONG)v["top"].num(),(LONG)v["right"].num(),(LONG)v["bottom"].num()};d.info.rcWork=d.info.rcMonitor;
                if(d.key.empty()||d.info.rcMonitor.right-d.info.rcMonitor.left<400||d.info.rcMonitor.bottom-d.info.rcMonitor.top<300)continue;
                d.fixture=true;d.scale=std::clamp((float)v["scale"].num(1),.75f,3.f);if(found.empty())d.info.dwFlags=MONITORINFOF_PRIMARY;found.push_back(d);
            }
        }else EnumDisplayMonitors(nullptr,nullptr,[](HMONITOR h,HDC,LPRECT,LPARAM l)->BOOL{
            auto&out=*(std::vector<Description>*)l;MONITORINFOEXW mi={};mi.cbSize=sizeof(mi);
            if(GetMonitorInfoW(h,&mi)){Description d;d.key=mi.szDevice;d.handle=h;d.info={sizeof(MONITORINFO)};d.info.rcMonitor=mi.rcMonitor;d.info.rcWork=mi.rcWork;d.info.dwFlags=mi.dwFlags;out.push_back(d);}return out.size()<16;
        },(LPARAM)&found);
        if(found.empty())return;currentDisplay=&primary;
        std::stable_sort(found.begin(),found.end(),[](const Description&a,const Description&b){return (a.info.dwFlags&MONITORINFOF_PRIMARY)>(b.info.dwFlags&MONITORINFOF_PRIMARY);});
        if(!flag("multiDisplayShell",true))found.resize(1);
        std::set<std::wstring> keys;for(auto&d:found)keys.insert(d.key);
        for(auto it=displays.begin();it!=displays.end();)if(!keys.count((*it)->key)||(*it)->key==found[0].key){destroyDisplay(**it);it=displays.erase(it);}else ++it;
        for(size_t i=0;i<found.size();++i){auto&info=found[i];ShellDisplay*d=&primary;
            if(i){d=nullptr;for(auto&x:displays)if(x->key==info.key)d=x.get();if(!d){displays.push_back(std::make_unique<ShellDisplay>(this));d=displays.back().get();}}
            d->key=info.key;d->handle=info.handle;d->monitor=info.info;d->fixture=info.fixture;d->fixtureScale=info.scale;
            DisplayScope scope(*this,d);if(!d->dock.h)create(d->dock,900,190);if(!d->top.h)create(d->top,1000,45);
            if(d->fixture){d->dock.scale=d->top.scale=info.scale;d->dock.surface->scale=d->top.surface->scale=info.scale;}
            chooseMonitor(true);placeTop();if(!systemSuspended){ShowWindow(d->dock.h,SW_SHOWNOACTIVATE);ShowWindow(d->top.h,flag("topbarEnabled")?SW_SHOWNOACTIVATE:SW_HIDE);}
        }
    }
    void dumpDisplays(Json&j){
        j["multiDisplayShell"]=flag("multiDisplayShell",true);j["dockLocalWindows"]=flag("dockLocalWindows",true);Json list=Json::Array{};
        for(auto*d:shellDisplays()){DisplayScope scope(*this,d);Json x=Json::Object{};x["key"]=utf8(d->key);x["dock"]=(long long)(intptr_t)d->dock.h;x["topbar"]=(long long)(intptr_t)d->top.h;x["scale"]=d->dock.scale;x["topScale"]=d->top.scale;x["reveal"]=d->reveal;x["hover"]=d->hover;x["fullscreen"]=d->fullscreen;x["topVisible"]=IsWindowVisible(d->top.h)!=FALSE;x["active"]=(long long)(intptr_t)screenActive();
            for(auto pair:{std::make_pair("monitor",d->monitor.rcMonitor),std::make_pair("dockBounds",RECT{}),std::make_pair("topBounds",RECT{})}){RECT r=pair.second;if(std::string(pair.first)=="dockBounds")GetWindowRect(d->dock.h,&r);if(std::string(pair.first)=="topBounds")GetWindowRect(d->top.h,&r);Json b=Json::Object{};b["left"]=(int)r.left;b["top"]=(int)r.top;b["right"]=(int)r.right;b["bottom"]=(int)r.bottom;x[pair.first]=b;}
            Json apps=Json::Array{};for(auto&i:d->items){Json a=Json::Object{};a["path"]=utf8(i.path);a["windows"]=(int)i.windows.size();a["pinned"]=i.pinned;writeDockProgress(a,i);a["hitX"]=(int)((i.hit.left+i.hit.right)*d->dock.scale/2);a["hitY"]=(int)((i.hit.top+i.hit.bottom)*d->dock.scale/2);apps.items().push_back(a);}x["items"]=apps;list.items().push_back(x);
        }j["displays"]=list;
    }
    std::vector<Window*> graphicsWindows(){std::vector<Window*> out{&panel,&stack,&options,&notifications,&calendarWindow,&controlWindow,&trayWindow};for(auto*d:shellDisplays()){out.push_back(&d->dock);out.push_back(&d->top);}return out;}
