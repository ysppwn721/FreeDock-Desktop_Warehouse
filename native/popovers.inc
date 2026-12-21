    uint64_t trayHideAt=0,trayClickCount=0;bool trayIgnoreRelease=false;std::string trayLastButton;
    void closePopovers(HWND except=nullptr){trayContext=false;trayContextLowered=false;trayHideAt=0;for(Window*w:{&calendarWindow,&controlWindow,&trayWindow,&resourcesWindow,&clipboardWindow,&notificationCenterWindow,&shelfWindow})if(w->h&&w->h!=except)ShowWindow(w->h,SW_HIDE);}
    static constexpr int ControlWidth=404,ControlHeight=650;
    float controlScale(float dpiScale,const RECT& work)const{
        return std::min({dpiScale,(work.right-work.left-16.f)/ControlWidth,(work.bottom-work.top-16.f)/ControlHeight});
    }
    bool togglePopover(Window&w,int width,int height,bool fromDock){
        if(w.h&&IsWindowVisible(w.h)&&displayForHwnd(w.h)==&screen()){ShowWindow(w.h,SW_HIDE);return false;}hidePreview();closePopovers();popoverDock=fromDock;
        if(!w.h)create(w,width,height,WS_EX_TOOLWINDOW|WS_EX_TOPMOST|WS_EX_NOREDIRECTIONBITMAP);
        MONITORINFO mi=screen().monitor;if(!screen().fixture)GetMonitorInfoW(screen().handle,&mi);
        float scale=fromDock?screen().dock.scale:screen().top.scale;if(w.kind==9)scale=controlScale(scale,mi.rcWork);int pw=(int)(width*scale),ph=(int)(height*scale);int x=mi.rcMonitor.right-pw-(int)(16*scale),y=fromDock?mi.rcWork.bottom-ph-(int)((iconSize()+45)*scale):mi.rcWork.top+(int)(10*scale);
        y=std::clamp(y,(int)mi.rcMonitor.top+8,std::max((int)mi.rcMonitor.top+8,(int)mi.rcMonitor.bottom-ph-8));
        SetWindowPos(w.h,HWND_TOPMOST,x,y,pw,ph,SWP_SHOWWINDOW);w.scale=w.kind==9?scale:GetDpiForWindow(w.h)/96.f;w.surface->scale=w.scale;w.surface->pw=0;SetForegroundWindow(w.h);paint(w);return true;
    }
    void popButton(Surface&s,int kind,D2D1_RECT_F r,std::wstring label,std::function<void()>fn,bool selected=false){s.fill(r,selected?accent(.20f):color(1,1,1,.48f),9);s.stroke(r,color(1,1,1,.65f),9);s.text(label,r,11,selected?accent():color(.23f,.40f,.54f),selected,DWRITE_TEXT_ALIGNMENT_CENTER);panelHits[kind].emplace_back(r,std::move(fn));}
    void popHeader(Surface&s,int kind,std::wstring label,std::wstring subtitle){float w=s.width();s.glass(box(1,1,w-2,s.height()-2),20,.86f);s.text(label,box(23,13,w-72,34),19,color(.14f,.28f,.41f),true);s.text(subtitle,box(24,47,w-50,25),10,color(.39f,.54f,.65f));auto r=box(w-48,15,30,30);s.text(L"×",r,20,color(.35f,.51f,.63f),false,DWRITE_TEXT_ALIGNMENT_CENTER);panelHits[kind].emplace_back(r,[this,kind]{Window*w=kind==8?&calendarWindow:kind==9?&controlWindow:&trayWindow;ShowWindow(w->h,SW_HIDE);});}
#include "control_center.inc"
    void showCalendar(bool fromDock=false){if(calendarWindow.h&&IsWindowVisible(calendarWindow.h)&&displayForHwnd(calendarWindow.h)==&screen()){ShowWindow(calendarWindow.h,SW_HIDE);return;}SYSTEMTIME st;GetLocalTime(&st);calendarMonth=st.wMonth;calendarYear=st.wYear;calendarDay=st.wDay;togglePopover(calendarWindow,370,calendarWorldHeight(),fromDock);}
    void calendarStep(int delta){calendarMonth+=delta;if(calendarMonth<1){calendarMonth=12;--calendarYear;}if(calendarMonth>12){calendarMonth=1;++calendarYear;}calendarDay=0;paint(calendarWindow);}
    void drawCalendar(Surface&s){float w=s.width();panelHits[8].clear();s.glass(box(1,1,w-2,s.height()-2),20,.86f);SYSTEMTIME today;GetLocalTime(&today);wchar_t tm[20],date[80];swprintf_s(tm,L"%02d:%02d",today.wHour,today.wMinute);const wchar_t*week[]={L"星期日",L"星期一",L"星期二",L"星期三",L"星期四",L"星期五",L"星期六"};swprintf_s(date,L"%d年%d月%d日  %s",today.wYear,today.wMonth,today.wDay,week[today.wDayOfWeek]);s.text(tm,box(24,12,w-80,62),39,color(.17f,.35f,.49f));s.text(date,box(26,73,w-52,28),11,color(.38f,.54f,.66f));auto close=box(w-46,18,28,30);s.text(L"×",close,20,color(.35f,.5f,.63f),false,DWRITE_TEXT_ALIGNMENT_CENTER);panelHits[8].emplace_back(close,[this]{ShowWindow(calendarWindow.h,SW_HIDE);});s.line(22,112,w-22,112,color(.64f,.78f,.88f,.4f));
        s.text(std::to_wstring(calendarYear)+L"年 "+std::to_wstring(calendarMonth)+L"月",box(26,124,176,31),18,color(.16f,.32f,.46f),true);popButton(s,8,box(w-108,124,34,30),L"‹",[this]{calendarStep(-1);});popButton(s,8,box(w-64,124,34,30),L"›",[this]{calendarStep(1);});const wchar_t*days[]={L"一",L"二",L"三",L"四",L"五",L"六",L"日"};float cell=(w-40)/7;for(int i=0;i<7;++i)s.text(days[i],box(20+i*cell,165,cell,28),10,color(.40f,.56f,.68f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        SYSTEMTIME first={};first.wYear=(WORD)calendarYear;first.wMonth=(WORD)calendarMonth;first.wDay=1;FILETIME ft;SystemTimeToFileTime(&first,&ft);FileTimeToSystemTime(&ft,&first);int offset=(first.wDayOfWeek+6)%7;int count=calendarMonth==2?28+(calendarYear%4==0&&(calendarYear%100!=0||calendarYear%400==0)):calendarMonth==4||calendarMonth==6||calendarMonth==9||calendarMonth==11?30:31;
        for(int day=1;day<=count;++day){int pos=offset+day-1;auto r=box(20+(pos%7)*cell,197+(pos/7)*36.f,cell,34);bool current=calendarYear==today.wYear&&calendarMonth==today.wMonth&&day==today.wDay;bool selected=day==calendarDay;auto circle=box(r.left+(cell-30)/2,r.top+2,30,30);if(current)s.fill(circle,accent(),15);else if(selected)s.fill(circle,accent(.17f),15);s.text(std::to_wstring(day),r,12,current?color(1,1,1):color(.21f,.36f,.49f),current||selected,DWRITE_TEXT_ALIGNMENT_CENTER);panelHits[8].emplace_back(r,[this,day]{calendarDay=day;paint(calendarWindow);});}
        if(calendarDay)s.text(std::to_wstring(calendarMonth)+L"月"+std::to_wstring(calendarDay)+L"日",box(26,416,130,24),11,color(.37f,.54f,.66f));popButton(s,8,box(w-101,415,74,28),L"回到今天",[this]{SYSTEMTIME n;GetLocalTime(&n);calendarYear=n.wYear;calendarMonth=n.wMonth;calendarDay=n.wDay;paint(calendarWindow);});popButton(s,8,box(22,455,(w-54)/2,27),L"日期与时间设置",[]{launch(L"ms-settings:dateandtime");});popButton(s,8,box((w+10)/2,455,(w-54)/2,27),L"Windows 通知中心",[]{chord('N',false,true);});drawWorldClockSection(s);
    }
    void trayPageStep(int delta){int pages=std::max(1,((int)trayItems["items"].items().size()+14)/15);trayPage=std::clamp(trayPage+delta,0,pages-1);paint(trayWindow);}
    bool useTrayHost()const{return settings["trayPanel"].str("host")=="host";}
    void trayMenu(bool fromDock=true){
        if(!safe&&settings["trayPanel"].str("host")=="native"){openNativeTray();return;}
        trayIgnoreRelease=false;trayHideAt=0;
        if(useTrayHost()!=(trayItems["src"].str()=="host")){
            trayItems=Json::Object{};trayBitmaps.clear();trayHits.clear();trayDirectIcons=0;
        }
        if(togglePopover(trayWindow,390,369,fromDock)){trayPage=0;refreshTray();}
    }
    bool trayFixture=false;
    void refreshTray(){
        if(safe&&trayFixture){acceptTray(parseOr(readFile(data/L"tmp"/L"native-tray-fixture.json")));return;}
        if(trayBusy||trayContext||trayHideAt)return;
        trayBusy=true;lastTray=now();
        // tray-list opens Explorer's overflow window. Only compatibility mode needs it.
        bool host=useTrayHost();
        helper(host?L"tray-host list --native":L"tray-list",[this,host](std::string raw){
            trayBusy=false;
            if((safe&&trayFixture)||trayContext||trayHideAt||!IsWindowVisible(trayWindow.h))return;
            if(host!=useTrayHost()){refreshTray();return;}
            auto value=parseOr(raw);
            if(value["ok"].boolean())acceptTray(std::move(value));
            else{log("tray list unavailable: "+value["error"].str("no reply"));paint(trayWindow);}
        });
    }
    void acceptTray(Json value){trayItems=std::move(value);trayBitmaps.clear();trayDirectIcons=0;for(auto&entry:trayItems["items"].items()){
            ComPtr<ID2D1Bitmap> bitmap;HICON source=(HICON)(intptr_t)entry["hicon"].num();HICON own=source?CopyIcon(source):nullptr;
            if(own){bitmap=screen().dock.surface->icon(own);DestroyIcon(own);if(bitmap)++trayDirectIcons;}
            if(!bitmap)bitmap=screen().dock.surface->dataImage(entry["icon"].str());trayBitmaps.push_back(std::move(bitmap));
        }trayPage=std::min(trayPage,std::max(0,((int)trayBitmaps.size()-1)/15));paint(trayWindow);}
    void drawTrayIcon(Surface&s,int index,D2D1_RECT_F area){
        auto&e=trayItems["items"].items()[index];ID2D1Bitmap*b=index<(int)trayBitmaps.size()?trayBitmaps[index].Get():nullptr;
        // Draw supplied tray pixels at their native size. Windows apps often
        // supply 16/24 px status icons; stretching them to 45 px loses detail.
        if(b){auto size=b->GetPixelSize();float width=std::min((float)size.width,(area.right-area.left)*s.scale),height=std::min((float)size.height,(area.bottom-area.top)*s.scale);float x=std::round((area.left+area.right)*s.scale/2-width/2)/s.scale,y=std::round((area.top+area.bottom)*s.scale/2-height/2)/s.scale;s.imageHighQuality(b,box(x,y,width/s.scale,height/s.scale));}
        else drawIcon(s,wide(e["exe"].str(e["e"].str())),area);
    }
    void trayContextTick(){
        if(trayHideAt&&now()>=trayHideAt){trayHideAt=0;if(trayWindow.h)ShowWindow(trayWindow.h,SW_HIDE);}
        bool down=(GetAsyncKeyState(VK_LBUTTON)&0x8000)||(GetAsyncKeyState(VK_RBUTTON)&0x8000);bool pressed=down&&!trayMouseDown;trayMouseDown=down;
        if(!trayContext||!trayWindow.h||!IsWindowVisible(trayWindow.h)){trayContext=false;return;}
        GUITHREADINFO gui={sizeof(gui)};DWORD thread=GetWindowThreadProcessId(GetForegroundWindow(),nullptr);bool menu=GetGUIThreadInfo(thread,&gui)&&(gui.flags&(GUI_INMENUMODE|GUI_POPUPMENUMODE));
        HWND under=GetAncestor(WindowFromPoint(cursor),GA_ROOT);wchar_t cls[80]={};GetClassNameW(under,cls,80);menu=menu||std::wstring(cls)==L"#32768";
        // Custom app menus need not be #32768 windows. Keep the panel below
        // the app for the entire context session, including delayed menus.
        if(!trayContextLowered){SetWindowPos(trayWindow.h,HWND_NOTOPMOST,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE);trayContextLowered=true;}
        if(menu)return;
        if(!pressed)return;RECT r;GetWindowRect(trayWindow.h,&r);if(PtInRect(&r,cursor))return;trayContext=false;ShowWindow(trayWindow.h,SW_HIDE);
    }
    void drawTray(Surface&s){float w=s.width();panelHits[10].clear();trayHits.clear();popHeader(s,10,L"系统托盘",L"单击或双击打开应用，右键使用菜单");auto&entries=trayItems["items"].items();for(int j=0;j<15&&trayPage*15+j<(int)entries.size();++j){int i=trayPage*15+j;auto&e=entries[i];float x=20+(j%5)*70.f,y=85+(j/5)*76.f;auto r=box(x,y,66,69);s.fill(r,color(1,1,1,.46f),11);drawTrayIcon(s,i,box(x+18,y+8,30,30));s.text(wide(e["n"].str("应用")),box(x+3,y+41,60,23),9,color(.26f,.44f,.58f),false,DWRITE_TEXT_ALIGNMENT_CENTER);trayHits.emplace_back(r,i);}if(entries.empty())s.text(trayBusy?L"正在读取托盘图标…":L"当前没有可用图标",box(25,110,w-50,75),12,color(.4f,.55f,.66f),false,DWRITE_TEXT_ALIGNMENT_CENTER);int pages=std::max(1,((int)entries.size()+14)/15);s.text(std::to_wstring(trayPage+1)+L" / "+std::to_wstring(pages),box(w-90,50,66,21),10,color(.4f,.55f,.66f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        popButton(s,10,box(22,319,54,30),L"刷新",[this]{refreshTray();});
        auto pageButton=[&](float x,const wchar_t*label,int step,bool enabled){auto r=box(x,319,64,30);if(enabled)popButton(s,10,r,label,[this,step]{trayPageStep(step);});else{s.fill(r,color(1,1,1,.22f),9);s.text(label,r,11,color(.4f,.55f,.66f,.45f),false,DWRITE_TEXT_ALIGNMENT_CENTER);}};
        pageButton(84,L"上一页",-1,trayPage>0);pageButton(156,L"下一页",1,trayPage+1<pages);popButton(s,10,box(228,319,140,30),L"系统托盘入口",[this]{openNativeTray();});}
    void trayClick(float x,float y,bool right=false,bool twice=false){
        if(!right&&!twice&&trayIgnoreRelease){trayIgnoreRelease=false;return;}
        for(auto&hit:trayHits)if(contains(hit.first,x,y)){
            if(hit.second<0||hit.second>=(int)trayItems["items"].items().size())return;
            auto entry=trayItems["items"].items()[hit.second];bool host=trayItems["src"].str()=="host";
            if(right&&!host&&!safe){message(L"此图标尚未注册到托盘宿主，请通过“系统托盘入口”使用右键菜单。");return;}
            trayContext=right;trayMouseDown=(GetAsyncKeyState(VK_LBUTTON)&0x8000)||(GetAsyncKeyState(VK_RBUTTON)&0x8000);
            trayHideAt=right?0:now()+GetDoubleClickTime()+100;trayIgnoreRelease=twice;
            ++trayClickCount;trayLastButton=right?"right":twice?"double":"left";
            if(right){SetWindowPos(trayWindow.h,HWND_NOTOPMOST,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE);trayContextLowered=true;}
            if(safe)return;
            POINT point={(LONG)std::lround(x*trayWindow.scale),(LONG)std::lround(y*trayWindow.scale)};
            ClientToScreen(trayWindow.h,&point);
            POINT origin={0,0};ClientToScreen(trayWindow.h,&origin);
            auto pixel=[&](float value){return (int)std::lround(value*trayWindow.scale);};
            const auto cell=hit.first;
            auto bounds=std::to_wstring(origin.x+pixel(cell.left))+L","+std::to_wstring(origin.y+pixel(cell.top))
                +L","+std::to_wstring(origin.x+pixel(cell.right))+L","+std::to_wstring(origin.y+pixel(cell.bottom));
            if(host&&bridge.pid)AllowSetForegroundWindow(bridge.pid);
            auto id=std::to_wstring((int)entry["i"].num());auto key=wide(entry["key"].str());
            auto button=right?L"right":twice?L"double":L"left";
            auto cmd=host?L"tray-host click "+quote(key.empty()?id:key)+L" --button="+button+L" "+quote(L"--exe="+wide(entry["exe"].str()))+L" --x="+std::to_wstring(point.x)+L" --y="+std::to_wstring(point.y)+L" --bounds="+bounds:L"tray-click "+id;
            helper(cmd,[this](std::string raw){auto r=parseOr(raw);if(!r["ok"].boolean()){trayContext=false;trayHideAt=0;refreshTray();controlError=L"托盘图标已变化，正在刷新，请重试";message(controlError);}},true);return;
        }
        auto hits=panelHits[10];for(auto&hit:hits)if(contains(hit.first,x,y)){trayContext=false;trayContextLowered=false;trayHideAt=0;SetWindowPos(trayWindow.h,HWND_TOPMOST,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE);hit.second();return;}
    }
