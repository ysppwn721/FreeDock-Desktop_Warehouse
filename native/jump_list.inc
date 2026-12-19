// Jump List "Recent files" for Dock / Launchpad application menus.
// Primary source: Windows IApplicationDocumentLists(ADLT_RECENT) for the app's
// AUMID. Fallback: %APPDATA%\Microsoft\Windows\Recent shortcuts whose target
// is a document associated with the application's executable.

static std::wstring recentTrim(std::wstring s,size_t maxChars=54){
    if(s.size()<=maxChars)return s;
    return s.substr(0,maxChars-1)+L"…";
}
static std::vector<RecentFileInfo> queryJumpListCom(const std::wstring& appId){
    std::vector<RecentFileInfo> out;
    if(appId.empty())return out;
    try{
        ComPtr<IApplicationDocumentLists> lists;
        HRESULT hr=CoCreateInstance(CLSID_ApplicationDocumentLists,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&lists));
        if(FAILED(hr)||!lists)return out;
        hr=lists->SetAppID(appId.c_str());
        if(FAILED(hr))return out;
        ComPtr<IObjectArray> items;
        hr=lists->GetList(ADLT_RECENT,0,IID_PPV_ARGS(&items));
        if(FAILED(hr)||!items)return out;
        UINT count=0;if(FAILED(items->GetCount(&count)))return out;
        for(UINT i=0;i<count&&out.size()<12;++i){
            ComPtr<IShellItem> si;if(FAILED(items->GetAt(i,IID_PPV_ARGS(&si)))||!si)continue;
            PWSTR display=nullptr,path=nullptr;
            if(SUCCEEDED(si->GetDisplayName(SIGDN_NORMALDISPLAY,&display))&&display){}
            if(FAILED(si->GetDisplayName(SIGDN_DESKTOPABSOLUTEPARSING,&path))||!path){if(display)CoTaskMemFree(display);continue;}
            std::wstring p=path;std::wstring name=display?display:L"";
            if(display)CoTaskMemFree(display);CoTaskMemFree(path);
            if(p.empty()||p.rfind(L"http",0)==0||p.find(L"::")!=std::wstring::npos)continue;
            std::error_code ec;if(!fs::exists(fs::path(p),ec))continue;
            if(name.empty())name=fs::path(p).filename().wstring();
            bool dup=false;for(auto&e:out)if(_wcsicmp(e.path.c_str(),p.c_str())==0){dup=true;break;}
            if(!dup)out.push_back({name,p});
        }
    }catch(...){}
    return out;
}
static std::vector<RecentFileInfo> queryRecentFolderFallback(const std::wstring& exe){
    std::vector<RecentFileInfo> out;
    if(exe.empty())return out;
    wchar_t exeFull[MAX_PATH]={};DWORD n=GetFullPathNameW(exe.c_str(),MAX_PATH,exeFull,nullptr);std::wstring exeNormalized=n&&n<MAX_PATH?lower(exeFull):lower(exe);
    std::error_code ec;fs::path recent=known(FOLDERID_Recent);
    if(recent.empty()||!fs::exists(recent,ec))return out;
    struct Link{fs::path path;uint64_t stamp;};std::vector<Link> links;
    try{
        for(auto&it:fs::directory_iterator(recent,ec)){
            if(it.path().extension()!=L".lnk")continue;
            std::error_code se;auto t=fs::last_write_time(it.path(),se);if(se)continue;
            links.push_back({it.path(),(uint64_t)t.time_since_epoch().count()});
        }
    }catch(...){return out;}
    std::sort(links.begin(),links.end(),[](const Link&a,const Link&b){return a.stamp>b.stamp;});
    size_t examined=0;
    for(auto&lnk:links){
        if(out.size()>=8||examined>=80)break;
        ++examined;
        Target rt=resolve(lnk.path);
        std::wstring target=rt.exe;if(target.empty())continue;
        std::error_code xe;if(!fs::exists(fs::path(target),xe))continue;
        wchar_t ext[MAX_PATH]={};wcsncpy_s(ext,fs::path(target).extension().c_str(),_TRUNCATE);
        if(!ext[0])continue;
        wchar_t assoc[1024]={};DWORD sz=1024;
        if(FAILED(AssocQueryStringW(ASSOCF_NONE,ASSOCSTR_EXECUTABLE,ext,nullptr,assoc,&sz)))continue;
        wchar_t assocFull[MAX_PATH]={};DWORD an=GetFullPathNameW(assoc,MAX_PATH,assocFull,nullptr);
        std::wstring assocNorm=an&&an<MAX_PATH?lower(assocFull):lower(assoc);
        if(assocNorm!=exeNormalized)continue;
        std::wstring nm=fs::path(target).filename().wstring();
        bool dup=false;for(auto&e:out)if(_wcsicmp(e.path.c_str(),target.c_str())==0){dup=true;break;}
        if(!dup)out.push_back({nm,target});
    }
    return out;
}
std::vector<RecentFileInfo> recentFilesForApp(const std::wstring& appIdIn,const std::wstring& exeIn,const std::wstring& fallbackPath){
    std::wstring appId=appIdIn,exe=exeIn;
    if(!fallbackPath.empty()){
        std::wstring lowFallback=lower(fallbackPath);
        if(lowFallback.rfind(L"shell:appsfolder\\",0)==0&&appId.empty())appId=fallbackPath.substr(wcslen(L"shell:appsfolder\\"));
        if(exe.empty()&&!fallbackPath.empty()&&lower(fs::path(fallbackPath).extension().wstring())==L".exe")exe=fallbackPath;
        if((appId.empty()||exe.empty())&&lower(fs::path(fallbackPath).extension().wstring())==L".lnk"){
            try{Target t=resolve(fallbackPath);if(appId.empty())appId=t.appId;if(exe.empty())exe=t.exe;}catch(...){}
        }
    }
    if(appId.rfind(L"id:",0)==0)appId=appId.substr(3);
    std::wstring key=lower(appId.empty()?exe:appId);
    if(key.empty())return {};
    uint64_t at=now();
    auto cached=recentFileCache.find(key);
    if(cached!=recentFileCache.end()&&at>=cached->second.at&&at-cached->second.at<60000)return cached->second.files;
    std::vector<RecentFileInfo> files;
    if(!appId.empty())files=queryJumpListCom(appId);
    if(files.empty()&&!exe.empty())files=queryRecentFolderFallback(exe);
    if(recentFileCache.size()>=64)recentFileCache.clear();
    recentFileCache[key]=RecentCacheEntry{files,at};
    log("jump list recent app="+utf8(appId.empty()?exe:appId)+" files="+std::to_string(files.size()));
    return files;
}
int popupWithRecent(Window& w,std::vector<std::pair<std::wstring,int>> rows,const std::wstring& recentLabel,const std::vector<RecentFileInfo>& files){
    HMENU m=CreatePopupMenu();
    for(auto&r:rows){
        if(r.first.empty())AppendMenuW(m,MF_SEPARATOR,0,nullptr);
        else AppendMenuW(m,MF_STRING|(r.second?0:MF_GRAYED),r.second,r.first.c_str());
    }
    if(!files.empty()){
        HMENU sub=CreatePopupMenu();
        for(size_t i=0;i<files.size();++i){
            std::wstring text=recentTrim(files[i].name.empty()?files[i].path:files[i].name);
            AppendMenuW(sub,MF_STRING,20000+(UINT)i,text.c_str());
        }
        AppendMenuW(m,MF_POPUP,(UINT_PTR)sub,recentLabel.c_str());
    }else{
        AppendMenuW(m,MF_STRING|MF_GRAYED,0,(recentLabel+L"（暂无）").c_str());
    }
    POINT p;GetCursorPos(&p);menu=true;menuDisplay=screen().key;SetForegroundWindow(w.h);
    int id=(int)TrackPopupMenuEx(m,TPM_RETURNCMD|TPM_RIGHTBUTTON,p.x,p.y,w.h,nullptr);
    DestroyMenu(m);menu=false;menuDisplay.clear();return id;
}
void openRecentFile(const RecentFileInfo& f){
    if(f.path.empty())return;
    std::error_code ec;if(!fs::exists(fs::path(f.path),ec)){message(L"最近文件已不存在："+f.path);paint(panel);return;}
    try{launch(f.path);}catch(const std::exception&e){message(L"打开最近文件失败："+wide(e.what()));paint(panel);}
}
