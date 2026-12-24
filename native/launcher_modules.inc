// Flow-Launcher-style smart search for the warehouse search box:
// inline calculator, system commands, browser bookmarks, file index
// (Everything CLI when present, built-in filename index otherwise), preview
// details, game mode, plugin store, dialog jump helpers and unified ranking.
// All heavy I/O runs on the existing worker; results live in bounded caches.

static const std::vector<SmartCommand>& smartCommandTable(){
    static const std::vector<SmartCommand> v={
        {L"lock",L"锁屏",L"lock 锁屏 锁定 离开 suoping",L"锁定当前 Windows 会话"},
        {L"sleep",L"睡眠",L"sleep 睡眠 休眠 待机 shuimian",L"让电脑进入睡眠状态"},
        {L"shutdown",L"关机",L"shutdown 关机 guanji",L"关闭电脑（会先二次确认）"},
        {L"restart",L"重启",L"restart reboot 重启 chongqi",L"重新启动电脑（会先二次确认）"},
        {L"logout",L"注销",L"logout signout 注销 zhuxiao",L"注销当前用户（会先二次确认）"},
        {L"recycle",L"清空回收站",L"recycle empty 回收站 清空 huishouzhan",L"永久清空回收站内容"},
        {L"settings",L"Windows 设置",L"settings 设置 shezhi",L"打开 Windows 设置"},
        {L"taskmgr",L"任务管理器",L"taskmgr task manager 任务管理器 renwu",L"打开任务管理器"},
        {L"control",L"控制面板",L"control panel 控制面板 kongzhi",L"打开控制面板"},
        {L"cmd",L"命令提示符",L"cmd command 命令提示符 terminal 终端",L"打开命令提示符"},
        {L"powershell",L"PowerShell",L"powershell pwsh 终端 terminal",L"打开 Windows PowerShell"},
        {L"game",L"游戏模式",L"game mode 游戏模式 youxi 游戏",L"开启后暂停全局搜索热键，Ctrl+F12 可切换"},
        {L"plugins",L"插件商店",L"plugin store 插件商店 插件 chajian",L"查看并启用或停用内置扩展插件"},
        {L"exit",L"退出桌面整理大师",L"exit quit 退出 tuichu",L"退出桌面整理大师并恢复系统任务栏"}
    };
    return v;
}
static const std::vector<SmartPlugin>& smartPluginTable(){
    static const std::vector<SmartPlugin> v={
        {L"web-search",L"网页搜索",L"输入 g / bing / bd / gh 加关键词快速搜索",L"1.0.0"},
        {L"unit-convert",L"单位换算",L"convert 10 km to mi、换算 100 c to f",L"1.0.0"},
        {L"dev-tools",L"开发小工具",L"base64 / b64d / urlenc / urldec 文本",L"1.0.0"}
    };
    return v;
}
bool pluginEnabled(const std::wstring& id)const{
    auto key=utf8(id);
    if(!settings.has("plugins"))return true;
    return settings["plugins"][key].boolean(true);
}
void togglePlugin(const std::wstring& id){
    bool now=!pluginEnabled(id);
    settings["plugins"][utf8(id)]=now;
    save();
    for(auto& p:smartPluginTable())if(id==p.id){message((now?L"已安装并启用插件：" : L"已停用插件：")+std::wstring(p.name));break;}
    log(std::string("plugin ")+(now?"enabled ":"disabled ")+utf8(id));
    if(panel.h&&IsWindowVisible(panel.h)&&!launchpad)filter();
}

// ------------------------------------------------------------------ bookmarks
static std::vector<fs::path> smartBookmarkFiles(){
    std::vector<fs::path> out;
    wchar_t local[MAX_PATH]={};DWORD n=GetEnvironmentVariableW(L"LOCALAPPDATA",local,MAX_PATH);
    if(!n)return out;
    fs::path base(local);
    const wchar_t* rels[]={
        L"Google\\Chrome\\User Data\\Default\\Bookmarks",L"Microsoft\\Edge\\User Data\\Default\\Bookmarks",
        L"BraveSoftware\\Brave-Browser\\User Data\\Default\\Bookmarks",L"Chromium\\User Data\\Default\\Bookmarks",
        L"Vivaldi\\User Data\\Default\\Bookmarks",L"Yandex\\YandexBrowser\\User Data\\Default\\Bookmarks"
    };
    for(auto rel:rels){std::error_code ec;if(fs::exists(base/rel,ec))out.push_back(base/rel);}
    return out;
}
void ensureBookmarks(bool force=false){
    if(safe||bookmarksBusy||quitting)return;
    if(!force&&bookmarksLoadedAt&&now()-bookmarksLoadedAt<15000)return;
    bookmarksBusy=true;
    worker.add([this]{
        std::vector<SmartBookmark> out;std::wstring error;int files=0;
        try{
            for(auto&p:smartBookmarkFiles()){
                ++files;
                try{
                    auto j=Json::parse(readFile(p));
                    std::wstring browser=p.parent_path().parent_path().parent_path().filename().wstring();
                    if(browser.empty())browser=p.parent_path().filename().wstring();
                    std::function<void(const Json&)> walk=[&](const Json& node){
                        if(out.size()>=4000)return;
                        if(!node.object()&&!node.array())return;
                        if(node.object()&&node["type"].str()=="url"){
                            std::wstring title=wide(node["name"].str()),url=wide(node["url"].str());
                            if(!url.empty()){if(title.empty())title=url;SmartBookmark item;item.title=title;item.url=url;item.browser=browser;item.lowTitle=smartlauncher::lowerCopy(title);item.lowUrl=smartlauncher::lowerCopy(url);out.push_back(std::move(item));}
                            return;
                        }
                        if(node.object()&&node.has("children"))for(auto&c:node["children"].items())walk(c);
                    };
                    const Json& roots=j["roots"];
                    if(roots.object())for(auto&kv:std::get<Json::Object>(roots.v))walk(kv.second);
                }catch(const std::exception&e){error=wide(e.what());}
            }
        }catch(const std::exception&e){error=wide(e.what());}
        std::set<std::pair<std::wstring,std::wstring>> seen;std::vector<SmartBookmark> unique;
        for(auto&b:out){if(seen.emplace(b.url,b.title).second){b.lowTitle=smartlauncher::lowerCopy(b.title);b.lowUrl=smartlauncher::lowerCopy(b.url);unique.push_back(std::move(b));}}
        out=std::move(unique);
        auto snapshot=std::make_shared<std::vector<SmartBookmark>>(std::move(out));
        post([this,snapshot,error,files]()mutable{
            bookmarks=snapshot;++bookmarkVersion;bookmarksLoadedAt=now();bookmarksBusy=false;bookmarkError=error;
            log("bookmarks loaded files="+std::to_string(files)+" items="+std::to_string(bookmarks->size())+(error.empty()?"":" error="+utf8(error)));
            if(panel.h&&IsWindowVisible(panel.h)&&!launchpad)filter();
            dump();
        });
    });
}

// ------------------------------------------------------------------ Everything CLI / built-in file index
bool captureProcess(const std::wstring& commandLine,std::wstring& out,int timeoutMs=3500){
    SECURITY_ATTRIBUTES sa={sizeof(sa),nullptr,TRUE};
    HANDLE readPipe=nullptr,writePipe=nullptr;
    if(!CreatePipe(&readPipe,&writePipe,&sa,0))return false;
    SetHandleInformation(readPipe,HANDLE_FLAG_INHERIT,0);
    STARTUPINFOW si={sizeof(si)};si.dwFlags=STARTF_USESTDHANDLES|STARTF_USESHOWWINDOW;si.wShowWindow=SW_HIDE;
    si.hStdOutput=writePipe;si.hStdError=writePipe;si.hStdInput=GetStdHandle(STD_INPUT_HANDLE);
    PROCESS_INFORMATION pi={};std::wstring cmd=commandLine;
    BOOL ok=CreateProcessW(nullptr,&cmd[0],nullptr,nullptr,TRUE,CREATE_NO_WINDOW,nullptr,nullptr,&si,&pi);
    CloseHandle(writePipe);
    if(!ok){CloseHandle(readPipe);return false;}
    std::string bytes;char buf[4096];uint64_t end=now()+(uint64_t)timeoutMs;bool exited=false;
    while(now()<end){
        DWORD avail=0;
        if(PeekNamedPipe(readPipe,nullptr,0,nullptr,&avail,nullptr)&&avail){
            DWORD n=0;DWORD want=std::min((DWORD)sizeof(buf),avail);
            if(ReadFile(readPipe,buf,want,&n,nullptr)&&n)bytes.append(buf,n);
            continue;
        }
        if(WaitForSingleObject(pi.hProcess,10)==WAIT_OBJECT_0){exited=true;break;}
    }
    if(!exited){TerminateProcess(pi.hProcess,1);WaitForSingleObject(pi.hProcess,500);}
    for(;;){DWORD avail=0;if(!PeekNamedPipe(readPipe,nullptr,0,nullptr,&avail,nullptr)||!avail)break;DWORD n=0;DWORD want=std::min((DWORD)sizeof(buf),avail);if(!ReadFile(readPipe,buf,want,&n,nullptr)||!n)break;bytes.append(buf,n);}
    CloseHandle(readPipe);CloseHandle(pi.hThread);CloseHandle(pi.hProcess);
    try{out=wide(bytes);}catch(...){return false;}
    return true;
}
const std::wstring& findEverythingCli(){
    if(esChecked)return esCli;esChecked=true;esCli.clear();
    std::vector<fs::path> cand;
    wchar_t buf[MAX_PATH]={};
    if(GetEnvironmentVariableW(L"ProgramFiles",buf,MAX_PATH))cand.emplace_back(fs::path(buf)/L"Everything"/L"es.exe");
    if(GetEnvironmentVariableW(L"ProgramFiles(x86)",buf,MAX_PATH))cand.emplace_back(fs::path(buf)/L"Everything"/L"es.exe");
    if(GetEnvironmentVariableW(L"LOCALAPPDATA",buf,MAX_PATH))cand.emplace_back(fs::path(buf)/L"Programs"/L"Everything"/L"es.exe");
    cand.push_back(root/L"tools"/L"es.exe");cand.push_back(root/L"app"/L"bin"/L"es.exe");
    wchar_t found[MAX_PATH]={};if(SearchPathW(nullptr,L"es.exe",nullptr,MAX_PATH,found,nullptr))cand.emplace_back(found);
    for(auto&p:cand){std::error_code ec;if(fs::exists(p,ec)){esCli=p.wstring();break;}}
    if(!esCli.empty())log("Everything CLI detected: "+utf8(esCli));
    return esCli;
}
void ensureFileIndex(bool force=false){
    if(safe||indexBusy||quitting)return;
    if(!force&&indexLoadedAt&&now()-indexLoadedAt<180000)return;
    indexBusy=true;
    worker.add([this]{
        std::vector<SmartIndexEntry> out;const size_t cap=15000,perRootCap=2600;
        try{
            std::vector<fs::path> roots={fs::path(known(FOLDERID_Desktop)),fs::path(known(FOLDERID_Documents)),fs::path(known(FOLDERID_Downloads)),fs::path(known(FOLDERID_Pictures)),fs::path(known(FOLDERID_Music)),fs::path(known(FOLDERID_Videos))};
            for(auto&rootDir:roots){
                if(out.size()>=cap||quitting)break;
                std::error_code ec;if(rootDir.empty()||!fs::exists(rootDir,ec))continue;
                // Breadth-first per root with a fair quota so a huge Desktop repo
                // cannot starve Documents/Downloads out of the cached index.
                std::deque<std::pair<fs::path,int>> queue;queue.emplace_back(rootDir,0);
                size_t added=0;
                while(!queue.empty()&&added<perRootCap&&out.size()<cap&&!quitting){
                    auto current=std::move(queue.front());queue.pop_front();
                    std::error_code de;fs::directory_iterator it(current.first,fs::directory_options::skip_permission_denied,de),end;
                    while(it!=end&&added<perRootCap&&out.size()<cap&&!quitting){
                        auto p=it->path();auto name=p.filename().wstring();bool dir=false;std::error_code ie;dir=it->is_directory(ie);
                        if(name.empty()){it.increment(de);if(de)de.clear();continue;}
                        bool skip=name==L".git"||name==L"node_modules"||name==L"AppData"||name==L"$RECYCLE.BIN"||name==L"System Volume Information"||name==L".cache"||name==L"target"||name==L"site-packages"||name==L".venv"||name==L"venv";
                        if(skip||name[0]==L'.'){it.increment(de);if(de)de.clear();continue;}
                        DWORD attr=GetFileAttributesW(p.c_str());
                        if(attr==INVALID_FILE_ATTRIBUTES||(attr&(FILE_ATTRIBUTE_HIDDEN|FILE_ATTRIBUTE_SYSTEM|FILE_ATTRIBUTE_REPARSE_POINT))){it.increment(de);if(de)de.clear();continue;}
                        Entry e;e.path=p.wstring();e.name=name;e.folder=dir;e.category=L"文件索引";
                        if(!dir){std::error_code se;e.size=(uint64_t)fs::file_size(p,se);}
                        std::wstring lowName=smartlauncher::lowerCopy(e.name),lowPath=smartlauncher::lowerCopy(e.path);
                        out.push_back({std::move(e),std::move(lowName),std::move(lowPath)});++added;
                        if(dir&&current.second<7)queue.emplace_back(p,current.second+1);
                        it.increment(de);if(de)de.clear();
                    }
                }
            }
        }catch(...){}
        auto snapshot=std::make_shared<std::vector<SmartIndexEntry>>(std::move(out));
        post([this,snapshot]()mutable{
            indexFiles=snapshot;++indexVersion;indexLoadedAt=now();indexBusy=false;
            log("builtin file index ready items="+std::to_string(indexFiles->size()));
            if(panel.h&&IsWindowVisible(panel.h)&&!launchpad)filter();
            dump();
        });
    });
}
void startIndexSearch(const std::wstring& query){
    std::wstring q=smartlauncher::trim(query);if(q.empty())return;
    if(q==indexCompletedQuery)return;
    if(q==indexQuery&&indexQueryBusy)return;
    indexQuery=q;indexQueryAt=now();indexQueryBusy=false;indexResults.clear();indexError.clear();
    if(findEverythingCli().empty()){ensureFileIndex();return;}
    if(indexQueryBusy){return;}
    indexQueryBusy=true;indexSource=L"Everything";
    auto cli=esCli;
    worker.add([this,cli,q]{
        std::wstring output;bool ok=captureProcess(quote(cli)+L" -utf8 -n 20 "+quote(q),output,3500);
        std::vector<Entry> res;
        if(ok){
            std::wstring cur;
            for(wchar_t c:output){
                if(c==L'\n'||c==L'\r'){if(!cur.empty()){
                    auto p=smartlauncher::trim(cur);cur.clear();
                    if(p.size()>=3&&p[1]==L':'){std::error_code ec;if(fs::exists(fs::path(p),ec)){Entry e;e.path=p;e.name=fs::path(p).filename().wstring();e.folder=fs::is_directory(fs::path(p),ec);e.category=L"文件索引";res.push_back(std::move(e));}}
                }}else cur+=c;
            }
            if(!cur.empty()){auto p=smartlauncher::trim(cur);std::error_code ec;if(p.size()>=3&&p[1]==L':'&&fs::exists(fs::path(p),ec)){Entry e;e.path=p;e.name=fs::path(p).filename().wstring();e.folder=fs::is_directory(fs::path(p),ec);e.category=L"文件索引";res.push_back(std::move(e));}}
        }
        post([this,cli,q,res=std::move(res),ok]()mutable{
            indexQueryBusy=false;indexResults=std::move(res);indexResultAt=now();indexSource=L"Everything";indexError=ok?L"":L"es.exe 查询失败或超时";
            if(ok)log("Everything search results="+std::to_string(indexResults.size())+" for "+utf8(q));
            if(indexQuery!=q){std::wstring pending=indexQuery;indexQuery.clear();if(!pending.empty())startIndexSearch(pending);}
            else{indexCompletedQuery=q;if(panel.h&&IsWindowVisible(panel.h)&&!launchpad)filter();}
            dump();
        });
    });
}

// ------------------------------------------------------------------ smart results
std::vector<Entry> collectSmartResults(const std::wstring& raw){
    std::vector<Entry> out;std::wstring q=smartlauncher::trim(raw);if(q.empty())return out;
    std::wstring qlow=smartlauncher::lowerCopy(q);
    auto add=[&](std::wstring path,std::wstring name,std::wstring category,bool folder=false){
        Entry e;e.path=std::move(path);e.name=std::move(name);e.category=std::move(category);e.folder=folder;out.push_back(std::move(e));
    };
    // 1) Inline calculator (explicit =/calc or plain arithmetic expression).
    double value=0;
    if(inlinecmd::evaluate(q,value)){
        auto text=inlinecmd::format(value);
        add(L"calc:"+text,L"= "+text+L"    回车复制结果",L"计算");
    }
    // 2) Optional plugins (toggleable in the plugin store).
    if(pluginEnabled(L"unit-convert")){
        std::wstring converted;if(smartlauncher::convertUnits(q,converted))add(L"calc:"+converted,L"换算  "+converted+L"    回车复制",L"换算");
    }
    if(pluginEnabled(L"dev-tools")){
        auto rest=[&](const wchar_t* prefix)->std::wstring{return smartlauncher::trim(q.substr(wcslen(prefix)));};
        if(qlow.rfind(L"base64 ",0)==0){std::wstring encoded;if(smartlauncher::base64Encode(rest(L"base64 "),encoded))add(L"calc:"+encoded,L"Base64  "+encoded,L"开发工具");}
        else if(qlow.rfind(L"b64d ",0)==0){std::wstring decoded;if(smartlauncher::base64Decode(rest(L"b64d "),decoded))add(L"calc:"+decoded,L"Base64 解码  "+decoded,L"开发工具");}
        else if(qlow.rfind(L"urlenc ",0)==0){auto e=smartlauncher::urlEncode(rest(L"urlenc "));add(L"calc:"+e,L"URL 编码  "+e,L"开发工具");}
        else if(qlow.rfind(L"urldec ",0)==0){auto d=smartlauncher::urlDecode(rest(L"urldec "));add(L"calc:"+d,L"URL 解码  "+d,L"开发工具");}
    }
    // 3) System commands: prefix '>' or 'cmd ' lists all; direct keywords match by name/keyword/pinyin.
    {
        bool explicitCmd=false;std::wstring cq=q;
        if(q.rfind(L">",0)==0){explicitCmd=true;cq=smartlauncher::trim(q.substr(1));}
        else if(qlow.rfind(L"cmd ",0)==0){explicitCmd=true;cq=smartlauncher::trim(q.substr(4));}
        auto& table=smartCommandTable();
        for(auto&c:table){
            if(explicitCmd){
                if(!cq.empty()&&vaultmeta::matchScore(c.name,cq)==0&&smartlauncher::lowerCopy(std::wstring(c.keywords)).find(smartlauncher::lowerCopy(cq))==std::wstring::npos)continue;
            }else{
                int score=vaultmeta::matchScore(c.name,q);
                std::wstring hay=smartlauncher::lowerCopy(std::wstring(c.keywords)+L" "+c.name);
                if(score<72&&hay.find(qlow)==std::wstring::npos)continue;
            }
            std::wstring label=c.name;
            if(std::wstring(c.id)==L"game"&&flag("gameMode"))label=L"游戏模式（已开启 · 回车关闭）";
            if(std::wstring(c.id)==L"plugins")continue; // store entries below replace the direct action
            add(std::wstring(L"cmd:")+c.id,label,L"系统命令");
        }
    }
    if(qlow==L"整理"||qlow==L"整理方案"||qlow==L"organize"||qlow==L"rules")add(L"uiaction:organize",L"打开整理方案（规则整理 · 先预览 · 可撤销）",L"整理");
    if(qlow==L"plugins"||qlow==L"plugin"||qlow==L"pm"||qlow==L"插件"||qlow==L"插件商店"||qlow==L"商店"||qlow.rfind(L"pm ",0)==0||qlow.rfind(L"plugin ",0)==0||qlow.rfind(L"插件 ",0)==0){
        add(L"uiaction:plugins",L"打开插件管理…（本地插件、启停、重载与旧版脚本）",L"插件商店");
        for(auto&p:smartPluginTable()){
            bool on=pluginEnabled(p.id);
            std::wstring label=std::wstring(on?L"已启用  ":L"已停用  ")+p.name+L" v"+p.version+L" — "+p.desc;
            add(L"plugin:"+std::wstring(p.id),label,L"插件商店");
        }
    }
    // 4) Web search prefixes (optional plugin) and direct URL.
    if(pluginEnabled(L"web-search")){
        struct Engine{const wchar_t* prefix;const wchar_t* label;const wchar_t* base;};
        static const Engine engines[]={{L"g ",L"Google",L"https://www.google.com/search?q="},{L"bing ",L"Bing",L"https://www.bing.com/search?q="},{L"bd ",L"百度",L"https://www.baidu.com/s?wd="},{L"gh ",L"GitHub",L"https://github.com/search?q="},{L"web ",L"网页搜索",L"https://www.bing.com/search?q="}};
        for(auto&en:engines){
            if(qlow.rfind(en.prefix,0)==0){
                auto term=smartlauncher::trim(q.substr(wcslen(en.prefix)));
                if(!term.empty())add(L"url:"+std::wstring(en.base)+smartlauncher::urlEncode(term),std::wstring(L"用 ")+en.label+L" 搜索 “"+term+L"”",L"网页搜索");
                break;
            }
        }
    }
    if(qlow.rfind(L"http://",0)==0||qlow.rfind(L"https://",0)==0||qlow.rfind(L"www.",0)==0){
        std::wstring url=q;if(qlow.rfind(L"www.",0)==0)url=L"https://"+q;
        add(L"url:"+url,L"打开链接  "+url,L"网页");
    }
    // 4b) User-local script plugins and text snippets.
    reloadLocalExtensions();
    for(auto&p:localScripts){
        std::wstring prefixLow=smartlauncher::lowerCopy(p.prefix);
        if(!prefixLow.empty()&&qlow.rfind(prefixLow,0)==0){
            auto term=smartlauncher::trim(q.substr(p.prefix.size()));
            if(!term.empty())add(L"script:"+p.id+L"|"+term,L"[脚本] "+p.title+L" — "+term,L"本地脚本");
        }
    }
    if(qlow.rfind(L"snip ",0)==0||qlow==L"snip"){
        std::wstring term=smartlauncher::trim(qlow.size()>5?q.substr(5):L"");auto termLow=smartlauncher::lowerCopy(term);int count=0;
        for(size_t i=0;i<textSnippets.size()&&count<30;++i){
            auto&sn=textSnippets[i];auto nameLow=smartlauncher::lowerCopy(sn.first);auto textLow=smartlauncher::lowerCopy(sn.second);
            if(term.empty()||nameLow.find(termLow)!=std::wstring::npos||vaultmeta::matchScore(sn.first,term)>0||textLow.find(termLow)!=std::wstring::npos){
                add(L"snippet:"+std::to_wstring(i),L"[片段] "+sn.first+L" — "+cliphist::singleLine(sn.second,48),L"文本片段");++count;
            }
        }
        if(textSnippets.empty())add(L"info:snippets",L"尚无文本片段：编辑 data\snippets.json 添加 name/text",L"文本片段");
    }
    // 5) Browser bookmarks: ensure lazy loading, then heavy matching runs in
    // computeSmartLocalMatches() on the existing worker against an immutable snapshot.
    ensureBookmarks();
    // 6) File index: Everything CLI first (small synchronous result set); the
    // built-in filename index is matched asynchronously on the worker.
    bool fileQuery=false;std::wstring fq=q;
    if(qlow.rfind(L"f ",0)==0){fileQuery=true;fq=smartlauncher::trim(q.substr(2));}
    else if(qlow.rfind(L"file ",0)==0){fileQuery=true;fq=smartlauncher::trim(q.substr(5));}
    else if(q.rfind(L"文件 ",0)==0){fileQuery=true;fq=smartlauncher::trim(q.substr(3));}
    else if(qlow.rfind(L"every ",0)==0){fileQuery=true;fq=smartlauncher::trim(q.substr(6));}
    if(fileQuery&&!fq.empty()&&!findEverythingCli().empty()){
        startIndexSearch(fq);
        if(indexQuery==fq&&!indexResults.empty()){
            int count=0;for(auto&e:indexResults){if(count++>=10)break;Entry copy=e;add(copy.path,L"[Everything] "+copy.name,L"文件索引",copy.folder);}
        }
        if(indexQuery==fq&&indexQueryBusy&&indexResults.empty())add(L"info:index",L"正在通过 Everything 搜索…",L"文件索引");
        else if(indexQuery==fq&&indexCompletedQuery==fq&&indexResults.empty())add(L"info:index",indexError.empty()?L"Everything 没有找到匹配的文件":(L"Everything 查询失败："+indexError),L"文件索引");
    }else if(fileQuery&&!fq.empty()){
        ensureFileIndex();
        if(indexBusy&&indexFiles->empty())add(L"info:index",L"正在建立本地文件索引…（Everything 未安装，使用内置文件名索引）",L"文件索引");
    }
    // 4c) Plugin Engine 2.0: enabled packages under data/packages that own this
    // query prefix run off-thread; the results below belong to the last applied
    // key only, so a stale process can never leak results into a newer query.
    pluginEnsureFresh();
    schedulePluginQuery(q);
    std::wstring pkey=pluginKeyFor(q);
    if(!pkey.empty()){
        std::wstring ppre,pterm;const auto*ap=pluginResolve(q,ppre,pterm);
        std::wstring pname=ap?wide(ap->name):wide(pluginOutcome.pluginId);
        if(pkey==pluginAppliedKey){
            if(!pluginOutcome.ok)add(L"info:pluginerr",L"[插件] "+pname+L"："+dvplugin::clipWide(wide(pluginOutcome.error),100),L"插件错误");
            else if(pluginOutcome.items.empty())add(L"info:pluginempty",L"[插件] "+pname+L" 运行完成，没有返回结果",L"插件");
            else for(size_t i=0;i<pluginOutcome.items.size();++i){auto&ri=pluginOutcome.items[i];add(L"pitem:"+wide(pluginOutcome.pluginId)+L"/"+std::to_wstring(i),ri.title,L"插件 · "+pname);}
        }else if(pkey==pluginPendingKey||pkey==pluginRunningKey)add(L"info:pluginpending",L"正在运行插件 "+pname+L"…",L"插件");
    }else if(const auto*hint=pluginHintFor(q)){
        add(L"info:pluginhint:"+wide(hint->id),L"输入 "+wide(hint->prefixes.front())+L"<内容> 使用 "+wide(hint->name)+L" — "+wide(hint->description),L"插件用法");
    }
    scheduleSmartLocalSearch(q);
    return out;
}

// ------------------------------ async local smart matching (bookmarks + built-in file index)
// The function is pure/read-only and runs on the worker. `bookmarks`/`indexFiles`
// are immutable shared snapshots, so no UI data is touched and PID/vector races are impossible.
std::vector<Entry> computeSmartLocalMatches(const std::wstring& raw,const std::vector<SmartBookmark>& bm,const std::vector<SmartIndexEntry>& idx,bool esPresent,bool indexKnown) const{
    std::vector<Entry> out;
    auto add=[&](std::wstring path,std::wstring name,std::wstring category,bool folder=false){
        Entry e;e.path=std::move(path);e.name=std::move(name);e.category=std::move(category);e.folder=folder;out.push_back(std::move(e));
    };
    std::wstring q=smartlauncher::trim(raw);if(q.empty())return out;
    std::wstring qlow=smartlauncher::lowerCopy(q);
    // Browser bookmarks: "bm " / "书签 " forces bookmark-only search; general query also matches titles.
    {
        bool bmOnly=false;std::wstring bq=q;
        if(qlow.rfind(L"bm ",0)==0){bmOnly=true;bq=smartlauncher::trim(q.substr(3));}
        else if(q.rfind(L"书签 ",0)==0){bmOnly=true;bq=smartlauncher::trim(q.substr(3));}
        int matches=0;
        if(!bq.empty()&&!bm.empty()){
            std::vector<std::pair<int,size_t>> ranked;auto lowerQuery=smartlauncher::lowerCopy(bq);
            for(size_t i=0;i<bm.size();++i){
                const auto&b=bm[i];
                int score=vaultmeta::matchScore(b.title,bq);
                bool urlHit=b.lowUrl.find(lowerQuery)!=std::wstring::npos;
                if(urlHit)score=std::max(score,120);
                // Keep pinyin/prefix/word matches (score >= 72); drop noisy arbitrary subsequence hits from long titles.
                if(score>0&&score<72&&!urlHit)score=0;
                if(score>0)ranked.emplace_back(score,i);
            }
            std::stable_sort(ranked.begin(),ranked.end(),[](auto&a,auto&b){return a.first>b.first;});
            for(auto&r:ranked){
                if(matches>=8)break;
                const auto&b=bm[r.second];
                add(L"url:"+b.url,L"[书签] "+b.title+L"  · "+b.browser,L"浏览器书签");
                ++matches;
            }
        }
        if(bmOnly&&matches==0)add(L"info:bookmarks",bm.empty()?L"未找到浏览器书签（支持 Chrome / Edge / Brave / Chromium）":L"没有匹配的书签",L"浏览器书签");
    }
    // Built-in filename index (only when Everything CLI is absent; Everything results are handled synchronously above).
    if(!esPresent){
        bool fileQuery=false;std::wstring fq=q;
        if(qlow.rfind(L"f ",0)==0){fileQuery=true;fq=smartlauncher::trim(q.substr(2));}
        else if(qlow.rfind(L"file ",0)==0){fileQuery=true;fq=smartlauncher::trim(q.substr(5));}
        else if(q.rfind(L"文件 ",0)==0){fileQuery=true;fq=smartlauncher::trim(q.substr(3));}
        else if(qlow.rfind(L"every ",0)==0){fileQuery=true;fq=smartlauncher::trim(q.substr(6));}
        if(fileQuery&&!fq.empty()){
            int matches=0;
            if(!idx.empty()){
                std::vector<std::pair<int,size_t>> ranked;auto lowFq=smartlauncher::lowerCopy(fq);
                for(size_t i=0;i<idx.size();++i){
                    const auto&x=idx[i];int score=vaultmeta::matchScore(x.entry.name,fq);
                    if(score==0&&x.lowPath.find(lowFq)!=std::wstring::npos)score=70;
                    if(score>0)ranked.emplace_back(score,i);
                }
                std::stable_sort(ranked.begin(),ranked.end(),[](auto&a,auto&b){return a.first>b.first;});
                for(auto&r:ranked){
                    if(matches>=10)break;
                    const auto&e=idx[r.second].entry;
                    add(e.path,L"[文件] "+e.name+(e.folder?L"  (文件夹)":L""),L"文件索引",e.folder);
                    ++matches;
                }
            }
            if(matches==0&&(indexKnown||!idx.empty()))add(L"info:index",L"本地索引中没有匹配的文件（Everything 未安装）",L"文件索引");
        }
    }
    return out;
}
std::wstring smartLocalKey(const std::wstring& raw){
    std::wstring q=smartlauncher::trim(raw);
    return q+L"|"+std::to_wstring(bookmarkVersion)+L"|b"+std::to_wstring(indexVersion)+L"|"+(findEverythingCli().empty()?L"builtin":L"everything");
}
void scheduleSmartLocalSearch(const std::wstring& raw){
    std::wstring q=smartlauncher::trim(raw);
    if(q.empty()){smartLocalPendingKey.clear();smartLocalPendingQuery.clear();smartLocalDue=0;return;}
    auto key=smartLocalKey(q);
    if(key==smartLocalPendingKey||key==smartLocalRunningKey||key==smartLocalAppliedKey)return;
    smartLocalPendingKey=std::move(key);smartLocalPendingQuery=std::move(q);smartLocalDue=now()+35;
}
void serviceSmartLocalSearch(uint64_t n){
    if(quitting||systemSuspended||smartLocalBusy||smartLocalPendingKey.empty()||n<smartLocalDue)return;
    auto bm=bookmarks;auto idx=indexFiles;if(!bm||!idx)return;
    auto key=smartLocalPendingKey,q=smartLocalPendingQuery;smartLocalPendingKey.clear();smartLocalPendingQuery.clear();smartLocalDue=0;
    smartLocalRunningKey=key;smartLocalBusy=true;
    bool esPresent=!findEverythingCli().empty(),indexKnown=indexLoadedAt!=0;
    worker.add([this,key,q,bm,idx,esPresent,indexKnown]{
        auto started=GetTickCount64();
        auto results=computeSmartLocalMatches(q,*bm,*idx,esPresent,indexKnown);
        auto elapsed=GetTickCount64()>=started?GetTickCount64()-started:0;
        post([this,key,q,results=std::move(results),elapsed,esPresent,indexKnown]()mutable{
            smartLocalBusy=false;
            if(smartLocalRunningKey==key)smartLocalRunningKey.clear();
            if(!smartLocalPendingKey.empty()&&smartLocalPendingKey!=key){dump();return;}
            auto currentKey=smartLocalKey(q);
            if(currentKey!=key){
                if(panel.h&&IsWindowVisible(panel.h)&&!launchpad&&smartLocalPendingKey.empty()&&smartLocalRunningKey.empty()){
                    smartLocalPendingKey=currentKey;smartLocalPendingQuery=q;smartLocalDue=now()+35;
                }
                dump();return;
            }
            smartLocalAppliedKey=key;smartLocalAppliedQuery=q;smartLocalLastMs=elapsed;smartLocalResults=std::move(results);
            if(panel.h&&IsWindowVisible(panel.h)&&!launchpad&&smartLocalKey(query)==key)filter();
            else dump();
        });
    });
}



// ------------------------------------------------------------------ plugin/model actions
void toggleGameMode(){
    bool on=!flag("gameMode");
    settings["gameMode"]=on;save();log(on?"game mode enabled":"game mode disabled");
    message(on?L"游戏模式已开启：全局搜索热键已暂停（Ctrl+F12 可切换）":L"游戏模式已关闭：全局搜索热键已恢复");
    if(panel.h&&IsWindowVisible(panel.h)){if(!launchpad)filter();paint(panel);}
}
void executeSystemCommand(const std::wstring& id){
    auto confirm=[&](const wchar_t* prompt)->bool{return MessageBoxW(panel.h,prompt,L"桌面整理大师 · 系统命令",MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2|MB_TOPMOST)==IDYES;};
    auto privilege=[&]()->bool{HANDLE token=nullptr;if(!OpenProcessToken(GetCurrentProcess(),TOKEN_ADJUST_PRIVILEGES|TOKEN_QUERY,&token))return false;TOKEN_PRIVILEGES tp={};if(!LookupPrivilegeValueW(nullptr,SE_SHUTDOWN_NAME,&tp.Privileges[0].Luid)){CloseHandle(token);return false;}tp.PrivilegeCount=1;tp.Privileges[0].Attributes=SE_PRIVILEGE_ENABLED;BOOL ok=AdjustTokenPrivileges(token,FALSE,&tp,sizeof(tp),nullptr,nullptr);bool result=ok&&GetLastError()==ERROR_SUCCESS;CloseHandle(token);return result;};
    try{
        if(id==L"lock"){hidePanel();LockWorkStation();}
        else if(id==L"sleep"){hidePanel();SetSuspendState(FALSE,TRUE,FALSE);}
        else if(id==L"shutdown"||id==L"restart"||id==L"logout"){
            if(!confirm(id==L"shutdown"?L"确定要关闭电脑吗？":id==L"restart"?L"确定要重启电脑吗？":L"确定要注销当前用户吗？"))return;
            privilege();
            if(id==L"logout")ExitWindowsEx(EWX_LOGOFF|EWX_FORCEIFHUNG,0);
            else ExitWindowsEx((id==L"restart"?EWX_REBOOT:EWX_POWEROFF)|EWX_FORCEIFHUNG,0);
        }
        else if(id==L"recycle"){if(!confirm(L"确定要清空回收站吗？此操作不可恢复。"))return;SHEmptyRecycleBinW(nullptr,nullptr,SHERB_NOCONFIRMATION|SHERB_NOPROGRESSUI|SHERB_NOSOUND);message(L"回收站已清空");paint(panel);}
        else if(id==L"settings"){hidePanel();launch(L"ms-settings:");}
        else if(id==L"taskmgr"){hidePanel();launch(L"taskmgr.exe");}
        else if(id==L"control"){hidePanel();launch(L"control.exe");}
        else if(id==L"cmd"){hidePanel();launch(L"cmd.exe");}
        else if(id==L"powershell"){hidePanel();launch(L"powershell.exe");}
        else if(id==L"game"){toggleGameMode();}
        else if(id==L"plugins"){query=L"插件商店";if(search)SetWindowTextW(search,query.c_str());filter();}
        else if(id==L"exit"){hidePanel();shutdown(false);}
    }catch(const std::exception&e){message(L"系统命令失败："+wide(e.what()));paint(panel);}
}

void dumpSmart(Json&j){
    j["smartQuery"]=utf8(query);j["smartPreviewOpen"]=smartPreviewOpen;j["gameMode"]=flag("gameMode");
    j["bookmarkCount"]=(int)bookmarks->size();j["bookmarkVersion"]=(long long)bookmarkVersion;j["bookmarksBusy"]=bookmarksBusy;j["bookmarkError"]=utf8(bookmarkError);
    j["indexCount"]=(int)indexFiles->size();j["indexVersion"]=(long long)indexVersion;j["indexBusy"]=indexBusy;j["indexQueryBusy"]=indexQueryBusy;j["indexQuery"]=utf8(indexQuery);j["indexCompleted"]=utf8(indexCompletedQuery);j["indexSource"]=utf8(indexSource);j["indexError"]=utf8(indexError);
    j["esCli"]=utf8(esCli);j["smartLocalBusy"]=smartLocalBusy;j["smartLocalResults"]=(int)smartLocalResults.size();j["smartLocalLastMs"]=(long long)smartLocalLastMs;j["smartLocalAppliedQuery"]=utf8(smartLocalAppliedQuery);j["smartLocalPending"]=utf8(smartLocalPendingQuery);j["dialogTarget"]=(long long)(intptr_t)dialogTarget;j["dialogTargetValid"]=dialogTarget&&IsWindow(dialogTarget);
    Json results=Json::Array{},plugins=Json::Array{};
    for(auto&e:visible){if(results.items().size()>=16)break;Json x=Json::Object{};x["name"]=utf8(e.name);x["path"]=utf8(e.path);x["category"]=utf8(e.category);results.items().push_back(std::move(x));}
    for(auto&pl:smartPluginTable()){Json x=Json::Object{};x["id"]=utf8(std::wstring(pl.id));x["enabled"]=pluginEnabled(pl.id);plugins.items().push_back(std::move(x));}
    j["smartResults"]=std::move(results);j["pluginStates"]=std::move(plugins);
    j["searchTextForTest"]=search?utf8(titleOf(search)):"";
}

// ------------------------------------------------------------------ preview (F1) and Alt+G dialog jump
static std::wstring smartHumanSize(uint64_t bytes){
    wchar_t b[48];if(bytes<1024)swprintf_s(b,48,L"%llu B",(unsigned long long)bytes);
    else if(bytes<1024*1024)swprintf_s(b,48,L"%.1f KB",bytes/1024.0);
    else if(bytes<1024ULL*1024*1024)swprintf_s(b,48,L"%.1f MB",bytes/(1024.0*1024.0));
    else swprintf_s(b,48,L"%.2f GB",bytes/(1024.0*1024.0*1024.0));
    return b;
}
void drawSmartPreview(Surface&s,const Entry* item,float x,float y,float w,float h){
    s.fill(box(x,y,w,h),color(.93f,.975f,1,.72f),14);s.stroke(box(x,y,w,h),color(.64f,.80f,.93f,.7f),14);
    s.text(L"预览  ·  F1 关闭",box(x+14,y+10,w-28,24),10,color(.35f,.51f,.64f));
    if(!item){s.text(L"把鼠标/光标移到右侧结果上查看详情",box(x+16,y+60,w-32,h-80),11,color(.42f,.55f,.66f));return;}
    auto path=item->path;auto cat=item->category;
    if(path.rfind(L"cmd:",0)==0){
        auto id=path.substr(4);std::wstring desc=L"系统命令";
        for(auto&c:smartCommandTable())if(id==c.id)desc=c.desc;
        s.text(item->name,box(x+14,y+40,w-28,30),14,color(.15f,.30f,.43f),true);
        s.text(L"系统命令",box(x+14,y+76,w-28,22),11,accent());
        s.paragraph(desc,box(x+14,y+108,w-28,90),12,color(.25f,.39f,.50f));
        s.text(L"Enter 执行 · 关机/重启/注销会二次确认",box(x+14,y+h-44,w-28,24),10,color(.42f,.55f,.66f));
    }else if(path.rfind(L"calc:",0)==0){
        s.text(item->name,box(x+14,y+40,w-28,34),15,color(.15f,.30f,.43f),true);
        s.text(cat,box(x+66,y+50,120,22),11,accent());
        s.paragraph(L"结果可回车复制到剪贴板。",box(x+14,y+94,w-28,60),12,color(.28f,.42f,.53f));
    }else if(path.rfind(L"plugin:",0)==0){
        auto id=path.substr(7);std::wstring name,desc,ver;for(auto&p:smartPluginTable())if(id==p.id){name=p.name;desc=p.desc;ver=p.version;}
        s.text(name,box(x+14,y+40,w-28,30),14,color(.15f,.30f,.43f),true);
        s.text(L"插件商店 · v"+ver+(pluginEnabled(id)?L" · 已启用":L" · 已停用"),box(x+14,y+76,w-28,22),11,accent());
        s.paragraph(desc,box(x+14,y+108,w-28,100),12,color(.25f,.39f,.50f));
        s.text(L"Enter 安装/启用 或 停用",box(x+14,y+h-44,w-28,24),10,color(.42f,.55f,.66f));
    }else if(path==L"uiaction:organize"){
        s.text(L"整理方案",box(x+14,y+40,w-28,30),14,color(.15f,.30f,.43f),true);
        s.paragraph(L"规则整理：预览每条“源路径 → 目标路径”后确认执行；移动/重命名不覆盖已有文件，并写入可撤销日志。",box(x+14,y+84,w-28,h-140),12,color(.25f,.39f,.50f));
        s.text(L"Enter 打开整理方案",box(x+14,y+h-44,w-28,24),10,color(.42f,.55f,.66f));
    }else if(path.rfind(L"pitem:",0)==0){
        const dvplugin::ResultItem* pr=nullptr;const dvplugin::PluginInfo* pp=nullptr;int pi=-1;
        if(pluginResultByPath(path,pr,pi,pp)&&pr){
            s.text(pr->title,box(x+14,y+40,w-28,34),15,color(.12f,.24f,.35f),true);
            s.text(L"[插件] "+wide(pp->name)+L" · "+pr->subtitle,box(x+14,y+78,w-28,24),11,accent());
            std::wstring actionLabel=L"复制标题";
            if(!pr->actions.empty()){auto it=std::find_if(pr->actions.begin(),pr->actions.end(),[](const dvplugin::ResultAction&a){return a.id==L"default";});actionLabel=it!=pr->actions.end()?it->label:pr->actions.front().label;}
            s.paragraph(L"Enter："+actionLabel+L" · 右键选择全部动作",box(x+14,y+106,w-28,24),11,color(.20f,.34f,.46f));
            s.paragraph(pr->preview.empty()?pr->subtitle:pr->preview,box(x+14,y+140,w-28,std::max(40.f,h-190)),12,color(.14f,.26f,.36f));
            s.text(L"F1 关闭 · 插件动作由本地插件声明，宿主负责执行",box(x+14,y+h-44,w-28,24),10,color(.36f,.50f,.62f));
        }else s.paragraph(L"插件结果已更新，请重新查询。",box(x+14,y+44,w-28,h-70),12,color(.20f,.34f,.46f));
    }else if(path.rfind(L"uiaction:",0)==0){
        s.text(L"插件管理",box(x+14,y+40,w-28,30),14,color(.15f,.30f,.43f),true);
        s.paragraph(L"打开设置中的插件管理页：查看内置扩展、新版本地插件与旧版脚本插件，启用、停用、重载或打开插件目录。",box(x+14,y+84,w-28,h-140),12,color(.25f,.39f,.50f));
        s.text(L"Enter 打开插件管理",box(x+14,y+h-44,w-28,24),10,color(.42f,.55f,.66f));
    }else if(path.rfind(L"url:",0)==0){
        auto url=path.substr(4);
        s.text(item->name,box(x+14,y+40,w-28,46),13,color(.15f,.30f,.43f),true);
        s.text(cat,box(x+14,y+92,w-28,22),11,accent());
        s.paragraph(url,box(x+14,y+122,w-28,110),12,color(.16f,.38f,.62f));
        s.text(L"Enter 用默认浏览器打开",box(x+14,y+h-44,w-28,24),10,color(.42f,.55f,.66f));
    }else if(path.rfind(L"info:",0)==0){
        s.paragraph(item->name,box(x+14,y+44,w-28,h-70),12,color(.3f,.44f,.55f));
    }else{
        std::error_code ec;bool exists=fs::exists(fs::path(path),ec);
        drawIcon(s,path,box(x+14,y+40,44,44));
        s.text(item->name,box(x+68,y+40,w-82,44),13,color(.15f,.30f,.43f),true);
        s.text(cat.empty()?L"本地项目":cat,box(x+68,y+82,w-82,22),11,accent());
        std::wstring meta;
        if(exists){
            if(fs::is_directory(fs::path(path),ec))meta=L"文件夹";
            else meta=L"文件 · "+smartHumanSize((uint64_t)fs::file_size(fs::path(path),ec));
        }else meta=L"路径（可能尚未生成）";
        s.text(meta,box(x+14,y+100,w-28,22),11,color(.35f,.49f,.60f));
        s.paragraph(path,box(x+14,y+130,w-28,56),11,color(.24f,.39f,.51f));
        auto ext=smartlauncher::lowerCopy(fs::path(path).extension().wstring());
        if(exists&&!fs::is_directory(fs::path(path),ec)&&(ext==L".txt"||ext==L".md"||ext==L".json"||ext==L".log"||ext==L".ini"||ext==L".csv"||ext==L".xml"||ext==L".yaml"||ext==L".yml"||ext==L".ps1"||ext==L".cmd"||ext==L".bat")){
            try{
                std::ifstream f(fs::path(path),std::ios::binary);std::string head(1400,'\0');f.read(&head[0],1400);head.resize((size_t)f.gcount());
                if(head.size()>=3&&(unsigned char)head[0]==0xEF&&(unsigned char)head[1]==0xBB&&(unsigned char)head[2]==0xBF)head.erase(0,3);
                std::wstring text;try{text=wide(head);}catch(...){text.clear();}
                for(auto&c:text){if(c==L'\r')c=L' ';else if(c==L'\n')c=L' ';else if(c==L'\t')c=L' ';else if(c<32)c=L' ';}
                if(!text.empty())s.paragraph(text,box(x+14,y+194,w-28,h-246),11,color(.22f,.34f,.45f));
            }catch(...){}
        }
        s.text(L"Alt+G 填入当前打开/保存对话框 · Enter 打开",box(x+14,y+h-44,w-28,24),10,color(.42f,.55f,.66f));
    }
}

static std::wstring dialogClassName(HWND h){wchar_t c[128]={};if(h)GetClassNameW(h,c,128);return c;}
static bool looksLikeFileDialog(HWND h){
    if(!h||!IsWindow(h)||!IsWindowVisible(h)||appWindow(h))return false;
    auto cls=dialogClassName(h);if(cls!=L"#32770")return false;
    UINT pid=0;GetWindowThreadProcessId(h,(DWORD*)&pid);if(pid==GetCurrentProcessId())return false;
    // Common file dialogs contain a visible Edit child or the filename ComboBox.
    struct Ctx{HWND found;}ctx{nullptr};
    EnumChildWindows(h,[](HWND ch,LPARAM lp)->BOOL{
        auto&ctx=*(Ctx*)lp;if(!IsWindowVisible(ch))return TRUE;
        wchar_t cls[64]={};GetClassNameW(ch,cls,64);
        if(_wcsicmp(cls,L"Edit")==0||_wcsicmp(cls,L"ComboBoxEx32")==0){ctx.found=ch;return FALSE;}
        return TRUE;
    },(LPARAM)&ctx);
    return ctx.found!=nullptr;
}
static HWND findDialogEdit(HWND dlg){
    struct Ctx{HWND best;}ctx{nullptr};
    EnumChildWindows(dlg,[](HWND ch,LPARAM lp)->BOOL{
        auto&ctx=*(Ctx*)lp;if(!IsWindowVisible(ch))return TRUE;
        wchar_t cls[64]={};GetClassNameW(ch,cls,64);
        if(_wcsicmp(cls,L"Edit")!=0)return TRUE;
        int id=GetDlgCtrlID(ch);HWND par=GetParent(ch);wchar_t pc[64]={};if(par)GetClassNameW(par,pc,64);
        if(id==0x047C||id==0x480||wcsstr(pc,L"ComboBox")){ctx.best=ch;return FALSE;}
        if(!ctx.best)ctx.best=ch;
        return TRUE;
    },(LPARAM)&ctx);
    return ctx.best;
}
void dialogJump(){
    if(!panel.h||!IsWindowVisible(panel.h)||launchpad)return;
    if(selected<0||selected>=(int)visible.size()){message(L"先选中一个本地文件或文件夹结果");paint(panel);return;}
    auto&e=visible[selected];std::wstring path=e.path;
    if(path.rfind(L"url:",0)==0||path.rfind(L"cmd:",0)==0||path.rfind(L"calc:",0)==0||path.rfind(L"plugin:",0)==0||path.rfind(L"info:",0)==0||path.rfind(L"pitem:",0)==0||path.rfind(L"uiaction:",0)==0){message(L"当前结果不是本地路径，Alt+G 只能填入文件/文件夹");paint(panel);return;}
    std::error_code ec;bool isPath=fs::exists(fs::path(path),ec)||(path.size()>2&&path[1]==L':');
    if(!isPath){message(L"当前结果不是本地路径");paint(panel);return;}
    HWND dlg=nullptr;
    if(dialogTarget&&IsWindow(dialogTarget)&&IsWindowVisible(dialogTarget)&&looksLikeFileDialog(dialogTarget))dlg=dialogTarget;
    if(!dlg){
        struct Ctx{HWND dlg;}ctx{nullptr};
        EnumWindows([](HWND h,LPARAM lp)->BOOL{auto&ctx=*(Ctx*)lp;if(looksLikeFileDialog(h)){ctx.dlg=h;return FALSE;}return TRUE;},(LPARAM)&ctx);
        dlg=ctx.dlg;
    }
    if(!dlg){message(L"没有找到打开/保存文件对话框：请先打开对话框，再打开搜索结果按 Alt+G");paint(panel);return;}
    HWND edit=findDialogEdit(dlg);
    bool ok=false;
    if(edit){ok=SetWindowTextW(edit,path.c_str())!=FALSE;}
    if(!ok){
        LRESULT r=SendMessageW(dlg,WM_USER+104/*CDM_SETCONTROLTEXT*/,0x047C,(LPARAM)path.c_str());
        ok=r!=0;
    }
    if(ok){
        hidePanel();
        SetForegroundWindow(dlg);
        HWND fgEdit=findDialogEdit(dlg);if(fgEdit)SetFocus(fgEdit);
        message(L"已填入对话框："+path);paint(panel);
    }else{
        message(L"无法写入该对话框的路径输入框");paint(panel);
    }
}
