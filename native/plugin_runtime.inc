// DesktopVault Plugin Engine 2.0 — runtime, package discovery, official
// examples, process protocol and host effects. Included inside App.
// P0 shapes: command/result plugins (query → items → actions) + data-only
// themes from theme.h. Legacy v1 scripts under data/plugins stay supported.

struct PluginProcResult { bool launched=false,ok=false,timedOut=false,overflow=false;DWORD exitCode=0;std::string out,err,error; };

static bool pluginDrainPipe(HANDLE pipe,std::string&out,size_t cap,bool&overflow){
    for(;;){
        DWORD available=0;if(!PeekNamedPipe(pipe,nullptr,0,nullptr,&available,nullptr)||!available)break;
        char buf[4096];DWORD want=std::min<DWORD>(available,(DWORD)sizeof(buf));DWORD got=0;
        if(!ReadFile(pipe,buf,want,&got,nullptr)||!got)break;
        if(out.size()<cap){size_t take=std::min<size_t>(got,cap-out.size());out.append(buf,take);if(take<(size_t)got)overflow=true;}
        else overflow=true;
    }
    return true;
}
PluginProcResult runPluginProcess(const dvplugin::PluginInfo&p,const std::string&request,int timeoutMs){
    PluginProcResult result;
    auto fail=[&](const std::string&msg){result.error=msg;return result;};
    fs::path dir=p.dir;std::error_code ec;
    if(!fs::is_directory(dir,ec))return fail("插件目录不存在");
    std::wstring application,args;
    try{
        if(p.entry.runtime=="exe"){
            fs::path exe=dir/fs::path(wide(p.entry.exe));
            if(!fs::exists(exe,ec)||fs::is_directory(exe,ec))return fail("找不到入口程序 entry.exe");
            application=exe.wstring();
            for(auto&a:p.entry.args)args+=L" "+quote(wide(a));
        }else{
            fs::path script=dir/fs::path(wide(p.entry.script));
            if(!fs::exists(script,ec)||fs::is_directory(script,ec))return fail("找不到入口脚本 entry.script");
            if(p.entry.runtime=="powershell"||p.entry.runtime=="pwsh"){
                if(p.entry.runtime=="powershell"){
                    wchar_t sys[MAX_PATH]={};UINT n=GetSystemDirectoryW(sys,MAX_PATH);if(!n)return fail("找不到系统目录");
                    fs::path shell=fs::path(sys)/L"WindowsPowerShell"/L"v1.0"/L"powershell.exe";
                    if(!fs::exists(shell,ec))return fail("找不到 Windows PowerShell");
                    application=shell.wstring();
                }else{
                    wchar_t found[MAX_PATH]={};if(!SearchPathW(nullptr,L"pwsh.exe",nullptr,MAX_PATH,found,nullptr))return fail("找不到 pwsh.exe，请使用内置 powershell 运行时或安装 PowerShell 7");
                    application=found;
                }
                args=L" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "+quote(script.wstring());
            }else{
                wchar_t com[MAX_PATH]={};DWORD n=GetEnvironmentVariableW(L"ComSpec",com,MAX_PATH);if(!n)return fail("找不到命令解释器");
                application=com;args=L" /D /S /C call "+quote(script.wstring());
            }
        }
    }catch(const std::exception&e){return fail(std::string("解析插件入口失败：")+e.what());}

    SECURITY_ATTRIBUTES sa={sizeof(sa),nullptr,TRUE};
    HANDLE inR=nullptr,inW=nullptr,outR=nullptr,outW=nullptr,errR=nullptr,errW=nullptr;
    auto closeAll=[&]{if(inR)CloseHandle(inR);if(inW)CloseHandle(inW);if(outR)CloseHandle(outR);if(outW)CloseHandle(outW);if(errR)CloseHandle(errR);if(errW)CloseHandle(errW);};
    if(!CreatePipe(&inR,&inW,&sa,0)||!CreatePipe(&outR,&outW,&sa,0)||!CreatePipe(&errR,&errW,&sa,0)){closeAll();return fail("创建插件通信管道失败");}
    SetHandleInformation(inW,HANDLE_FLAG_INHERIT,0);SetHandleInformation(outR,HANDLE_FLAG_INHERIT,0);SetHandleInformation(errR,HANDLE_FLAG_INHERIT,0);
    STARTUPINFOW si={sizeof(si)};si.dwFlags=STARTF_USESTDHANDLES|STARTF_USESHOWWINDOW;si.wShowWindow=SW_HIDE;si.hStdInput=inR;si.hStdOutput=outW;si.hStdError=errW;
    PROCESS_INFORMATION pi={};std::wstring cmd=quote(application)+L" "+args;
    BOOL created=CreateProcessW(application.c_str(),&cmd[0],nullptr,nullptr,TRUE,CREATE_NO_WINDOW,nullptr,dir.c_str(),&si,&pi);
    CloseHandle(inR);inR=nullptr;CloseHandle(outW);outW=nullptr;CloseHandle(errW);errW=nullptr;
    if(!created){closeAll();return fail("启动插件进程失败（错误 "+std::to_string(GetLastError())+"）");}
    result.launched=true;
    DWORD written=0;WriteFile(inW,request.data(),(DWORD)request.size(),&written,nullptr);CloseHandle(inW);inW=nullptr;
    uint64_t deadline=now()+(uint64_t)std::max(500,timeoutMs);bool exited=false;DWORD exitCode=0;
    for(;;){
        pluginDrainPipe(outR,result.out,128*1024,result.overflow);pluginDrainPipe(errR,result.err,4096,result.overflow);
        if(WaitForSingleObject(pi.hProcess,0)==WAIT_OBJECT_0){
            if(!exited){exited=true;GetExitCodeProcess(pi.hProcess,&exitCode);}
            Sleep(4);
            pluginDrainPipe(outR,result.out,128*1024,result.overflow);pluginDrainPipe(errR,result.err,4096,result.overflow);
            DWORD a=0,b=0;bool moreOut=PeekNamedPipe(outR,nullptr,0,nullptr,&a,nullptr)&&a>0;bool moreErr=PeekNamedPipe(errR,nullptr,0,nullptr,&b,nullptr)&&b>0;
            if(!moreOut&&!moreErr)break;
        }else if(now()>=deadline){
            result.timedOut=true;TerminateProcess(pi.hProcess,1);WaitForSingleObject(pi.hProcess,1000);
            pluginDrainPipe(outR,result.out,128*1024,result.overflow);pluginDrainPipe(errR,result.err,4096,result.overflow);break;
        }else Sleep(4);
    }
    closeAll();CloseHandle(pi.hThread);CloseHandle(pi.hProcess);result.exitCode=exitCode;
    if(result.timedOut)result.error="执行超时（超过 "+std::to_string(timeoutMs)+" ms）";
    else if(result.overflow)result.error="输出超过协议上限（stdout 128 KB / stderr 4 KB）";
    else if(exited&&exitCode==0)result.ok=true;
    else result.error="进程退出码 "+std::to_string((unsigned)exitCode);
    if(!result.ok&&!result.err.empty()){
        try{std::wstring e=dvplugin::clipWide(wide(result.err),160);for(auto&c:e)if(c<32)c=L' ';result.error+=" · "+utf8(e);}catch(...){}
    }
    return result;
}

// ------------------------------------------------------------------ seeding
void pluginSeedExamples(){
    try{
        fs::path packages=data/L"packages";fs::create_directories(packages);
        std::error_code ec;bool any=false;
        for(fs::directory_iterator it(packages,ec),end;it!=end;it.increment(ec)){if(it->is_directory(ec)&&fs::exists(it->path()/L"manifest.json",ec)){any=true;break;}}
        if(any)return;
        auto writeExample=[&](const std::wstring&id,const Json&manifest,const std::string&script){
            fs::path dir=packages/id;fs::create_directories(dir);
            atomicWrite(dir/L"manifest.json",manifest.dump()+"\n");
            // Windows PowerShell 5.1 reads scripts without a BOM as ANSI; the
            // official examples contain Chinese UI strings, so emit UTF-8 BOM.
            atomicWrite(dir/L"main.ps1",std::string("\xEF\xBB\xBF")+script);
        };
        {
            Json m=Json::Object{};m["schema"]=2;m["id"]="hash";m["name"]="哈希计算";m["version"]="0.1.0";m["apiVersion"]=2;m["author"]="DesktopVault";m["description"]="计算文本的 MD5 / SHA-1 / SHA-256，可复制结果";m["prefixes"]=Json::Array{};m["prefixes"].items().push_back("hash ");m["queryMode"]="required";m["timeoutMs"]=5000;m["enabled"]=true;
            Json entry=Json::Object{};entry["runtime"]="powershell";entry["script"]="main.ps1";m["entry"]=entry;Json caps=Json::Array{};caps.items().push_back("query");caps.items().push_back("action");m["capabilities"]=caps;
            Json settings=Json::Array{};Json up=Json::Object{};up["key"]="uppercase";up["type"]="boolean";up["label"]="十六进制大写输出";up["default"]=false;settings.items().push_back(up);
            Json contrib=Json::Object{};contrib["settings"]=settings;m["contributes"]=contrib;
            writeExample(L"hash",m,R"DVPS(
$ErrorActionPreference = 'Stop'
try {
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [Console]::InputEncoding = $utf8
  [Console]::OutputEncoding = $utf8
  $req = ([Console]::In.ReadToEnd()) | ConvertFrom-Json
  $term = [string]$req.query
  if ([string]::IsNullOrWhiteSpace($term)) { throw '请输入要计算哈希的文本' }
  $bytes = $utf8.GetBytes($term)
  $md5h = [System.Security.Cryptography.MD5]::Create()
  $sha1h = [System.Security.Cryptography.SHA1]::Create()
  $sha256h = [System.Security.Cryptography.SHA256]::Create()
  function Get-DvHex($algorithm) {
    $computed = $algorithm.ComputeHash($bytes)
    $sb = New-Object System.Text.StringBuilder
    foreach ($b in $computed) { [void]$sb.Append($b.ToString('x2')) }
    $s = $sb.ToString()
    if ($req.settings.uppercase -eq $true) { return $s.ToUpperInvariant() }
    return $s
  }
  $hMd5 = Get-DvHex $md5h
  $hSha1 = Get-DvHex $sha1h
  $hSha256 = Get-DvHex $sha256h
  if ([string]$req.method -eq 'action') {
    if ([string]$req.actionId -eq 'copySha256') { $value = $hSha256 }
    elseif ([string]$req.itemId -eq 'md5') { $value = $hMd5 }
    elseif ([string]$req.itemId -eq 'sha1') { $value = $hSha1 }
    else { $value = $hSha256 }
    @{ effect = @{ type = 'copy'; text = [string]$value } } | ConvertTo-Json -Depth 6 -Compress
    exit 0
  }
  $items = @(
    @{ id='md5'; title=$hMd5; subtitle='MD5 · Enter 复制'; score=100; preview=("文本：" + $term + "`nMD5：" + $hMd5); actions=@(@{id='default';label='复制 MD5'}, @{id='copySha256';label='复制 SHA-256'}) },
    @{ id='sha256'; title=$hSha256; subtitle='SHA-256 · Enter 复制'; score=90; preview=("文本：" + $term + "`nSHA-256：" + $hSha256); actions=@(@{id='default';label='复制 SHA-256'}) },
    @{ id='sha1'; title=$hSha1; subtitle='SHA-1 · Enter 复制'; score=80; preview=("文本：" + $term + "`nSHA-1：" + $hSha1); actions=@(@{id='default';label='复制 SHA-1'}) }
  )
  @{ items = $items } | ConvertTo-Json -Depth 8 -Compress
} catch {
  @{ error = @{ code = 'bad_request'; message = [string]$_.Exception.Message } } | ConvertTo-Json -Depth 4 -Compress
  exit 0
}
)DVPS");
        }
        {
            Json m=Json::Object{};m["schema"]=2;m["id"]="jsonfmt";m["name"]="JSON 格式化";m["version"]="0.1.0";m["apiVersion"]=2;m["author"]="DesktopVault";m["description"]="美化、压缩 JSON 并校验语法，一键复制结果";m["prefixes"]=Json::Array{};m["prefixes"].items().push_back("json ");m["prefixes"].items().push_back("fmt ");m["queryMode"]="required";m["timeoutMs"]=5000;m["enabled"]=true;
            Json entry=Json::Object{};entry["runtime"]="powershell";entry["script"]="main.ps1";m["entry"]=entry;Json caps=Json::Array{};caps.items().push_back("query");caps.items().push_back("action");m["capabilities"]=caps;
            writeExample(L"jsonfmt",m,R"DVPS(
$ErrorActionPreference = 'Stop'
try {
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [Console]::InputEncoding = $utf8
  [Console]::OutputEncoding = $utf8
  $req = ([Console]::In.ReadToEnd()) | ConvertFrom-Json
  $term = [string]$req.query
  if ([string]::IsNullOrWhiteSpace($term)) { throw '请输入 JSON 文本，例如：json {"a":1}' }
  try { $obj = ConvertFrom-Json -InputObject $term -ErrorAction Stop } catch { throw ('不是有效的 JSON：' + [string]$_.Exception.Message) }
  $pretty = [string](ConvertTo-Json -InputObject $obj -Depth 30)
  $compact = [string](ConvertTo-Json -InputObject $obj -Depth 30 -Compress)
  if ([string]$req.method -eq 'action') {
    if ([string]$req.itemId -eq 'compact' -or [string]$req.actionId -eq 'copyCompact') { $value = $compact } else { $value = $pretty }
    @{ effect = @{ type = 'copy'; text = [string]$value } } | ConvertTo-Json -Depth 6 -Compress
    exit 0
  }
  $items = @(
    @{ id='format'; title=("格式化 JSON（" + $compact.Length + " → " + $pretty.Length + " 字符）"); subtitle='Enter 复制美化后的 JSON · 右键可复制压缩版'; score=100; preview=$pretty; actions=@(@{id='default';label='复制格式化 JSON'}, @{id='copyCompact';label='复制压缩 JSON'}) },
    @{ id='compact'; title=("压缩为单行（" + $compact.Length + " 字符）"); subtitle='Enter 复制压缩后的 JSON'; score=90; preview=$compact; actions=@(@{id='default';label='复制压缩 JSON'}) }
  )
  @{ items = $items } | ConvertTo-Json -Depth 8 -Compress
} catch {
  @{ error = @{ code = 'bad_json'; message = [string]$_.Exception.Message } } | ConvertTo-Json -Depth 4 -Compress
  exit 0
}
)DVPS");
        }
        {
            Json m=Json::Object{};m["schema"]=2;m["id"]="b64";m["name"]="Base64 编解码";m["version"]="0.1.0";m["apiVersion"]=2;m["author"]="DesktopVault";m["description"]="把文本编码为 Base64；输入本身是 Base64 时同时给出解码结果";m["prefixes"]=Json::Array{};m["prefixes"].items().push_back("b64 ");m["prefixes"].items().push_back("base64 ");m["queryMode"]="required";m["timeoutMs"]=5000;m["enabled"]=true;
            Json entry=Json::Object{};entry["runtime"]="powershell";entry["script"]="main.ps1";m["entry"]=entry;Json caps=Json::Array{};caps.items().push_back("query");caps.items().push_back("action");m["capabilities"]=caps;
            writeExample(L"b64",m,R"DVPS(
$ErrorActionPreference = 'Stop'
try {
  $utf8 = New-Object System.Text.UTF8Encoding($false)
  [Console]::InputEncoding = $utf8
  [Console]::OutputEncoding = $utf8
  $req = ([Console]::In.ReadToEnd()) | ConvertFrom-Json
  $term = [string]$req.query
  if ([string]::IsNullOrEmpty($term)) { throw '请输入要编码或解码的文本' }
  $encoded = [Convert]::ToBase64String($utf8.GetBytes($term))
  $decoded = $null
  try {
    if (($term.Length % 4) -eq 0 -and $term -match '^[A-Za-z0-9+/]+={0,2}$') {
      $tmp = $utf8.GetString([Convert]::FromBase64String($term))
      if ($tmp.Length -gt 0 -and $tmp -notmatch "[\x00-\x08\x0e-\x1f]") { $decoded = $tmp }
    }
  } catch { $decoded = $null }
  if ([string]$req.method -eq 'action') {
    if ([string]$req.itemId -eq 'decode') { if ($null -eq $decoded) { throw '当前输入不是可解码的 UTF-8 Base64' }; $value = $decoded } else { $value = $encoded }
    @{ effect = @{ type = 'copy'; text = [string]$value } } | ConvertTo-Json -Depth 6 -Compress
    exit 0
  }
  $items = @(@{ id='encode'; title=$encoded; subtitle='Base64 编码 · Enter 复制'; score=100; preview=("原文：" + $term + "`nBase64：" + $encoded); actions=@(@{id='default';label='复制编码结果'}) })
  if ($null -ne $decoded) {
    $items += @{ id='decode'; title=$decoded; subtitle='Base64 解码 · Enter 复制'; score=95; preview=("Base64：" + $term + "`n解码：" + $decoded); actions=@(@{id='default';label='复制解码结果'}) }
  }
  @{ items = $items } | ConvertTo-Json -Depth 8 -Compress
} catch {
  @{ error = @{ code = 'bad_request'; message = [string]$_.Exception.Message } } | ConvertTo-Json -Depth 4 -Compress
  exit 0
}
)DVPS");
        }
        log("plugin examples seeded hash/jsonfmt/b64");
    }catch(const std::exception&e){log(std::string("plugin seeding: ")+e.what());}
}

// ------------------------------------------------------------------ discovery
void pluginRefresh(){
    pluginScanAt=now();pluginCatalog.clear();legacyPlugins.clear();pluginScanErrors.clear();
    std::error_code ec;fs::create_directories(data/L"packages",ec);fs::create_directories(data/L"plugin-data",ec);
    std::vector<fs::path> dirs;
    for(fs::directory_iterator it(data/L"packages",ec),end;it!=end;it.increment(ec)){std::error_code de;if(it->is_directory(de))dirs.push_back(it->path());}
    std::sort(dirs.begin(),dirs.end(),[](const fs::path&a,const fs::path&b){return lower(a.filename().wstring())<lower(b.filename().wstring());});
    std::set<std::string> ids;
    for(auto&dir:dirs){
        fs::path manifest=dir/L"manifest.json";std::error_code me;if(!fs::exists(manifest,me))continue;
        dvplugin::PluginInfo p;uint64_t mtime=0;
        try{mtime=(uint64_t)fs::last_write_time(manifest,me).time_since_epoch().count();}catch(...){}
        try{
            Json j=Json::parse(readFile(manifest));std::string err;
            if(!dvplugin::parseManifest(j,dir.wstring(),p,err)){p.valid=false;p.enabled=false;p.error=err;p.id=dir.filename().string();p.name=p.id;}
            else if(!ids.insert(p.id).second){p.valid=false;p.enabled=false;p.error="id 与其它插件冲突";}
            else{p.settingsFile=(data/L"plugin-data"/wide(p.id)/L"settings.json").wstring();}
        }catch(const std::exception&e){p.valid=false;p.enabled=false;p.error=e.what();p.id=dir.filename().string();p.name=p.id;}
        // parseManifest fills its own value object, so attach host-side fields afterwards.
        p.dir=dir.wstring();p.manifestPath=manifest.wstring();p.manifestMtime=mtime;
        if(!p.valid){for(auto&c:p.prefixes)p.conflict="";pluginScanErrors+=p.id+": "+p.error+"; ";}
        pluginCatalog.push_back(std::move(p));
    }
    std::sort(pluginCatalog.begin(),pluginCatalog.end(),[](const dvplugin::PluginInfo&a,const dvplugin::PluginInfo&b){return a.id<b.id;});
    std::map<std::string,std::string> claimed;
    for(auto&p:pluginCatalog){
        if(!p.valid||!p.enabled)continue;
        std::vector<std::string> low;bool conflict=false;
        for(auto&pre:p.prefixes){
            auto k=dvplugin::lowerAscii(dvplugin::trimAscii(pre));
            for(auto&prev:low)if(prev==k){conflict=true;break;}
            if(claimed.count(k)&&claimed[k]!=p.id){p.conflict="前缀 \""+pre+"\" 已被插件 "+claimed[k]+" 占用";conflict=true;break;}
            low.push_back(k);
        }
        if(conflict)continue; // the whole plugin is skipped, no partial claims
        for(auto&k:low)claimed[k]=p.id;
    }
    for(auto&p:pluginCatalog)if(!p.conflict.empty())pluginScanErrors+=p.id+": "+p.conflict+"; ";
    // Legacy v1 scripts: listed for management and kept working in legacy mode.
    fs::path legacyDir=data/L"plugins";
    for(fs::directory_iterator it(legacyDir,ec),end;it!=end;it.increment(ec)){
        if(it->path().extension()!=L".json")continue;
        try{
            Json j=Json::parse(readFile(it->path()));if(dvplugin::isNumber(j["schema"])&&(int)j["schema"].num(0)==2)continue;
            dvplugin::LegacyPlugin lp;lp.id=wide(j["id"].str(it->path().stem().string()));if(lp.id.empty())continue;
            lp.title=wide(j["title"].str(utf8(lp.id)));if(lp.title.empty())lp.title=lp.id;
            lp.description=wide(j["description"].str());lp.prefix=wide(j["prefix"].str());lp.enabled=j["enabled"].boolean(true);lp.file=it->path().wstring();
            legacyPlugins.push_back(std::move(lp));
        }catch(...){}
    }
    std::sort(legacyPlugins.begin(),legacyPlugins.end(),[](const dvplugin::LegacyPlugin&a,const dvplugin::LegacyPlugin&b){return lower(a.title)<lower(b.title);});
    std::string sig;
    for(auto&p:pluginCatalog)sig+=p.id+"|"+(p.enabled?"1":"0")+"|"+(p.valid?"1":"0")+"|"+std::to_string(p.manifestMtime)+"|"+p.error+"|"+p.conflict+";";
    for(auto&l:legacyPlugins)sig+=utf8(l.id)+"|"+(l.enabled?"1":"0")+";";
    if(sig!=pluginSignature){pluginSignature=sig;++pluginVersion;pluginPendingKey.clear();pluginPendingQuery.clear();pluginDue=0;}
    log("plugins scanned count="+std::to_string(pluginCatalog.size())+" valid="+std::to_string(std::count_if(pluginCatalog.begin(),pluginCatalog.end(),[](const dvplugin::PluginInfo&p){return p.valid;}))+" legacy="+std::to_string(legacyPlugins.size())+" errors="+std::to_string(pluginScanErrors.empty()?0:1));
}
void pluginInit(){
    pluginSeedExamples();
    try{reloadLocalExtensions(true);}catch(...){}
    pluginRefresh();
}
void pluginEnsureFresh(){if(!pluginScanAt||now()-pluginScanAt>2000)pluginRefresh();}
const dvplugin::PluginInfo* pluginFind(const std::string&id)const{for(auto&p:pluginCatalog)if(p.id==id)return &p;return nullptr;}
bool pluginRuntimeUsable(const dvplugin::PluginInfo&p)const{return p.valid&&p.enabled&&p.conflict.empty();}

// Resolve the enabled plugin owning `raw`'s prefix. First match wins.
const dvplugin::PluginInfo* pluginResolve(const std::wstring&raw,std::wstring&prefixOut,std::wstring&termOut,std::string*matchedPrefix=nullptr){
    for(auto&p:pluginCatalog){
        if(!pluginRuntimeUsable(p))continue;
        std::wstring pre,term;std::string m=dvplugin::matchedPrefix(p,raw,pre,term);if(m.empty())continue;
        if(term.empty()&&p.queryMode=="required")continue;
        prefixOut=pre;termOut=term;if(matchedPrefix)*matchedPrefix=m;return &p;
    }
    return nullptr;
}
const dvplugin::PluginInfo* pluginHintFor(const std::wstring&raw){
    auto low=dvplugin::lowerWide(dvplugin::trimWide(raw));if(low.empty())return nullptr;
    for(auto&p:pluginCatalog){
        if(!pluginRuntimeUsable(p)||p.queryMode!="required")continue;
        for(auto&pre:p.prefixes){try{if(low==dvplugin::lowerWide(dvplugin::trimWide(wide(pre))))return &p;}catch(...){}}
    }
    return nullptr;
}
std::wstring pluginKeyFor(const std::wstring&raw){
    std::wstring pre,term;const auto*p=pluginResolve(raw,pre,term);if(!p)return {};
    return wide(p->id)+L"\x1f"+raw+L"\x1f"+std::to_wstring(pluginVersion);
}

// ------------------------------------------------------------------ query scheduling
void schedulePluginQuery(const std::wstring&raw){
    std::wstring prefix,term;const auto*p=pluginResolve(raw,prefix,term);
    if(!p){pluginPendingKey.clear();pluginPendingQuery.clear();pluginDue=0;return;}
    auto key=std::wstring(wide(p->id))+L"\x1f"+raw+L"\x1f"+std::to_wstring(pluginVersion);
    if(key==pluginPendingKey||key==pluginRunningKey||key==pluginAppliedKey)return;
    pluginPendingKey=key;pluginPendingQuery=raw;pluginDue=now()+70;
}
void servicePluginQuery(uint64_t n){
    if(quitting||systemSuspended||pluginBusy||pluginPendingKey.empty()||n<pluginDue)return;
    if(pluginActionBusy)return; // one plugin interaction at a time keeps ordering predictable
    std::wstring raw=pluginPendingQuery,prefix,term;std::string matched;const auto*p=pluginResolve(raw,prefix,term,&matched);
    if(!p){pluginPendingKey.clear();return;}
    auto key=std::wstring(wide(p->id))+L"\x1f"+raw+L"\x1f"+std::to_wstring(pluginVersion);
    if(key!=pluginPendingKey)return;
    pluginPendingKey.clear();pluginPendingQuery.clear();pluginDue=0;
    dvplugin::PluginInfo info=*p;
    pluginRunningKey=key;pluginBusy=true;
    std::string requestId="q-"+std::to_string(++pluginQuerySerial);
    worker.add([this,info,key,raw,prefix,term,matched,requestId]{
        dvplugin::QueryOutcome outcome;outcome.pluginId=info.id;outcome.term=term;outcome.rawQuery=raw;outcome.prefix=prefix;
        Json settings=dvplugin::loadSettings(info);
        std::string request=dvplugin::queryRequest(info,term,raw,prefix,settings,requestId);
        PluginProcResult proc=runPluginProcess(info,request,info.timeoutMs);
        if(!proc.ok){outcome.ok=false;outcome.error=proc.error;}
        else{std::string perr;if(!dvplugin::parseQueryResponse(proc.out,outcome))outcome.error=outcome.error.empty()?perr:outcome.error;}
        post([this,key,outcome=std::move(outcome)]()mutable{
            pluginBusy=false;if(pluginRunningKey==key)pluginRunningKey.clear();
            ++pluginQueryCount;pluginLastError=outcome.ok?"":outcome.error;
            std::wstring current=pluginKeyFor(query);
            if(current==key){
                pluginAppliedKey=key;pluginOutcome=std::move(outcome);
                log("plugin query applied id="+pluginOutcome.pluginId+" ok="+(pluginOutcome.ok?"1":"0")+" items="+std::to_string(pluginOutcome.items.size())+(pluginOutcome.error.empty()?"":" error="+pluginOutcome.error));
            }else{
                log("plugin query discarded id="+outcome.pluginId+(outcome.error.empty()?"":" error="+outcome.error));
            }
            if(panel.h&&IsWindowVisible(panel.h)&&!launchpad)filter();else dump();
        });
    });
}

// ------------------------------------------------------------------ actions & effects
bool pluginResultByPath(const std::wstring&path,const dvplugin::ResultItem*&item,int&index,const dvplugin::PluginInfo*&plugin){
    item=nullptr;plugin=nullptr;index=-1;
    if(path.rfind(L"pitem:",0)!=0)return false;
    auto rest=path.substr(6);auto slash=rest.find(L'/');if(slash==std::wstring::npos)return false;
    std::string id;try{id=utf8(rest.substr(0,slash));}catch(...){return false;}
    if(id!=pluginOutcome.pluginId||!pluginOutcome.ok)return false;
    int idx=0;try{idx=std::stoi(rest.substr(slash+1));}catch(...){return false;}
    if(idx<0||idx>=(int)pluginOutcome.items.size())return false;
    index=idx;item=&pluginOutcome.items[(size_t)idx];plugin=pluginFind(id);return plugin!=nullptr;
}
void pluginCopyResult(const std::wstring&text,bool fallback){
    bool ok=inlinecmd::copyText(text);
    message(ok?(fallback?L"已复制插件结果："+cliphist::singleLine(text,90):L"已复制："+cliphist::singleLine(text,90)):(L"剪贴板被占用，未能复制插件结果"));
}
void pluginActivateResult(const std::wstring&path,const std::string&requestedAction={}){
    const dvplugin::ResultItem*item=nullptr;const dvplugin::PluginInfo*p=nullptr;int index=-1;
    if(!pluginResultByPath(path,item,index,p)){message(L"插件结果已更新，请重新查询");paint(panel);return;}
    if(pluginActionBusy){message(L"上一个插件动作尚未完成，请稍候");return;}
    if(!pluginRuntimeUsable(*p)){message(L"插件已停用或存在冲突："+wide(p->name));return;}
    dvplugin::ResultItem copy=*item;std::string actionId=requestedAction;
    if(actionId.empty()){
        if(copy.actions.empty()){pluginCopyResult(copy.title,true);return;}
        auto it=std::find_if(copy.actions.begin(),copy.actions.end(),[](const dvplugin::ResultAction&a){return a.id==L"default";});
        std::wstring chosen=(it!=copy.actions.end()?it->id:copy.actions.front().id);
        actionId=utf8(chosen);
    }
    std::wstring label=wide(actionId);for(auto&a:copy.actions)if(utf8(a.id)==actionId)label=a.label;
    dvplugin::PluginInfo info=*p;auto raw=pluginOutcome.rawQuery;auto term=pluginOutcome.term;auto prefixOut=pluginOutcome.prefix;
    std::string itemId=utf8(copy.id);std::string requestId="a-"+std::to_string(++pluginQuerySerial);pluginActionBusy=true;pluginLastAction=info.id+"."+itemId+"."+actionId+" ("+utf8(label)+")";
    worker.add([this,info,term,raw,prefixOut,itemId,actionId,requestId]{
        Json settings=dvplugin::loadSettings(info);
        std::string request=dvplugin::actionRequest(info,term,raw,prefixOut,itemId,actionId,settings,requestId);
        dvplugin::Effect effect;std::string error;PluginProcResult proc=runPluginProcess(info,request,10000);
        if(!proc.ok)error=proc.error;
        else if(!dvplugin::parseActionResponse(proc.out,effect,error)){/*error already set*/}
        post([this,effect=std::move(effect),error=std::move(error)]()mutable{
            pluginActionBusy=false;++pluginActionCount;
            if(!error.empty()){pluginLastError=error;message(L"插件动作失败："+dvplugin::clipWide(wide(error),120));paint(panel);dump();return;}
            pluginLastEffect=effect.type;pluginLastError.clear();
            try{
                if(effect.type=="copy"){pluginCopyResult(effect.text,false);}
                else if(effect.type=="openUrl"){launch(effect.url);hidePanel();}
                else if(effect.type=="openPath"){launch(effect.path);hidePanel();}
                else if(effect.type=="notify"){message(effect.message);}
                else if(effect.type=="setQuery"){query=effect.query;if(search)SetWindowTextW(search,query.c_str());filter();}
                else if(effect.type=="invokeAction"){pluginInvokeHostAction(effect.actionId,effect.args);}
            }catch(const std::exception&e){pluginLastError=e.what();message(L"插件动作执行失败："+wide(e.what()));}
            log("plugin effect type="+effect.type+" action="+pluginLastAction+" error="+pluginLastError);dump();
        });
    });
}

// Host action registry (P0 small built-in set, extended by later phases).
bool pluginInvokeHostAction(const std::string&id,const Json&args){
    if(id=="vault.refresh"){scan();return true;}
    if(id=="vault.open"){showPanel();return true;}
    if(id=="vault.close"){hidePanel();return true;}
    if(id=="theme.reload"){themeReloadAction();return true;}
    if(id=="theme.set"){std::string wanted=args["id"].str();if(wanted.empty()){message(L"theme.set 需要 args.id");return false;}return themeApply(wanted,true);}
    if(id=="organize.list"){organizeOpenManager();return true;}
    if(id=="organize.preview"){std::string rule=args["ruleId"].str();if(rule.empty()){message(L"organize.preview 需要 args.ruleId");return false;}organizeOpenManager();organizeStartPreview(rule);return true;}
    if(id=="organize.undo"){std::string op=args["opId"].str();organizeOpenManager();organizeStartUndo(op);return true;}
    message(L"未知的宿主动作："+wide(id));return false;
}
