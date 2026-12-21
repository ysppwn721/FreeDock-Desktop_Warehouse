    struct DockBadge {bool visible=false;int count=-1;uint64_t at=0;};
    bool badgeMatches(const Notice&n,const DockItem&item){
        if(n.exe.empty())return false;auto key=pathKey(n.exe);
        if(!item.target.exe.empty()&&key==pathKey(item.target.exe))return true;
        for(auto&t:item.windows)if(key==pathKey(t.exe))return true;return false;
    }
    DockBadge dockBadge(const DockItem&item){
        DockBadge result;for(auto&n:notices)if(!n.badgeSeen&&badgeMatches(n,item)&&n.at>=result.at){result.visible=true;result.count=n.unreadCount;result.at=n.at;}return result;
    }
    void acknowledgeBadge(const std::wstring&exe){
        if(exe.empty())return;auto key=pathKey(exe);bool changed=false;
        for(auto&n:notices)if(!n.badgeSeen&&!n.exe.empty()&&pathKey(n.exe)==key){n.badgeSeen=true;n.pendingCount=0;changed=true;}
        if(changed){saveNotifications();paintShells();}
    }
    void drawDockBadge(Surface&s,const DockItem&item,D2D1_RECT_F iconRect){
        auto badge=dockBadge(item);if(!badge.visible)return;
        float cy=iconRect.top+4,cx=iconRect.right-2;auto red=color(.93f,.24f,.31f);
        if(badge.count<=0){auto dot=box(cx-5,cy-5,10,10);s.fill(dot,red,5);s.stroke(dot,color(1,1,1,.95f),5,1.1f);return;}
        std::wstring text=badge.count>99?L"99+":std::to_wstring(badge.count);float width=std::max(17.f,8.f+text.size()*6.f);
        auto pill=box(cx-width/2,cy-8,width,17);s.fill(pill,red,8.5f);s.stroke(pill,color(1,1,1,.95f),8.5f,1);
        s.text(text,pill,10,color(1,1,1),true,DWRITE_TEXT_ALIGNMENT_CENTER);
    }
    static uint64_t notificationTime(const Json&raw){auto at=(uint64_t)raw.num();return at>60000000000000ULL?at-62135596800000ULL:at;}
    Notice readNotice(const Json&raw){
        Notice n;n.badgeSeen=raw["badgeSeen"].boolean();n.pendingCount=(int)raw["pendingCount"].num(n.badgeSeen?0:1);if(n.pendingCount<0||n.pendingCount>1000000)n.pendingCount=n.badgeSeen?0:1;n.unreadCount=(int)raw["unreadCount"].num(-1);if(n.unreadCount<0||n.unreadCount>1000000)n.unreadCount=-1;n.seq=(uint64_t)raw["seq"].num();n.at=notificationTime(raw["at"]);n.app=wide(raw["app"].str("应用"));n.title=wide(raw["title"].str());n.body=wide(raw["body"].str());n.exe=wide(raw["exe"].str());n.key=wide(raw["key"].str());n.source=wide(raw["source"].str());n.owner=(HWND)(intptr_t)raw["hwnd"].num();n.pid=(DWORD)raw["pid"].num();n.fromToast=raw["toast"].boolean();n.toastId=(uint32_t)raw["toastId"].num();n.appId=wide(raw["appId"].str());return n;
    }
    bool unconfirmedLegacyNotice(const Notice& n) {
        return n.unreadCount<=0 && (n.source==L"shell-attention" || n.source==L"popup-attention" || n.source==L"tray-attention");
    }
    bool attentionNotice(const Notice& n) {
        return n.source==L"unread-tooltip" || n.source==L"tray-attention" || n.source==L"shell-attention" || n.source==L"popup-attention" || n.source==L"wechat-blink" || n.source==L"wechat-flash";
    }
    bool messageEventNotice(const Notice& n) {
        // These sources describe an actual arrival/attention event. Purely
        // state-syncing packets (badge-state) are handled separately so they
        // cannot resurrect a card the user just dismissed.
        if(n.source==L"badge-state")return false;
        return attentionNotice(n)||n.source==L"popup"||n.source==L"balloon";
    }
    void loadNotifications(){
        if(safe)return;
        try{
            auto saved=Json::parse(readFile(data/L"notifications.json"));
            for(auto&raw:saved.items()){
                auto n=readNotice(raw);
                notificationCursor=std::max(notificationCursor,n.at);
                n.cardDismissed=raw["cardDismissed"].boolean();if(n.at && !unconfirmedLegacyNotice(n) && (!n.title.empty() || !n.body.empty()))notices.push_back(std::move(n));
            }
            if(notices.size()>30)notices.erase(notices.begin(),notices.end()-30);
        }catch(...){}
    }
    void saveNotifications(){
        if(safe)return;Json saved=Json::Array{};for(auto&n:notices){Json x=Json::Object{};x["badgeSeen"]=n.badgeSeen;x["pendingCount"]=n.pendingCount;x["unreadCount"]=n.unreadCount;x["seq"]=(long long)n.seq;x["at"]=(long long)n.at;x["app"]=utf8(n.app);x["title"]=utf8(n.title);x["body"]=utf8(n.body);x["exe"]=utf8(n.exe);x["key"]=utf8(n.key);x["source"]=utf8(n.source);x["hwnd"]=(long long)(intptr_t)n.owner;x["pid"]=(long long)n.pid;if(n.fromToast){x["toast"]=true;x["toastId"]=(long long)n.toastId;x["appId"]=utf8(n.appId);}if(n.cardDismissed)x["cardDismissed"]=true;saved.items().push_back(x);}try{atomicWrite(data/L"notifications.json",saved.dump()+"\n");}catch(...){}
    }
    void acceptNotifications(const Json&batch,uint64_t latest){
        bool changed=false;auto before=notificationCursor;HWND foreground=GetForegroundWindow();
        auto foregroundExe=appWindow(foreground)?std::wstring():exeOf(foreground);
        for(auto&raw:batch.items()){
            auto n=readNotice(raw);if(n.at<=before||unconfirmedLegacyNotice(n))continue;
            bool inFront=!n.exe.empty()&&!foregroundExe.empty()&&pathKey(n.exe)==pathKey(foregroundExe);
            if(inFront)for(auto&old:notices)if(!old.badgeSeen&&!old.exe.empty()&&pathKey(old.exe)==pathKey(n.exe)){old.badgeSeen=true;old.pendingCount=0;changed=true;}
            if(n.source==L"badge-state"){
                if(n.exe.empty()||n.unreadCount<0)continue;bool handled=false;
                if(n.unreadCount==0){for(auto&old:notices)if(!old.badgeSeen&&!old.exe.empty()&&pathKey(old.exe)==pathKey(n.exe)){old.badgeSeen=true;old.pendingCount=0;changed=true;}continue;}
                for(auto&old:notices)if(!old.badgeSeen&&!old.exe.empty()&&pathKey(old.exe)==pathKey(n.exe)){old.unreadCount=n.unreadCount;changed=handled=true;}
                if(handled||inFront)continue;
                n.title=n.app+L"有新消息";n.body=L"点击查看未读消息。";n.source=L"tray-attention";
            }
            if(n.title.empty()&&n.body.empty())continue;
            if(attentionNotice(n)&&n.source!=L"badge-state"){
                bool covered=false;
                for(auto&old:notices)if(old.fromToast&&!old.cardDismissed&&old.app==n.app&&old.at+15000>=n.at&&n.at+15000>=old.at){covered=true;break;}
                if(covered)continue;
            }
            ++notificationReceived;n.badgeSeen=n.badgeSeen||inFront;n.pendingCount=n.badgeSeen?0:1;
            if(n.source!=L"system-toast"){bool duplicate=false;for(auto&old:notices)if(old.fromToast&&!old.cardDismissed&&old.app==n.app&&old.title==n.title&&old.body==n.body&&old.at+12000>=n.at&&n.at+12000>=old.at){duplicate=true;break;}if(duplicate)continue;}
            bool merged=false;for(auto it=notices.rbegin();it!=notices.rend();++it){
                if(it->pid!=n.pid||it->exe!=n.exe||n.at<it->at||n.at-it->at>10000)continue;
                if(attentionNotice(n)||it->title==n.title&&it->body==n.body){
                    if((n.source==L"wechat-blink"||n.source==L"wechat-flash")&&n.at>it->at){
                        // A WeChat per-message flash burst (or a new blink episode
                        // when the shell flash was unavailable) is a new message even when
                        // the generic "有新消息" title/body repeats inside 10 seconds.
                        // Refresh the row, advance its unacknowledged event count,
                        // mark it unread again and re-show the card. The count is
                        // what the top bar keeps showing after the user closes it.
                        int pending=(it->badgeSeen?0:it->pendingCount)+1;
                        it->pendingCount=n.badgeSeen?0:pending;
                        it->at=n.at;it->seq=n.seq;it->badgeSeen=n.badgeSeen;it->unreadCount=n.unreadCount;it->key=n.key;it->source=n.source;it->title=n.title;it->body=n.body;it->fromToast=false;it->cardDismissed=false;changed=true;
                    }else if(messageEventNotice(n)&&n.at>it->at){
                        // A fresh message/attention event for the same app must
                        // reopen a card closed with X. Refresh the row with the
                        // generic arrival text instead of showing stale details
                        // from the previous message as if they were new.
                        int pending=(it->badgeSeen?0:it->pendingCount)+1;
                        it->pendingCount=n.badgeSeen?0:pending;
                        it->at=n.at;it->seq=n.seq;it->badgeSeen=n.badgeSeen;it->unreadCount=n.unreadCount>=0?n.unreadCount:-1;it->key=n.key;it->source=n.source;it->title=n.title;it->body=n.body;it->fromToast=false;it->cardDismissed=false;changed=true;
                    }else if(n.unreadCount>=0){it->unreadCount=n.unreadCount;it->badgeSeen=it->badgeSeen||n.badgeSeen;if(it->badgeSeen)it->pendingCount=0;changed=true;}
                    merged=true;break;
                }
                if(attentionNotice(*it)){if(n.unreadCount<0)n.unreadCount=it->unreadCount;if(it->badgeSeen){if(n.badgeSeen)n.pendingCount=0;}else n.pendingCount=it->pendingCount;*it=std::move(n);changed=merged=true;break;}
            }
            if(!merged){notices.push_back(std::move(n));changed=true;}
        }
        if(latest>0)notificationCursor=std::max(notificationCursor,latest);
        if(notices.size()>30)notices.erase(notices.begin(),notices.begin()+(notices.size()-30));
        if(changed){notificationScroll=0;saveNotifications();paintShells();log("notifications received="+std::to_string(notificationReceived)+" pending="+std::to_string(notices.size())+" unread="+std::to_string(pendingNoticeCount())+" visible="+std::to_string(liveNoticeCards()));}
        placeNotifications(changed);
    }
    void openNotification(Notice n){
        if(n.fromToast&&n.toastId){uint32_t id=n.toastId;if(toastWorker)toastWorker->add([id]{removeSystemToast(id);});}
        DWORD pid=n.pid;std::wstring exe=n.exe;
        if(exe.empty()&&!n.app.empty())exe=runningExeForApp(n.app,pid);
        if(!exe.empty()){activateApplication(exe,exe,pid,n.key);return;}
        if(!n.appId.empty()){try{launch(L"explorer.exe",L"shell:AppsFolder\\"+n.appId);}catch(...){}}else message(L"请在托盘中打开 "+n.app+L" 后重试。");
    }
    int liveNoticeCards()const{int count=0;for(auto&n:notices)if(!n.cardDismissed)++count;return count;}
    bool hasUnreadNotices()const{for(auto&n:notices)if(!n.badgeSeen)return true;return false;}
    int pendingNoticeCount()const{int count=0;for(auto&n:notices)if(!n.badgeSeen)count+=std::max(1,n.pendingCount);return count;}
    void hideNotificationCard(int index){
        // The row's X only dismisses the transient card. Keep the notice as pending
        // unread history so the top-bar bell shows a red dot/count and the Dock badge
        // stays visible until the user opens the app or removes it in the center.
        if(index<0||index>=(int)notices.size())return;
        auto&n=notices[index];
        if(n.badgeSeen||n.pendingCount<=0)n.pendingCount=std::max(1,n.pendingCount);
        n.cardDismissed=true;
        // Closing without opening the source is not an acknowledgement: leave
        // it unread even if the app happened to own the foreground at arrival.
        n.badgeSeen=false;
        notificationScroll=std::clamp(notificationScroll,0,std::max(0,liveNoticeCards()-NoticePage));
        log("notifications card collapsed pending="+std::to_string(notices.size())+" unread="+std::to_string(pendingNoticeCount())+" visible="+std::to_string(liveNoticeCards()));
        saveNotifications();paintShells();placeNotifications();
    }
    void collapseNotificationCards(){
        // The X in the corner-card header closes the whole transient stack, not the
        // notification history. Every live card becomes pending/unread; permanent
        // deletion stays an explicit action in the notification center.
        bool changed=false;
        for(auto&n:notices)if(!n.cardDismissed){if(n.badgeSeen||n.pendingCount<=0)n.pendingCount=std::max(1,n.pendingCount);n.cardDismissed=true;n.badgeSeen=false;changed=true;}
        notificationScroll=0;
        if(changed){log("notifications cards collapsed pending="+std::to_string(notices.size())+" unread="+std::to_string(pendingNoticeCount())+" visible=0");saveNotifications();paintShells();placeNotifications();}
    }
    void dismissNotification(int index){
        if(index<0||index>=(int)notices.size())return;
        log("notifications dismiss index="+std::to_string(index)+" pendingBefore="+std::to_string(notices.size()));
        notices.erase(notices.begin()+index);
        notificationScroll=std::min(notificationScroll,std::max(0,liveNoticeCards()-NoticePage));
        saveNotifications();paintShells();placeNotifications();
    }
    static constexpr int NoticePage=3;
    static constexpr float NoticeWidth=356,NoticeHeader=36,NoticeRow=84,NoticeGap=6;
    void placeNotifications(bool redraw=true){
        int live=liveNoticeCards();
        if(live==0){if(notifications.h)ShowWindow(notifications.h,SW_HIDE);if(notificationCenterWindow.h&&IsWindowVisible(notificationCenterWindow.h))paint(notificationCenterWindow);return;}
        if(!notifications.h)create(notifications,(int)NoticeWidth,130,WS_EX_TOOLWINDOW|WS_EX_TOPMOST|WS_EX_NOREDIRECTIONBITMAP);
        float scale=GetDpiForWindow(notifications.h)/96.f;int count=(int)std::min(NoticePage,live);
        int width=(int)(NoticeWidth*scale),height=(int)((NoticeHeader+count*(NoticeRow+NoticeGap)+4+(live>NoticePage?22:0))*scale);
        MONITORINFO mi={sizeof(mi)};GetMonitorInfoW(MonitorFromPoint(POINT{0,0},MONITOR_DEFAULTTOPRIMARY),&mi);
        int x=mi.rcMonitor.right-width-(int)(16*scale),y=mi.rcMonitor.top+(int)((flag("topbarEnabled")?40:16)*scale);
        RECT current={};GetWindowRect(notifications.h,&current);bool changed=current.left!=x||current.top!=y||current.right-current.left!=width||current.bottom-current.top!=height;
        bool visible=IsWindowVisible(notifications.h)!=FALSE;if(changed||!visible)SetWindowPos(notifications.h,HWND_TOPMOST,x,y,width,height,SWP_NOACTIVATE|SWP_SHOWWINDOW);
        if(std::abs(notifications.scale-scale)>.01f){notifications.scale=scale;notifications.surface->scale=scale;notifications.surface->pw=notifications.surface->ph=0;redraw=true;}
        if(redraw||changed||!visible)paint(notifications);
        if(notificationCenterWindow.h&&IsWindowVisible(notificationCenterWindow.h))paint(notificationCenterWindow);
    }
    void drawNotifications(Surface&s){
        float w=s.width(),h=s.height();s.glass(box(1,1,w-2,h-2),16,.32f);notificationHits.clear();
        std::vector<int> live;for(int i=(int)notices.size()-1;i>=0;--i)if(!notices[i].cardDismissed)live.push_back(i);
        s.text(L"通知",box(15,6,90,24),13,color(.08f,.18f,.27f),true);
        s.text(std::to_wstring(live.size())+L" 条未关闭",box(w-135,7,88,23),9,color(.32f,.48f,.61f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
        auto collapse=box(w-36,7,24,23);s.text(L"×",collapse,17,color(.28f,.44f,.58f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        notificationHits.emplace_back(collapse,[this]{collapseNotificationCards();});
        float y=NoticeHeader;int count=std::min(NoticePage,(int)live.size());
        for(int i=0;i<count;++i){
            int pos=notificationScroll+i;if(pos>= (int)live.size())break;int index=live[pos];auto&n=notices[index];auto row=box(8,y,w-16,NoticeRow);
            s.fill(row,color(.92f,.98f,1,.38f),11);s.stroke(row,color(1,1,1,.34f),11);
            s.fill(box(row.left,row.top+13,2,NoticeRow-26),accent(.62f),1);drawIcon(s,n.exe,box(row.left+10,row.top+10,28,28));
            s.text(n.app,box(row.left+47,row.top+3,row.right-row.left-83,19),10,color(.27f,.44f,.58f),true);
            auto close=box(row.right-27,row.top+3,22,22);s.text(L"×",close,15,color(.28f,.45f,.58f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
            n.row=row;n.dismiss=close;notificationHits.emplace_back(close,[this,index]{hideNotificationCard(index);});
            s.text(n.title.empty()?L"新通知":n.title,box(row.left+47,row.top+23,row.right-row.left-59,21),11,color(.13f,.28f,.40f),true);
            s.paragraph(n.body,box(row.left+12,row.top+48,row.right-row.left-24,31),10,color(.10f,.22f,.32f));
            notificationHits.emplace_back(row,[this,index,n]{openNotification(n);dismissNotification(index);});y+=NoticeRow+NoticeGap;
        }
        if(live.size()>NoticePage)s.text(L"滚动查看较早的通知",box(16,h-25,w-32,19),9,color(.31f,.48f,.61f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    }
    void notificationClick(float x,float y){auto hits=notificationHits;for(auto&hit:hits)if(contains(hit.first,x,y)){hit.second();return;}}
