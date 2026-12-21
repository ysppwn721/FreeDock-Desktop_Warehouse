// Sprint 2 UX helpers: profile/theme packages, diagnostics report, hotkey &
// corner-action pickers. These run on the UI thread and use only local files.

void messageBox(const std::wstring& text,const std::wstring& caption){
    MessageBoxW(options.h?options.h:primary.dock.h,text.c_str(),caption.c_str(),MB_OK|MB_ICONWARNING);
}
static const std::vector<std::pair<const char*,const wchar_t*>>& cornerActionTable(){
    static const std::vector<std::pair<const char*,const wchar_t*>> t={
        {"launcher",L"桌面仓库 / 搜索"},{"desktop",L"显示桌面"},{"overview",L"窗口总览"},
        {"controls",L"控制中心"},{"wifi",L"Wi-Fi 浮层"},{"bluetooth",L"蓝牙浮层"},
        {"settings",L"设置"},{"none",L"无动作"}
    };
    return t;
}
std::wstring cornerActionLabel(const std::string& value){
    for(auto&p:cornerActionTable())if(value==p.first)return p.second;
    return L"桌面仓库 / 搜索";
}
void cycleCornerAction(bool left){
    std::string key=left?"cornerLeftAction":"cornerRightAction";
    std::string cur=settings[key].str(left?"launcher":"desktop");
    auto&t=cornerActionTable();size_t idx=0;for(size_t i=0;i<t.size();++i)if(cur==t[i].first){idx=i;break;}
    idx=(idx+1)%t.size();settings[key]=t[idx].first;save();log(std::string("corner action ")+(left?"left":"right")+"="+t[idx].first);
    message((left?L"左上角动作：" : L"右上角动作：")+std::wstring(t[idx].second));paint(options);
}
void cycleHotkeyPreset(){
    static const std::vector<std::pair<const char*,const wchar_t*>> presets={
        {"Control+Alt+Space",L"Ctrl+Alt+Space"},{ "Control+Shift+Space",L"Ctrl+Shift+Space"},{ "Control+Alt+K",L"Ctrl+Alt+K"},{ "Alt+F1",L"Alt+F1"}
    };
    std::string cur=settings["hotkey"].str("Control+Alt+Space");size_t idx=0;for(size_t i=0;i<presets.size();++i)if(cur==presets[i].first){idx=i;break;}
    idx=(idx+1)%presets.size();settings["hotkey"]=presets[idx].first;save();registerHotkey();
    message(L"主搜索热键："+std::wstring(presets[idx].second));paint(options);
}
Json profileSnapshot(){
    Json snapshot=settings;
    if(snapshot.object())for(const char*k:{"lastOpened","appLaunchCounts","updatedAt","hotkey"})std::get<Json::Object>(snapshot.v).erase(k);
    return snapshot;
}
fs::path profileDirectory(){return data/L"profiles";}
std::wstring profileFileDialog(bool save){
    wchar_t file[MAX_PATH]=L"DesktopVault-profile.json";
    OPENFILENAMEW ofn={sizeof(ofn)};ofn.hwndOwner=options.h?options.h:primary.dock.h;
    ofn.lpstrFilter=L"DesktopVault Profile (*.json)\0*.json\0All files\0*.*\0";ofn.lpstrFile=file;ofn.nMaxFile=MAX_PATH;
    ofn.lpstrTitle=save?L"导出当前 Profile / 主题包":L"导入 Profile / 主题包";
    ofn.Flags=OFN_EXPLORER|OFN_PATHMUSTEXIST|OFN_NOCHANGEDIR|(save?OFN_OVERWRITEPROMPT:OFN_FILEMUSTEXIST);
    std::wstring documents=known(FOLDERID_Documents);if(!documents.empty())ofn.lpstrInitialDir=documents.c_str();
    BOOL ok=save?GetSaveFileNameW(&ofn):GetOpenFileNameW(&ofn);
    return ok?std::wstring(file):std::wstring();
}
void saveProfileDialog(){
    std::wstring name=ask(L"保存为 Profile / 主题包",L"我的配置");if(name.empty())return;
    if(name.find_first_of(L"\\/:*?\"<>|")!=std::wstring::npos){message(L"名称不能包含 \\ / : * ? \" < > |");return;}
    try{
        fs::create_directories(profileDirectory());
        Json p=Json::Object{};p["name"]=utf8(name);p["createdAt"]=timestamp();p["version"]=DESKTOP_VAULT_VERSION;p["settings"]=profileSnapshot();
        fs::path target=profileDirectory()/(L"profile-"+std::to_wstring(timestamp())+L".json");
        atomicWrite(target,p.dump()+"\n");log("profile saved name="+utf8(name));
        message(L"已保存 Profile："+name);paint(options);
    }catch(const std::exception&e){message(L"保存 Profile 失败："+wide(e.what()));}
}
void exportProfileDialog(){
    std::wstring file=profileFileDialog(true);if(file.empty())return;
    try{
        Json p=Json::Object{};p["name"]=L"DesktopVault 导出的配置";p["createdAt"]=timestamp();p["version"]=DESKTOP_VAULT_VERSION;p["settings"]=profileSnapshot();
        atomicWrite(fs::path(file),p.dump()+"\n");message(L"已导出配置："+fs::path(file).filename().wstring());
    }catch(const std::exception&e){message(L"导出配置失败："+wide(e.what()));}
}
void applyProfile(const Json& wrapper,const std::wstring& label){
    const Json& p=wrapper.has("settings")?wrapper["settings"]:wrapper;
    if(!p.object())throw std::runtime_error("配置文件内容不是对象");
    for(auto&kv:std::get<Json::Object>(p.v)){
        if(kv.first=="lastOpened"||kv.first=="appLaunchCounts"||kv.first=="updatedAt"||kv.first=="hotkey")continue;
        settings[kv.first]=kv.second;
    }
    save();loadPins();loadWorldClocks();syncClipboardListener();registerHotkey();syncSystem();refreshTasks();scan();filterApps();
    if(panel.h&&IsWindowVisible(panel.h))filter();paintShells();paint(options);
    message(L"已应用配置："+label);log("profile applied "+utf8(label));
}
void importProfileDialog(){
    std::wstring file=profileFileDialog(false);if(file.empty())return;
    try{
        Json j=Json::parse(readFile(fs::path(file)));std::wstring name=j.has("name")?wide(j["name"].str()):fs::path(file).filename().wstring();
        if(MessageBoxW(options.h,(std::wstring(L"导入并应用此 Profile / 主题包？\n\n")+name).c_str(),L"导入配置",MB_OKCANCEL|MB_ICONQUESTION)!=IDOK)return;
        applyProfile(j,name);
    }catch(const std::exception&e){messageBox(L"导入配置失败："+wide(e.what()),L"配置错误");}
}
void profilesMenu(){
    std::vector<std::pair<std::wstring,fs::path>> items;
    std::error_code ec;for(auto&it:fs::directory_iterator(profileDirectory(),ec)){
        if(!it.is_regular_file(ec)||it.path().extension()!=L".json")continue;
        try{Json j=Json::parse(readFile(it.path()));items.emplace_back(j.has("name")?wide(j["name"].str()):it.path().stem().wstring(),it.path());}catch(...){}
    }
    std::sort(items.begin(),items.end(),[](auto&a,auto&b){return a.first<b.first;});
    std::vector<std::pair<std::wstring,int>> rows={
        {L"保存当前为 Profile / 主题包…",1},{L"导入 Profile / 主题包文件…",2},{L"导出当前配置到文件…",3},{L"打开配置目录",4},{L"",0}
    };
    if(items.empty())rows.emplace_back(L"（还没有保存的 Profile）",0);
    for(size_t i=0;i<std::min<size_t>(15,items.size());++i){
        rows.emplace_back(L"应用 · "+items[i].first,100+(int)i);
        rows.emplace_back(L"    删除 · "+items[i].first,200+(int)i);
    }
    int id=popup(options,rows);if(!id)return;
    if(id==1)saveProfileDialog();
    else if(id==2)importProfileDialog();
    else if(id==3)exportProfileDialog();
    else if(id==4){fs::create_directories(profileDirectory());launch(profileDirectory().wstring());}
    else if(id>=100&&id<200&&id-100<(int)items.size()){
        try{Json j=Json::parse(readFile(items[id-100].second));if(MessageBoxW(options.h,(std::wstring(L"应用配置「")+items[id-100].first+L"」？\n会替换当前外观、Dock 布局、启动台布局等设置（保留统计与热键）。").c_str(),L"应用 Profile",MB_OKCANCEL|MB_ICONQUESTION)==IDOK)applyProfile(j,items[id-100].first);}catch(const std::exception&e){messageBox(L"应用配置失败："+wide(e.what()),L"配置错误");}
    }else if(id>=200&&id<300&&id-200<(int)items.size()){
        if(MessageBoxW(options.h,(std::wstring(L"删除 Profile「")+items[id-200].first+L"」？").c_str(),L"删除 Profile",MB_OKCANCEL|MB_ICONQUESTION)==IDOK){std::error_code de;fs::remove(items[id-200].second,de);message(L"已删除 Profile");paint(options);}
    }
}
void showDiagnostics(){
    try{
        SYSTEMTIME st={};GetLocalTime(&st);MEMORYSTATUSEX mem={sizeof(mem)};mem.dwLength=sizeof(mem);GlobalMemoryStatusEx(&mem);
        std::wostringstream out;out<<L"桌面仓库 DesktopVault 诊断报告\r\n";out<<L"生成时间: "<<st.wYear<<L"-"<<st.wMonth<<L"-"<<st.wDay<<L" "<<st.wHour<<L":"<<st.wMinute<<L":"<<st.wSecond<<L"\r\n";
        out<<L"版本: "<<DESKTOP_VAULT_VERSION<<L"  PID: "<<GetCurrentProcessId()<<L"  Worker PID: "<<bridge.pid<<L"\r\n";
        out<<L"Windows: ";
        DWORD ver=GetVersion();out<<(ver&0xFF)<<L"."<<((ver>>8)&0xFF)<<L"."<<(ver>>16)<<L"\r\n";
        out<<L"分辨率: "<<GetSystemMetrics(SM_CXSCREEN)<<L"x"<<GetSystemMetrics(SM_CYSCREEN)<<L"  远程会话: "<<(GetSystemMetrics(SM_REMOTESESSION)?L"是":L"否")<<L"\r\n";
        out<<L"内存: 已用 "<<(mem.ullTotalPhys-mem.ullAvailPhys)/1048576<<L" MB / 总计 "<<mem.ullTotalPhys/1048576<<L" MB\r\n";
        out<<L"状态: initialized="<<(initialized?1:0)<<L" fastPacing="<<(fastPacing?1:0)<<L" displaySuspended="<<(systemSuspended?1:0)<<L" displayRecovery="<<(recoveryInProgress?1:0)<<L" taskbarOnscreen="<<(taskbarPresenceVisible?1:0)<<L" taskbarRepairs="<<taskbarRepairFailures<<L"\r\n";
        out<<L"配置: Dock固定 "<<settings["dockPins"].items().size()<<L" 项, 启动台扫描 "<<applications.size()<<L" 项, 书签 "<<bookmarks->size()<<L" 条, 文件索引 "<<indexFiles->size()<<L" 条, 通知 "<<notices.size()<<L" 条, 剪贴板 "<<clipItems.size()<<L" 条\r\n";
        out<<L"游戏模式: "<<(flag("gameMode")?L"开启":L"关闭")<<L"  主热键: "<<wide(settings["hotkey"].str("Control+Alt+Space"))<<L"\r\n";
        out<<L"通知访问: "<<toastAccess<<L" 读错误="<<toastReadErrors<<L"  Task枚举="<<g_taskEnumCalls.load()<<L" PID检查="<<g_taskEnumPidChecks.load()<<L" 缓存命中="<<g_taskEnumPidCacheHits.load()<<L"\r\n\r\n";
        std::wstring report=out.str();
        std::wstring logTail=L"--- logs/native.log 尾部 ---\r\n";
        try{std::ifstream f(root/L"logs"/L"native.log",std::ios::binary|std::ios::ate);if(f){auto size=f.tellg();size_t take=(size_t)std::min<std::streamoff>(size,12000);f.seekg(-(std::streamoff)take,std::ios::end);std::string tail((size_t)take,'\0');f.read(&tail[0],take);try{logTail+=wide(tail);}catch(...){logTail+=L"(日志尾部不是有效 UTF-8)";}}}catch(...){}
        report+=logTail;
        fs::create_directories(data);atomicWrite(data/L"diagnostics-report.txt",utf8(report));
        bool copied=inlinecmd::copyText(report);
        std::wstring msg=std::wstring(L"诊断报告已写入 data\\diagnostics-report.txt")+(copied?L"\n已同时复制到剪贴板。":L"。")+L"\n\n提交 GitHub Issue 时请附上该报告（可先检查并移除不希望公开的信息）。";
        MessageBoxW(options.h?options.h:primary.dock.h,msg.c_str(),L"桌面仓库 · 诊断",MB_OK|MB_ICONINFORMATION);
    }catch(const std::exception&e){messageBox(L"生成诊断报告失败："+wide(e.what()),L"诊断错误");}
}
