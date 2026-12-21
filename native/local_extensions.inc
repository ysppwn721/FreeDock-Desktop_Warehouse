// Sprint 3: user-editable local snippets and script plugins.
// data/snippets.json  : {"snippets":[{"name":"...","text":"..."}]}
// data/plugins/*.json : {"id","title","prefix","description","runtime":"powershell|pwsh|cmd","script":"x.ps1","args":[...],"exe":"...","enabled":true}
// Relative script paths are resolved under data/plugins. Each invocation runs in
// the existing worker with a 5 second timeout; only stdout is captured (bounded).

void writeDefaultExtensionsIfMissing(){
    try{
        fs::create_directories(data/L"plugins");
        fs::path snippets=data/L"snippets.json";
        if(!fs::exists(snippets)){
            Json root=Json::Object{};Json arr=Json::Array{};
            Json d=Json::Object{};d["name"]=utf8(L"今日日期");d["text"]=utf8(L"今天是 {date}");arr.items().push_back(std::move(d));
            Json sig=Json::Object{};sig["name"]=utf8(L"签名");sig["text"]=utf8(L"—— 来自桌面仓库 DesktopVault");arr.items().push_back(std::move(sig));
            root["snippets"]=std::move(arr);atomicWrite(snippets,root.dump()+"\n");
        }
        fs::path pluginDir=data/L"plugins";std::error_code ec;bool empty=true;
        for(auto&it:fs::directory_iterator(pluginDir,ec)){if(it.path().extension()==L".json"){empty=false;break;}}
        if(empty){
            Json manifest=Json::Object{};
            manifest["id"]=utf8(L"upper");manifest["title"]=utf8(L"转大写 (upper)");manifest["prefix"]=utf8(L"upper ");manifest["description"]=utf8(L"把后续文字转为大写");
            manifest["runtime"]=utf8(L"powershell");manifest["script"]=utf8(L"upper.ps1");manifest["enabled"]=true;
            atomicWrite(pluginDir/L"upper.json",manifest.dump()+"\n");
            std::string script=
                "param([Parameter(ValueFromRemainingArguments=$true)][string[]]$Rest)\r\n"
                "$text = ($Rest -join ' ')\r\n"
                "try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch {}\r\n"
                "Write-Output $text.ToUpperInvariant()\r\n";
            atomicWrite(pluginDir/L"upper.ps1",script);
        }
    }catch(const std::exception&e){log(std::string("local extensions defaults: ")+e.what());}
}
void reloadLocalExtensions(bool force=false){
    if(!force&&localExtensionsAt&&now()-localExtensionsAt<4000)return;
    localExtensionsAt=now();localScripts.clear();textSnippets.clear();
    writeDefaultExtensionsIfMissing();
    std::error_code ec;
    try{
        fs::path snippets=data/L"snippets.json";
        if(fs::exists(snippets,ec)){
            Json j=Json::parse(readFile(snippets));
            const Json* arr=nullptr;if(j.array())arr=&j;else if(j.object()&&j.has("snippets"))arr=&j["snippets"];
            if(arr)for(auto&item:arr->items()){
                if(textSnippets.size()>=80)break;
                auto name=wide(item["name"].str());auto text=wide(item["text"].str());
                if(name.empty()||text.empty())continue;
                textSnippets.emplace_back(name,text);
            }
        }
        fs::path dir=data/L"plugins";
        for(auto&it:fs::directory_iterator(dir,ec)){
            if(it.path().extension()!=L".json")continue;
            try{
                Json j=Json::parse(readFile(it.path()));
                if(!j["enabled"].boolean(true))continue;
                LocalScriptInfo info;
                info.id=wide(j["id"].str(it.path().stem().string()));if(info.id.empty())continue;
                info.title=wide(j["title"].str(utf8(info.id)));if(info.title.empty())info.title=info.id;
                info.description=wide(j["description"].str());
                info.prefix=wide(j["prefix"].str());
                info.runtime=lower(wide(j["runtime"].str("powershell")));
                info.script=wide(j["script"].str());
                info.exe=wide(j["exe"].str());
                if(j.has("args"))for(auto&a:j["args"].items()){auto v=wide(a.str());if(v.find(L"{query}")!=std::wstring::npos)info.queryPlaceholder=true;info.args.push_back(std::move(v));}
                if(info.prefix.empty()||(info.script.empty()&&info.exe.empty()))continue;
                localScripts.push_back(std::move(info));
            }catch(...){}
        }
    }catch(const std::exception&e){log(std::string("local extensions load: ")+e.what());}
    log("local extensions loaded scripts="+std::to_string(localScripts.size())+" snippets="+std::to_string(textSnippets.size()));
}
void replaceAll(std::wstring&text,const std::wstring&from,const std::wstring&to){
    if(from.empty())return;size_t pos=0;while((pos=text.find(from,pos))!=std::wstring::npos){text.replace(pos,from.size(),to);pos+=to.size();}
}
std::wstring snippetClipboardText(){
    std::wstring out;if(!OpenClipboard(primary.dock.h))return out;
    if(HANDLE h=GetClipboardData(CF_UNICODETEXT)){
        size_t count=GlobalSize(h)/sizeof(wchar_t);const wchar_t*p=(const wchar_t*)GlobalLock(h);
        if(p){out.assign(p,count);while(!out.empty()&&out.back()==L'\0')out.pop_back();GlobalUnlock(h);}
    }
    CloseClipboard();return out;
}
void runTextSnippet(const std::wstring& indexText){
    int idx=0;try{idx=std::stoi(indexText);}catch(...){return;}
    if(idx<0||idx>=(int)textSnippets.size())return;
    auto text=textSnippets[(size_t)idx].second;
    SYSTEMTIME st={};GetLocalTime(&st);wchar_t date[32],time[32],datetime[64];
    swprintf_s(date,32,L"%04d-%02d-%02d",st.wYear,st.wMonth,st.wDay);swprintf_s(time,32,L"%02d:%02d",st.wHour,st.wMinute);
    swprintf_s(datetime,64,L"%04d-%02d-%02d %02d:%02d",st.wYear,st.wMonth,st.wDay,st.wHour,st.wMinute);
    if(text.find(L"{clipboard}")!=std::wstring::npos){auto clip=snippetClipboardText();replaceAll(text,L"{clipboard}",clip);}
    replaceAll(text,L"{date}",date);replaceAll(text,L"{time}",time);replaceAll(text,L"{datetime}",datetime);
    bool copied=inlinecmd::copyText(text);
    message(copied?L"片段已复制："+textSnippets[(size_t)idx].first:L"剪贴板被占用，未能复制片段");paint(panel);
}
void runLocalScript(const std::wstring& payload){
    auto bar=payload.find(L'|');std::wstring id=bar==std::wstring::npos?payload:payload.substr(0,bar),query=bar==std::wstring::npos?L"":payload.substr(bar+1);
    auto found=std::find_if(localScripts.begin(),localScripts.end(),[&](const LocalScriptInfo&s){return s.id==id;});
    if(found==localScripts.end()){message(L"脚本插件不存在或已停用："+id);paint(panel);return;}
    LocalScriptInfo info=*found;
    std::wstring command;
    try{
        if(info.runtime==L"powershell"||info.runtime==L"pwsh"){
            fs::path script=fs::path(info.script).is_absolute()?fs::path(info.script):data/L"plugins"/info.script;
            if(!fs::exists(script))throw std::runtime_error("找不到脚本文件");
            std::error_code ec;auto absolute=fs::absolute(script,ec).wstring();
            command=quote(info.runtime==L"pwsh"?L"pwsh.exe":L"powershell.exe")+L" -NoProfile -ExecutionPolicy Bypass -File "+quote(absolute)+L" "+quote(query);
        }else if(info.runtime==L"cmd"||info.runtime==L"batch"){
            fs::path script=fs::path(info.script).is_absolute()?fs::path(info.script):data/L"plugins"/info.script;
            if(!fs::exists(script))throw std::runtime_error("找不到脚本文件");
            std::error_code ec;auto absolute=fs::absolute(script,ec).wstring();
            command=L"cmd.exe /D /C call "+quote(absolute)+L" "+quote(query);
        }else{
            if(info.exe.empty())throw std::runtime_error("缺少可执行文件");
            command=quote(info.exe);
            for(auto arg:info.args){replaceAll(arg,L"{query}",query);command+=L" "+quote(arg);}
            if(!info.queryPlaceholder)command+=L" "+quote(query);
        }
    }catch(const std::exception&e){message(L"无法运行脚本插件 "+info.title+L"："+wide(e.what()));paint(panel);return;}
    message(L"正在运行脚本："+info.title);paint(panel);
    worker.add([this,info,query,command]{
        std::wstring output;bool ok=captureProcess(command,output,5000);
        post([this,info,ok,output=std::move(output)]()mutable{
            while(!output.empty()&&(output.back()==L'\r'||output.back()==L'\n'||output.back()==L' '))output.pop_back();
            if(output.size()>12000)output.resize(12000);
            if(!ok){message(L"脚本执行失败或超时："+info.title);}
            else if(output.empty()){message(L"脚本执行完成（没有输出）："+info.title);}
            else{bool copied=inlinecmd::copyText(output);message((copied?L"脚本输出已复制：":L"脚本输出：")+cliphist::singleLine(output,120));}
            paint(panel);
        });
    });
}
void dumpLocalExtensions(Json&j){
    j["localScriptsCount"]=(int)localScripts.size();j["textSnippetsCount"]=(int)textSnippets.size();
}
