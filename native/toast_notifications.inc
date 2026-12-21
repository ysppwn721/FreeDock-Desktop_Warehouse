// Notification-center toasts (Weixin 4.x / QQNT / Teams …). Kept apart from the
// helper's Win32 balloon/popup monitor: those apps draw self-rendered windows
// (Qt / Chromium) that the helper's UIA probe cannot read, while Windows itself
// receives their standard ToastGeneric payload. Reading it needs no injection.
inline static constexpr uint64_t ToastPollIntervalMs=1200;
inline static int64_t toastUnixMs(int64_t createdTicks){return createdTicks/10000-11644473600000LL;}
inline static uint64_t toastTextHash(const std::wstring&title,const std::wstring&body){
    uint64_t h=1469598103934665603ULL;
    auto mix=[&](const std::wstring&s){for(wchar_t c:s){h^=(uint64_t)c;h*=1099511628211ULL;}h^=0x9e3779b97f4a7c15ULL;h*=1099511628211ULL;};
    mix(title);mix(body);return h;
}
static bool toastCandidate(const std::wstring&display,const std::wstring&appId){
    auto d=lower(display),id=lower(appId),all=d+L" "+id;
    static const wchar_t*keys[]={L"微信",L"wechat",L"weixin",L"wxwork",L"wecom",L"企业微信",L"qq",L"tim",L"钉钉",L"dingtalk",L"飞书",L"feishu",L"lark",L"telegram",L"whatsapp",L"slack",L"discord",L"teams",L"outlook",L"line",L"skype"};
    for(auto k:keys)if(all.find(k)!=std::wstring::npos)return true;
    return false;
}
static std::wstring toastAppName(const std::wstring&display,const std::wstring&appId){
    auto d=lower(display),id=lower(appId),all=d+L" "+id;
    auto has=[&](const wchar_t*a){return all.find(a)!=std::wstring::npos;};
    if(has(L"微信")||has(L"wechat")||has(L"weixin"))return L"微信";
    if(has(L"企业微信")||has(L"wxwork")||has(L"wecom"))return L"企业微信";
    if(has(L"qq")||has(L"tim"))return L"QQ";
    if(has(L"钉钉")||has(L"dingtalk"))return L"钉钉";
    if(has(L"飞书")||has(L"feishu")||has(L"lark"))return L"飞书";
    return display.empty()?appId:display;
}
static std::wstring runningExeForApp(const std::wstring&app,DWORD&pid){
    pid=0;std::vector<const wchar_t*>names;
    if(app==L"微信")names={L"Weixin.exe",L"WeChat.exe",L"WeChatAppEx.exe"};
    else if(app==L"QQ")names={L"QQ.exe",L"TIM.exe"};
    else if(app==L"企业微信")names={L"WXWork.exe"};
    else if(app==L"钉钉")names={L"DingTalk.exe"};
    else if(app==L"飞书")names={L"Feishu.exe",L"Lark.exe"};
    else return {};
    HANDLE snap=CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS,0);
    if(snap==INVALID_HANDLE_VALUE)return {};
    PROCESSENTRY32W pe={sizeof(pe)};std::wstring found;
    for(BOOL ok=Process32FirstW(snap,&pe);ok;ok=Process32NextW(snap,&pe)){
        for(auto name:names)if(_wcsicmp(pe.szExeFile,name)==0){
            HANDLE p=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pe.th32ProcessID);
            if(!p)continue;
            wchar_t path[32768]={};DWORD n=32768;
            bool got=QueryFullProcessImageNameW(p,0,path,&n)!=FALSE;CloseHandle(p);
            if(got&&found.empty()){found=path;pid=pe.th32ProcessID;}
            if(got){CloseHandle(snap);return found;}
        }
    }
    CloseHandle(snap);return found;
}
void queueSystemToastPoll(bool force=false){
    if((safe&&!force)||quitting||toastPollBusy||(!initialized&&!force)||(!flag("notificationsEnabled")&&!force))return;
    toastPollBusy=true;lastToastPollAt=now();
    if(!toastWorker)toastWorker=std::make_unique<Worker>(COINIT_MULTITHREADED);
    toastWorker->add([this]{
        auto read=readSystemToasts();
        bool ok=read.ok;int access=read.access;std::wstring error=read.error;auto items=std::move(read.items);
        post([this,ok,access,error=std::move(error),items=std::move(items)]()mutable{toastPollBusy=false;applySystemToasts(ok,access,error,items);});
    });
}
void applySystemToasts(bool ok,int access,const std::wstring&error,std::vector<SystemToast>&items){
    toastAccess=access;toastError=ok?"":utf8(error);
    if(!ok){++toastReadErrors;if(toastReadErrors<=3||toastReadErrors%40==0)log("system toast read failed: "+toastError);return;}
    bool firstRead=!toastSeeded;
    if(firstRead){toastSeeded=true;log("system toast center ready items="+std::to_string(items.size())+" access="+std::to_string(access));}
    uint64_t pollAt=now();int64_t nowUnix=timestamp();bool changed=false;
    for(auto&item:items){
        uint64_t signature=toastTextHash(item.title,item.body)^((uint64_t)item.created*1099511628211ULL);
        auto found=toastSeen.find(item.id);
        if(found!=toastSeen.end()){
            if(found->second.first==signature){found->second.second=pollAt;continue;}
            found->second={signature,pollAt};
        }else{
            if(toastSeen.size()>=256){auto oldest=toastSeen.begin();for(auto it=toastSeen.begin();it!=toastSeen.end();++it)if(it->second.second<oldest->second.second)oldest=it;toastSeen.erase(oldest);}
            toastSeen.emplace(item.id,std::make_pair(signature,pollAt));
        }
        if(!item.hasText||!toastCandidate(item.display,item.appId))continue;
        int64_t created=toastUnixMs(item.created);
        // First read seeds Action Center history: never replay old messages, but
        // a toast created moments ago (Dock just started) is still shown.
        if(created<0)continue;
        if(firstRead&&created+8000<nowUnix)continue;
        if(created>nowUnix+5000)created=nowUnix;
        Notice n;n.at=(uint64_t)created;n.fromToast=true;n.toastId=item.id;n.appId=item.appId;
        n.app=toastAppName(item.display,item.appId);
        n.title=item.title.empty()?n.app:item.title;n.body=item.body;n.source=L"system-toast";
        DWORD pid=0;n.exe=runningExeForApp(n.app,pid);n.pid=pid;n.unreadCount=-1;
        bool dup=false;
        for(auto&old:notices){
            if(old.at+10000<(uint64_t)created||(uint64_t)created+10000<old.at)continue;
            if(old.fromToast&&!old.cardDismissed&&old.toastId==n.toastId&&old.title==n.title&&old.body==n.body){dup=true;break;}
            if(!old.fromToast&&!old.cardDismissed&&old.app==n.app&&old.title==n.title&&old.body==n.body){dup=true;break;}
        }
        if(dup)continue;
        n.badgeSeen=false;
        if(notices.size()>=30)notices.erase(notices.begin());
        notices.push_back(std::move(n));changed=true;++notificationReceived;
    }
    if(changed){notificationScroll=0;saveNotifications();paintShells();log("notifications received="+std::to_string(notificationReceived)+" pending="+std::to_string(notices.size())+" source=system-toast");}
    if(changed||toastDisplayDirty){toastDisplayDirty=false;placeNotifications(changed);}
}
void updateSystemToasts(uint64_t n){
    if(safe){return;}
    bool want=!safe&&initialized&&flag("notificationsEnabled")&&!quitting;
    if(want&&!toastWatcherActive){
        toastWatcherActive=startSystemToastWatcher(primary.dock.h,WM_TOAST);
        log(toastWatcherActive?"system toast watcher started":"system toast watcher unavailable; polling only");
    }
    if(!want&&toastWatcherActive){stopSystemToastWatcher();toastWatcherActive=false;log("system toast watcher stopped");}
    uint64_t interval=toastWatcherActive?4000:ToastPollIntervalMs;
    if(want&&!toastPollBusy&&(n-lastToastPollAt>=interval||toastPollNow)){toastPollNow=false;queueSystemToastPoll();}
    if(want&&toastPollNow&&!toastPollBusy)toastPollNow=false;
}
void onSystemToastChanged(){
    if(safe||quitting||!initialized||!flag("notificationsEnabled"))return;
    uint64_t n=now();
    if(toastPollBusy){toastPollNow=true;return;}
    if(n-lastToastPollAt<150){toastPollNow=true;return;}
    queueSystemToastPoll();
}
