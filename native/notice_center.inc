// Dedicated notification center (history list, scroll, clear all, settings).
// Reuses the persistent `notices` model and notification actions; the toast
// window (kind 7) remains unchanged for transient corner cards.

static constexpr int NoticeCenterWidth=380,NoticeCenterHeight=548,NoticeCenterRows=5;
static std::wstring noticeCenterTimeLabel(uint64_t at){
    if(!at)return L"";
    time_t sec=(time_t)(at/1000);tm lt={};localtime_s(&lt,&sec);
    wchar_t b[24];swprintf_s(b,24,L"%02d:%02d",lt.tm_hour,lt.tm_min);return b;
}
void toggleNotificationCenter(){
    if(notificationCenterWindow.h&&IsWindowVisible(notificationCenterWindow.h)&&displayForHwnd(notificationCenterWindow.h)==&screen()){
        ShowWindow(notificationCenterWindow.h,SW_HIDE);return;
    }
    notificationCenterScroll=0;
    togglePopover(notificationCenterWindow,NoticeCenterWidth,NoticeCenterHeight,false);
}
void drawNotificationCenter(Surface&s){
    float w=s.width(),h=s.height();panelHits[14].clear();
    s.fill(box(0,0,w,h),color(.94f,.972f,.992f,1.f),20);
    s.glass(box(1,1,w-2,h-2),20,.22f);
    s.text(L"通知中心",box(22,14,w-170,30),18,color(.14f,.28f,.41f),true);
    wchar_t summary[64];swprintf_s(summary,64,L"%d 条通知",(int)notices.size());
    s.text(summary,box(w-172,19,118,24),10,color(.36f,.52f,.65f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
    auto close=box(w-45,14,28,28);s.text(L"×",close,19,color(.32f,.47f,.60f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    panelHits[14].emplace_back(close,[this]{ShowWindow(notificationCenterWindow.h,SW_HIDE);});
    int total=(int)notices.size();
    if(total==0){
        s.text(L"暂无通知",box(24,188,w-48,44),15,color(.32f,.49f,.62f),true,DWRITE_TEXT_ALIGNMENT_CENTER);
        s.text(L"新的系统提醒、QQ / 微信消息会保留在这里",box(24,240,w-48,26),10,color(.43f,.58f,.69f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        s.text(L"新的提醒弹出时也可从顶部栏「通知」再次打开本中心",box(24,274,w-48,40),9,color(.48f,.61f,.71f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    }else{
        int maxScroll=std::max(0,total-NoticeCenterRows);
        notificationCenterScroll=std::clamp(notificationCenterScroll,0,maxScroll);
        float listTop=68,rowH=78,gap=8;
        for(int i=0;i<NoticeCenterRows;++i){
            int view=notificationCenterScroll+i;if(view>=total)break;
            int index=total-1-view;auto&n=notices[index];
            auto row=box(14,listTop+i*(rowH+gap),w-28,rowH);
            s.fill(row,color(1,1,1,.42f),11);s.stroke(row,color(1,1,1,.52f),11);
            s.fill(box(row.left,row.top+12,2,rowH-24),accent(.58f),1);
            drawIcon(s,n.exe,box(row.left+10,row.top+9,28,28));
            s.text(n.app,box(row.left+46,row.top+5,row.right-row.left-126,19),10,color(.28f,.45f,.59f),true);
            s.text(noticeCenterTimeLabel(n.at),box(row.right-68,row.top+5,44,19),9,color(.46f,.60f,.71f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
            s.text(n.title.empty()?L"新通知":n.title,box(row.left+46,row.top+23,row.right-row.left-60,21),11,color(.13f,.28f,.40f),true);
            s.paragraph(n.body,box(row.left+12,row.top+47,row.right-row.left-52,25),10,color(.10f,.22f,.32f));
            auto dismiss=box(row.right-28,row.top+30,22,22);s.text(L"×",dismiss,14,color(.30f,.46f,.60f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
            panelHits[14].emplace_back(dismiss,[this,index]{dismissNotification(index);paint(notificationCenterWindow);});
            panelHits[14].emplace_back(box(row.left,row.top,row.right-row.left-32,row.bottom-row.top),[this,index,n]{openNotification(n);dismissNotification(index);paint(notificationCenterWindow);});
        }
        if(total>NoticeCenterRows)s.text(L"滚动查看更多较早的通知",box(20,h-72,w-40,18),9,color(.42f,.57f,.68f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    }
    float fy=h-42;
    auto btn=[&](float bx,float bw,const std::wstring&label,std::function<void()>fn,bool enabled=true){
        auto b=box(bx,fy,bw,30);
        s.fill(b,enabled?color(1,1,1,.46f):color(1,1,1,.20f),9);
        if(enabled)s.stroke(b,color(1,1,1,.58f),9);
        s.text(label,b,10,enabled?color(.20f,.37f,.52f):color(.48f,.58f,.68f,.75f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        if(enabled)panelHits[14].emplace_back(b,std::move(fn));
    };
    btn(20,(w-52)/2,L"清空全部",[this]{notices.clear();notificationScroll=0;notificationCenterScroll=0;saveNotifications();paintShells();placeNotifications();paint(notificationCenterWindow);},!notices.empty());
    btn(20+(w-52)/2+12,(w-52)/2,L"通知设置",[this]{launch(L"ms-settings:notifications");});
}
void notificationCenterClick(float x,float y){
    auto hits=panelHits[14];for(auto&hit:hits)if(contains(hit.first,x,y)){hit.second();return;}
}
void notificationCenterKey(WPARAM k){
    if(k==VK_ESCAPE){ShowWindow(notificationCenterWindow.h,SW_HIDE);return;}
    if(k==VK_PRIOR){notificationCenterScroll=std::clamp(notificationCenterScroll-NoticeCenterRows,0,std::max(0,(int)notices.size()-NoticeCenterRows));paint(notificationCenterWindow);return;}
    if(k==VK_NEXT){notificationCenterScroll=std::clamp(notificationCenterScroll+NoticeCenterRows,0,std::max(0,(int)notices.size()-NoticeCenterRows));paint(notificationCenterWindow);return;}
}
