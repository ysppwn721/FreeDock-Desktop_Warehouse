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
    themeSyncFromSettings();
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

// ---------------------------------------------------------------------------
// Theme Engine 2.0: local data-only themes, live gallery, import/export and
// wallpaper palette extraction. Theme files live in data/themes/*.theme.json.
// ---------------------------------------------------------------------------
const dvtheme::Theme* themeFind(const std::string&id)const{
    for(auto&t:themeCatalog)if(t.id==id)return &t;
    return nullptr;
}
void themesReload(){
    themeCatalog.clear();themeLoadErrors.clear();
    try{
        fs::path dir=data/L"themes";
        dvtheme::ensureBuiltinThemeFiles(dir);
        auto loaded=dvtheme::loadThemes(dir);
        themeCatalog=std::move(loaded.themes);
        for(auto&e:loaded.errors){log("theme load: "+e);if(!themeLoadErrors.empty())themeLoadErrors+="; ";themeLoadErrors+=e;}
        log("themes loaded count="+std::to_string(themeCatalog.size())+" errors="+std::to_string(loaded.errors.size()));
    }catch(const std::exception&e){log(std::string("theme reload: ")+e.what());themeLoadErrors=e.what();}
    if(themeCatalog.empty())themeCatalog=dvtheme::builtinThemes();
}
void themeInit(){
    std::string legacy=settings["dockAccent"].str("#4aa3ff");
    std::transform(legacy.begin(),legacy.end(),legacy.begin(),[](unsigned char c){return (char)std::tolower(c);});
    if(!settings.has("activeTheme")){
        dvtheme::Rgba oldColor;bool migrated=false;
        if(dvtheme::parseColorHex(legacy,oldColor)&&dvtheme::hex(oldColor)!="#4aa3ff"){
            dvtheme::Theme t=dvtheme::makeAqua();t.id="personal";t.name="我的浅水蓝";t.description="沿用旧版自定义强调色的浅水蓝主题";t.builtin=false;t.accent=oldColor;
            try{
                fs::path dir=data/L"themes";fs::create_directories(dir);fs::path file=dir/L"personal.theme.json";
                if(!fs::exists(file))atomicWrite(file,dvtheme::themeToJson(t).dump()+"\n");
                migrated=true;
            }catch(const std::exception&e){log(std::string("theme migration: ")+e.what());}
        }
        settings["activeTheme"]=migrated?"personal":"aqua";
        save(); // remember the migration once; safe mode is a no-op
    }
    themesReload();
    std::string wanted=settings["activeTheme"].str("aqua");
    const dvtheme::Theme*found=themeFind(wanted);
    if(!found){
        log("theme missing or invalid, falling back to aqua: "+wanted);
        settings["activeTheme"]="aqua";found=themeFind("aqua");save();
    }
    if(found){
        dvtheme::setActive(*found);settings["dockAccent"]=dvtheme::hex(found->accent);
    }else{
        dvtheme::setActive(dvtheme::makeAqua());settings["dockAccent"]="#4aa3ff";
    }
    log("theme initialized id="+dvtheme::active().id+" dark="+(dvtheme::active().dark?"1":"0"));
}
void themeRepaintAll(){
    paint(overview);paint(preview);
    for(Window*w:graphicsWindows())paint(*w);
}
void themeSyncFromSettings(){
    std::string wanted=settings["activeTheme"].str("aqua");
    const dvtheme::Theme*found=themeFind(wanted);
    if(!found){found=themeFind("aqua");settings["activeTheme"]="aqua";}
    if(found){dvtheme::setActive(*found);settings["dockAccent"]=dvtheme::hex(found->accent);}
    else{dvtheme::setActive(dvtheme::makeAqua());settings["activeTheme"]="aqua";settings["dockAccent"]="#4aa3ff";}
}
bool themeApply(const std::string&id,bool persist=true){
    const dvtheme::Theme*found=themeFind(id);
    if(!found){messageBox(L"未找到主题："+wide(id),L"主题");return false;}
    dvtheme::setActive(*found);
    settings["activeTheme"]=found->id;
    settings["dockAccent"]=dvtheme::hex(found->accent);
    if(persist&&!safe)save();
    themeRepaintAll();
    log("theme applied id="+found->id+" dark="+(found->dark?"1":"0"));
    dump();
    return true;
}
void themeReloadAction(){
    themesReload();
    std::string current=settings["activeTheme"].str("aqua");
    if(!themeFind(current))current="aqua";
    themeApply(current,true);
    if(!themeLoadErrors.empty())messageBox(L"部分主题未能加载：\n"+wide(themeLoadErrors),L"主题");
}
void themeImportDialog(){
    wchar_t file[MAX_PATH]={};
    OPENFILENAMEW ofn={sizeof(ofn)};ofn.hwndOwner=options.h?options.h:primary.dock.h;
    ofn.lpstrFilter=L"DesktopVault Theme (*.theme.json)\0*.theme.json\0JSON (*.json)\0*.json\0All files\0*.*\0";ofn.lpstrFile=file;ofn.nMaxFile=MAX_PATH;
    ofn.lpstrTitle=L"导入主题";ofn.Flags=OFN_EXPLORER|OFN_FILEMUSTEXIST|OFN_PATHMUSTEXIST|OFN_NOCHANGEDIR;
    std::wstring documents=known(FOLDERID_Documents);if(!documents.empty())ofn.lpstrInitialDir=documents.c_str();
    if(!GetOpenFileNameW(&ofn))return;
    try{
        Json j=Json::parse(readFile(fs::path(file)));dvtheme::Theme t;std::string err;
        if(!dvtheme::parseThemeJson(j,t,err))throw std::runtime_error(err);
        if(themeFind(t.id)||dvtheme::isBuiltinId(t.id)){
            std::string stem=t.id.substr(0,40);int n=2;
            do{t.id=stem+"-"+std::to_string(n++);}while(themeFind(t.id)||dvtheme::isBuiltinId(t.id));
        }
        t.builtin=false;t.source.clear();
        fs::create_directories(data/L"themes");
        atomicWrite(data/L"themes"/(wide(t.id)+L".theme.json"),dvtheme::themeToJson(t).dump()+"\n");
        themesReload();themeApply(t.id,true);
        message(L"已导入并应用主题："+wide(t.name));
        if(options.h)paint(options);
    }catch(const std::exception&e){messageBox(L"导入主题失败："+wide(e.what()),L"主题导入");}
}
void themeExportDialog(){
    std::wstring suggested=wide(dvtheme::active().id)+L".theme.json";if(suggested.size()>=MAX_PATH)suggested=L"theme.theme.json";
    wchar_t file[MAX_PATH]={};wcsncpy_s(file,_countof(file),suggested.c_str(),_TRUNCATE);
    OPENFILENAMEW ofn={sizeof(ofn)};ofn.hwndOwner=options.h?options.h:primary.dock.h;
    ofn.lpstrFilter=L"DesktopVault Theme (*.theme.json)\0*.theme.json\0All files\0*.*\0";ofn.lpstrFile=file;ofn.nMaxFile=MAX_PATH;
    ofn.lpstrTitle=L"导出当前主题";ofn.Flags=OFN_EXPLORER|OFN_OVERWRITEPROMPT|OFN_PATHMUSTEXIST|OFN_NOCHANGEDIR;
    std::wstring documents=known(FOLDERID_Documents);if(!documents.empty())ofn.lpstrInitialDir=documents.c_str();
    if(!GetSaveFileNameW(&ofn))return;
    try{
        atomicWrite(fs::path(file),dvtheme::themeToJson(dvtheme::active()).dump()+"\n");
        message(L"主题已导出："+fs::path(file).filename().wstring());
    }catch(const std::exception&e){messageBox(L"导出主题失败："+wide(e.what()),L"主题导出");}
}
bool themeWallpaperPixels(std::vector<unsigned char>&pixels,int&pw,int&ph,std::wstring&err){
    wchar_t wall[32768]={};
    SystemParametersInfoW(SPI_GETDESKWALLPAPER,(UINT)(sizeof(wall)/sizeof(wall[0])-1),wall,0);
    std::vector<fs::path> candidates;
    if(wall[0])candidates.emplace_back(wall);
    std::wstring roaming=known(FOLDERID_RoamingAppData);
    if(!roaming.empty()){
        fs::path themes=fs::path(roaming)/L"Microsoft"/L"Windows"/L"Themes";
        candidates.push_back(themes/L"TranscodedWallpaper");
        candidates.push_back(themes/L"TranscodedWallpaper.jpg");
        std::error_code ec;
        for(fs::directory_iterator it(themes/L"CachedFiles",ec),end;it!=end;it.increment(ec)){
            std::error_code fe;if(!it->is_regular_file(fe))continue;
            auto ext=lower(it->path().extension().wstring());
            if(ext==L".jpg"||ext==L".jpeg"||ext==L".png"||ext==L".bmp")candidates.push_back(it->path());
        }
    }
    for(auto&path:candidates){
        std::error_code fe;if(!fs::exists(path,fe)||fs::is_directory(path,fe))continue;
        ComPtr<IWICBitmapDecoder> decoder;
        if(FAILED(graphics.wic->CreateDecoderFromFilename(path.c_str(),nullptr,GENERIC_READ,WICDecodeMetadataCacheOnLoad,&decoder)))continue;
        ComPtr<IWICBitmapFrameDecode> frame;if(FAILED(decoder->GetFrame(0,&frame)))continue;
        UINT fw=0,fh=0;if(FAILED(frame->GetSize(&fw,&fh))||!fw||!fh)continue;
        UINT outW=0,outH=0;
        if(fw>=fh){outW=64;outH=(UINT)std::max(1L,std::lround(64.0*(double)fh/(double)fw));}
        else{outH=64;outW=(UINT)std::max(1L,std::lround(64.0*(double)fw/(double)fh));}
        ComPtr<IWICBitmapScaler> scaler;
        if(FAILED(graphics.wic->CreateBitmapScaler(&scaler))||FAILED(scaler->Initialize(frame.Get(),outW,outH,WICBitmapInterpolationModeFant)))continue;
        ComPtr<IWICFormatConverter> converter;
        if(FAILED(graphics.wic->CreateFormatConverter(&converter))||FAILED(converter->Initialize(scaler.Get(),GUID_WICPixelFormat32bppBGRA,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom)))continue;
        std::vector<unsigned char> sample((size_t)outW*outH*4);
        if(FAILED(converter->CopyPixels(nullptr,outW*4,(UINT)sample.size(),sample.data())))continue;
        pixels.swap(sample);pw=(int)outW;ph=(int)outH;return true;
    }
    err=L"未找到可读取的桌面壁纸（纯色背景或幻灯片模式下可能没有壁纸文件）。可先设置一张图片壁纸，或通过「导入主题…」载入主题文件。";
    return false;
}
void themeFromWallpaper(){
    if(themeBusy)return;themeBusy=true;
    std::vector<unsigned char> pixels;int pw=0,ph=0;std::wstring err;
    try{
        if(!themeWallpaperPixels(pixels,pw,ph,err)){themeBusy=false;messageBox(err,L"壁纸取色");return;}
        bool ok=false;dvtheme::Theme t=dvtheme::makeWallpaperTheme(pixels,pw,ph,&ok);
        if(!ok){themeBusy=false;messageBox(L"这张壁纸的像素信息不足，未能生成主题。",L"壁纸取色");return;}
        fs::create_directories(data/L"themes");
        atomicWrite(data/L"themes"/L"wallpaper.theme.json",dvtheme::themeToJson(t).dump()+"\n");
    }catch(const std::exception&e){themeBusy=false;messageBox(L"壁纸取色失败："+wide(e.what()),L"壁纸取色");return;}
    themeBusy=false;
    themesReload();themeApply("wallpaper",true);
    message(L"已从壁纸生成并应用主题：壁纸取色");
    if(options.h)paint(options);
}
void themeDrawPreview(Surface&s,const dvtheme::Theme&t,D2D1_RECT_F r){
    auto c=[](const dvtheme::Rgba&v,float a=1.f){return color(v.r,v.g,v.b,a);};
    dvtheme::Rgba white{1.f,1.f,1.f,1.f};dvtheme::Rgba bg=dvtheme::opaque(t.surface);
    if(!t.dark)bg=dvtheme::mix(bg,white,0.55f);
    dvtheme::Rgba bar=dvtheme::mix(bg,dvtheme::opaque(t.accent),t.dark?0.20f:0.14f);
    dvtheme::Rgba edge=dvtheme::mix(bg,dvtheme::opaque(t.text),0.28f);
    float w=r.right-r.left,h=r.bottom-r.top;
    s.fillRaw(r,c(bg),9.f);s.strokeRaw(r,c(edge,.55f),9.f,1.f);
    s.fillRaw(box(r.left+10,r.top+10,std::max(18.f,w*0.36f),5),c(t.text),2.5f);
    s.fillRaw(box(r.left+10,r.top+19,std::max(12.f,w*0.24f),3.5f),c(t.textMuted),1.75f);
    s.fillRaw(box(r.right-34,r.top+10,24,8),c(t.accent),4.f);
    auto dock=box(r.left+7,r.top+h-35,w-14,27);
    s.fillRaw(dock,c(bar,.92f),7.f);s.strokeRaw(dock,c(t.text,.13f),7.f,.8f);
    dvtheme::Rgba tile=dvtheme::mix(bg,dvtheme::opaque(t.accent),t.dark?0.55f:0.40f);
    for(int i=0;i<4;++i){
        auto q=box(r.left+15+i*16,r.top+h-29,10,10);
        dvtheme::Rgba tc=i==0?dvtheme::opaque(t.accent):i==1?tile:dvtheme::mix(bar,dvtheme::opaque(t.textMuted),.45f);
        s.fillRaw(q,c(tc),3.f);
    }
    s.fillRaw(box(r.left+76,r.top+h-8,10,2.5f),c(t.accent,.9f),1.25f);
}
void drawThemeGallery(Surface&s){
    float w=s.width(),h=s.height();
    s.glass(box(1,1,w-2,h-2),17,.99f);optionHits.clear();
    const auto&current=dvtheme::active();
    s.text(L"主题与外观",box(26,14,w-260,38),20,color(.14f,.28f,.41f),true);
    s.text(L"当前主题："+wide(current.name)+L"  ·  点击任意主题立即应用并保存",box(26,50,w-260,24),11,color(.42f,.55f,.66f));
    auto back=box(w-148,18,112,30);s.fill(back,color(.85f,.94f,1,.70f),7);
    s.text(L"‹ 返回设置",back,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    optionHits.emplace_back(back,[this]{optionsThemePage=false;optionsScroll=0;paint(options);});
    auto closeBtn=box(w-42,12,34,36);s.text(L"×",closeBtn,20,color(.14f,.28f,.41f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    optionHits.emplace_back(closeBtn,[this]{ShowWindow(options.h,SW_HIDE);});

    const float contentTop=80.f,contentBottom=h-178.f;
    s.dc->PushAxisAlignedClip(box(12,74,w-24,contentBottom-74),D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
    s.dc->SetTransform(D2D1::Matrix3x2F::Translation(0,(float)-optionsScroll));
    size_t contentStart=optionHits.size();
    float y=contentTop;
    s.text(L"选择主题（点击立即应用并保存）",box(28,y,w-56,20),11,color(.42f,.55f,.66f));y+=24;
    const float left=22.f,gap=10.f;float cw=(w-left*2-gap)/2.f,ch=122.f;
    for(size_t i=0;i<themeCatalog.size();++i){
        const auto&t=themeCatalog[i];bool active=t.id==current.id;
        float x=left+(float)(i%2)*(cw+gap),yy=y+(float)(i/2)*(ch+gap);
        auto card=box(x,yy,cw,ch);
        s.fill(card,active?accent(.16f):color(.88f,.96f,1,.62f),11);
        s.stroke(card,active?accent(.70f):color(.6f,.76f,.87f,.35f),11,active?1.6f:1.0f);
        themeDrawPreview(s,t,box(x+10,yy+10,116,76));
        s.text(wide(t.name),box(x+134,yy+11,cw-144,24),13,color(.14f,.28f,.41f),true);
        std::wstring meta=(t.dark?L"深色":L"浅色");meta+=(t.builtin?L" · 内置":L" · 自定义");
        if(active)meta+=L" · 使用中";
        s.text(meta,box(x+134,yy+36,cw-144,20),10,active?accent():color(.42f,.55f,.66f),active);
        s.text(wide(t.description),box(x+12,yy+92,cw-24,24),10,color(.42f,.55f,.66f));
        std::string id=t.id;
        optionHits.emplace_back(card,[this,id]{themeApply(id,true);});
    }
    int rows=((int)themeCatalog.size()+1)/2;
    float contentEnd=y+(float)rows*(ch+gap)+4.f;
    optionsMaxScroll=std::max(0,(int)std::ceil(contentEnd-contentBottom));
    for(size_t i=contentStart;i<optionHits.size();++i){
        auto&hit=optionHits[i].first;hit.top-=optionsScroll;hit.bottom-=optionsScroll;
        if(hit.bottom<=78.f||hit.top>=contentBottom)hit={};
    }
    s.dc->SetTransform(D2D1::Matrix3x2F::Identity());s.dc->PopAxisAlignedClip();

    float fy=h-172.f;
    s.line(22,fy,w-22,fy,color(.6f,.76f,.87f,.3f));
    float bw=(w-44-16)/3.f;
    auto footerButton=[&](int index,const std::wstring&label,std::function<void()>fn){
        auto r=box(22+index*(bw+8),fy+12,bw,31);
        s.fill(r,color(.88f,.96f,1,.74f),7);s.stroke(r,color(.6f,.76f,.87f,.32f),7);
        s.text(label,r,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        optionHits.emplace_back(r,std::move(fn));
    };
    footerButton(0,L"从壁纸取色生成",[this]{themeFromWallpaper();});
    footerButton(1,L"导入主题…",[this]{themeImportDialog();});
    footerButton(2,L"导出当前主题…",[this]{themeExportDialog();});
    float half=(w-44-8)/2.f;
    auto openDir=box(22,fy+52,half,29);s.fill(openDir,color(.88f,.96f,1,.74f),7);s.stroke(openDir,color(.6f,.76f,.87f,.32f),7);
    s.text(L"打开主题目录",openDir,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    optionHits.emplace_back(openDir,[this]{fs::create_directories(data/L"themes");launch((data/L"themes").wstring());});
    auto reloadBtn=box(22+half+8,fy+52,half,29);s.fill(reloadBtn,color(.88f,.96f,1,.74f),7);s.stroke(reloadBtn,color(.6f,.76f,.87f,.32f),7);
    s.text(L"重新加载主题",reloadBtn,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    optionHits.emplace_back(reloadBtn,[this]{themeReloadAction();});
    s.text(L"主题文件位于 data/themes/*.theme.json；复制内置主题即可改色、圆角与玻璃浓度。",box(24,fy+93,w-48,18),9,color(.42f,.56f,.66f));
    if(!themeLoadErrors.empty())s.text(L"未加载："+wide(themeLoadErrors),box(24,fy+115,w-48,18),9,color(.88f,.42f,.38f));
    else s.text(L"导入与导出只包含外观 token，不改动 Dock 布局、固定项、剪贴板与使用统计。",box(24,fy+115,w-48,18),9,color(.42f,.56f,.66f));
}
