// Calendar world clocks: multiple time zones shown under the calendar popup.
// Settings key "worldClocks" stores IANA-like catalog IDs (max 4).

void loadWorldClocks(){
    worldClocks.clear();
    if(settings.has("worldClocks")){
        for(auto&x:settings["worldClocks"].items()){
            auto id=wide(x.str());if(!findWorldCity(id))continue;
            if(std::find(worldClocks.begin(),worldClocks.end(),id)==worldClocks.end()&&worldClocks.size()<4)worldClocks.push_back(id);
        }
    }
    if(!settings.has("worldClocks")){
        worldClocks={L"Asia/Tokyo",L"Europe/London",L"America/New_York"};
        Json arr=Json::Array{};for(auto&id:worldClocks)arr.items().push_back(utf8(id));settings["worldClocks"]=std::move(arr);save();
    }
}
void saveWorldClocks(){
    Json arr=Json::Array{};for(auto&id:worldClocks)arr.items().push_back(utf8(id));settings["worldClocks"]=std::move(arr);save();
}
int calendarWorldHeight(){
    return 562+(int)worldClocks.size()*34;
}
void resizeCalendarPopup(){
    if(!calendarWindow.h||!IsWindowVisible(calendarWindow.h))return;
    float scale=GetDpiForWindow(calendarWindow.h)/96.f;
    int pw=(int)(370*scale),ph=(int)(calendarWorldHeight()*scale);
    RECT cur={};GetWindowRect(calendarWindow.h,&cur);
    int x=cur.left,y=cur.top;
    MONITORINFO mi={sizeof(mi)};if(GetMonitorInfoW(MonitorFromWindow(calendarWindow.h,MONITOR_DEFAULTTONEAREST),&mi)){
        x=std::clamp(x,(int)mi.rcWork.left+8,std::max((int)mi.rcWork.left+8,(int)mi.rcWork.right-pw-8));
        y=std::clamp(y,(int)mi.rcWork.top+8,std::max((int)mi.rcWork.top+8,(int)mi.rcWork.bottom-ph-8));
    }
    SetWindowPos(calendarWindow.h,HWND_TOPMOST,x,y,pw,ph,SWP_NOACTIVATE);
    calendarWindow.scale=scale;calendarWindow.surface->scale=scale;calendarWindow.surface->pw=calendarWindow.surface->ph=0;
    paint(calendarWindow);
}
void addWorldClock(){
    if(worldClocks.size()>=4)return;
    for(auto&c:worldCityCatalog()){
        std::wstring id=c.id;
        if(std::find(worldClocks.begin(),worldClocks.end(),id)==worldClocks.end()){worldClocks.push_back(id);saveWorldClocks();resizeCalendarPopup();return;}
    }
}
void removeWorldClock(size_t index){
    if(index>=worldClocks.size())return;
    worldClocks.erase(worldClocks.begin()+(ptrdiff_t)index);saveWorldClocks();resizeCalendarPopup();
}
void cycleWorldClock(size_t index){
    if(index>=worldClocks.size())return;
    auto&catalog=worldCityCatalog();if(catalog.empty())return;
    int start=0;for(size_t i=0;i<catalog.size();++i)if(worldClocks[index]==catalog[i].id){start=(int)i;break;}
    for(size_t step=1;step<=catalog.size();++step){
        auto&candidate=catalog[(start+step)%catalog.size()];std::wstring id=candidate.id;
        if(std::find(worldClocks.begin(),worldClocks.end(),id)!=worldClocks.end())continue;
        worldClocks[index]=id;saveWorldClocks();resizeCalendarPopup();return;
    }
}
void drawWorldClockSection(Surface&s){
    float w=s.width();
    float base=494;
    s.line(22,base,w-22,base,color(.64f,.78f,.88f,.4f));
    s.text(L"世界时钟",box(26,base+8,150,22),11,color(.23f,.38f,.48f),true);
    auto add=box(w-112,base+6,88,24);
    s.text(L"＋ 添加城市",add,10,accent(),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    panelHits[8].emplace_back(add,[this]{addWorldClock();});
    SYSTEMTIME local={};GetLocalTime(&local);
    static const wchar_t* weekShort[]={L"日",L"一",L"二",L"三",L"四",L"五",L"六"};
    float rowY=base+36;
    for(size_t i=0;i<worldClocks.size();++i){
        const auto*c=findWorldCity(worldClocks[i]);if(!c)continue;
        SYSTEMTIME zone={};if(!currentTimeInZone(c->winZone,zone))zone=local;
        auto row=box(22,rowY,w-44,30);
        s.fill(row,color(1,1,1,.30f),8);
        s.text(c->city,box(row.left+10,row.top+4,66,22),11,color(.18f,.32f,.45f),true);
        std::wstring day=worldDayLabel(zone,local);
        wchar_t dt[64];swprintf_s(dt,64,L"%s  %d/%d 周%s",day.c_str(),zone.wMonth,zone.wDay,weekShort[zone.wDayOfWeek%7]);
        s.text(dt,box(row.left+78,row.top+5,row.right-row.left-188,22),10,color(.34f,.50f,.63f));
        wchar_t tm[24];swprintf_s(tm,24,L"%02d:%02d",zone.wHour,zone.wMinute);
        s.text(tm,box(row.right-108,row.top+3,66,24),12,color(.14f,.30f,.43f),true,DWRITE_TEXT_ALIGNMENT_TRAILING);
        auto del=box(row.right-30,row.top+4,24,22);s.text(L"×",del,13,color(.42f,.56f,.68f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        panelHits[8].emplace_back(del,[this,i]{removeWorldClock(i);});
        panelHits[8].emplace_back(box(row.left,row.top,row.right-row.left-32,row.bottom-row.top),[this,i]{cycleWorldClock(i);});
        rowY+=34;
    }
}
void dumpWorldClocks(Json&j){
    Json arr=Json::Array{};for(auto&id:worldClocks)arr.items().push_back(utf8(id));j["worldClocks"]=std::move(arr);j["calendarHeight"]=calendarWorldHeight();
}
