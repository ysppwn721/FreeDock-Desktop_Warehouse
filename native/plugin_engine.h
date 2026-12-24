#pragma once
// DesktopVault Plugin Engine 2.0 — pure data model, manifest validation,
// request/response parsing and protocol self-tests. Process execution and UI
// live in plugin_runtime.inc; nothing here touches the UI or spawns processes.
#include "core.h"
#include <cmath>
#include <set>

namespace dvplugin {

inline std::string trimAscii(std::string s){
    size_t a=0,b=s.size();while(a<b&&(s[a]==' '||s[a]=='\t'||s[a]=='\r'||s[a]=='\n'))++a;while(b>a&&(s[b-1]==' '||s[b-1]=='\t'||s[b-1]=='\r'||s[b-1]=='\n'))--b;return s.substr(a,b-a);
}
inline std::string lowerAscii(std::string s){for(char&c:s)if(c>='A'&&c<='Z')c=(char)(c-'A'+'a');return s;}
inline std::wstring trimWide(std::wstring s){size_t a=0,b=s.size();while(a<b&&iswspace(s[a]))++a;while(b>a&&iswspace(s[b-1]))--b;return s.substr(a,b-a);}
inline std::wstring lowerWide(std::wstring s){for(auto&c:s)c=(wchar_t)towlower(c);return s;}
inline std::wstring clipWide(std::wstring s,size_t max){if(s.size()>max)s.resize(max);return s;}

inline bool validId(const std::string&id){
    if(id.empty()||id.size()>48)return false;
    for(unsigned char c:id)if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='-'||c=='_'))return false;
    return true;
}
inline bool isString(const Json&j){return std::holds_alternative<std::string>(j.v);}
inline bool isNumber(const Json&j){return std::holds_alternative<double>(j.v);}
inline bool isBool(const Json&j){return std::holds_alternative<bool>(j.v);}
inline bool isObject(const Json&j){return std::holds_alternative<Json::Object>(j.v);}

// Relative entry paths must stay inside the package directory. No drive
// letters, UNC prefixes or parent components are accepted.
inline bool safeRelativeEntry(const std::string&rel){
    if(rel.empty()||rel.size()>240||rel.find('\0')!=std::string::npos)return false;
    if(rel[0]=='/'||rel[0]=='\\'||rel.find(':')!=std::string::npos)return false;
    size_t start=0;
    while(start<=rel.size()){
        size_t end=rel.find_first_of("/\\",start);if(end==std::string::npos)end=rel.size();
        std::string part=rel.substr(start,end-start);
        if(part.empty()||part=="."||part=="..")return false;
        if(end==rel.size())break;start=end+1;
    }
    return true;
}

struct EntrySpec { std::string runtime,script,exe; std::vector<std::string> args; };
struct SettingSpec { std::string key,type,label; std::vector<std::string> options; Json def=Json(""); };
struct ActionSpec { std::string id,title,input; };
struct PluginInfo {
    int schema=0,apiVersion=0,timeoutMs=3000;
    std::string id,name,version,author,description,icon;
    std::vector<std::string> prefixes;std::string queryMode="required";
    bool enabled=false,valid=false;
    EntrySpec entry;std::vector<ActionSpec> actions;std::vector<SettingSpec> settings;
    std::string capabilities= "";
    std::string error,conflict;std::wstring manifestPath,dir,settingsFile;
    uint64_t manifestMtime=0,dataDirMtime=0;
};
struct LegacyPlugin { std::wstring id,title,description,prefix,file;bool enabled=false; };
struct ResultAction { std::wstring id,label; };
struct ResultItem { std::wstring id,title,subtitle,preview;double score=0;std::vector<ResultAction> actions; };
struct QueryOutcome { std::string pluginId;std::wstring term,rawQuery,prefix;bool ok=false;std::string error;std::vector<ResultItem> items; };
struct Effect { std::string type;std::wstring text,url,path,message,query;std::string actionId;Json args=Json::Object{}; };

inline bool parseManifest(const Json&j,const std::wstring&dir,PluginInfo&out,std::string&err){
    PluginInfo p;p.dir=dir;
    try{
        if(!j.object()){err="清单顶层需为 JSON 对象";return false;}
        if(!isNumber(j["schema"])||(int)j["schema"].num(0)!=2){err="schema 需为 2";return false;}
        p.schema=2;p.id=j["id"].str();if(!validId(p.id)){err="id 需为 1–48 个字母、数字、- 或 _";return false;}
        p.name=trimAscii(j["name"].str());if(p.name.empty()||p.name.size()>80){err="name 需为 1–80 字节";return false;}
        if(!isNumber(j["apiVersion"])||(int)j["apiVersion"].num(0)!=2){err="apiVersion 需为 2";return false;}
        p.apiVersion=2;
        if(j.has("version")){if(!isString(j["version"])){err="version 需为字符串";return false;}p.version=j["version"].str();}if(p.version.empty())p.version="0.0.0";
        if(j.has("author")){if(!isString(j["author"])){err="author 需为字符串";return false;}p.author=j["author"].str();}
        if(j.has("description")){if(!isString(j["description"])){err="description 需为字符串";return false;}p.description=j["description"].str();}
        if(j.has("icon")&&isString(j["icon"]))p.icon=j["icon"].str();
        if(!j.has("entry")||!j["entry"].object()){err="缺少 entry 对象";return false;}
        const Json&e=j["entry"];
        p.entry.runtime=lowerAscii(e["runtime"].str());if(p.entry.runtime.empty())p.entry.runtime="powershell";
        if(p.entry.runtime=="batch")p.entry.runtime="cmd";
        if(p.entry.runtime!="powershell"&&p.entry.runtime!="pwsh"&&p.entry.runtime!="cmd"&&p.entry.runtime!="exe"){err="entry.runtime 仅支持 powershell / pwsh / cmd / exe";return false;}
        if(p.entry.runtime=="exe"){
            p.entry.exe=e["exe"].str();if(!safeRelativeEntry(p.entry.exe)){err="entry.exe 需为插件目录内的相对路径（不含 .. 或盘符）";return false;}
        }else{
            p.entry.script=e["script"].str();if(!safeRelativeEntry(p.entry.script)){err="entry.script 需为插件目录内的相对路径（不含 .. 或盘符）";return false;}
        }
        if(e.has("args")){
            if(!e["args"].array()){err="entry.args 需为字符串数组";return false;}
            for(auto&a:e["args"].items()){if(!isString(a)){err="entry.args 需为字符串数组";return false;}if(p.entry.args.size()>=24){err="entry.args 最多 24 项";return false;}p.entry.args.push_back(a.str());}
        }
        if(j.has("prefixes")){
            if(!j["prefixes"].array()){err="prefixes 需为字符串数组";return false;}
            for(auto&x:j["prefixes"].items()){
                if(!isString(x)){err="prefixes 需为字符串数组";return false;}
                auto s=x.str();if(trimAscii(s).empty()||s.size()>40){err="prefix 长度需在 1–40 字节";return false;}
                if(std::find(p.prefixes.begin(),p.prefixes.end(),s)!=p.prefixes.end())continue;
                if(p.prefixes.size()>=8){err="prefixes 最多 8 项";return false;}p.prefixes.push_back(s);
            }
        }
        if(j.has("queryMode")){if(!isString(j["queryMode"])){err="queryMode 需为字符串";return false;}auto m=lowerAscii(j["queryMode"].str());if(m!="required"&&m!="optional"){err="queryMode 仅支持 required 或 optional";return false;}p.queryMode=m;}
        if(j.has("timeoutMs")){if(!isNumber(j["timeoutMs"])){err="timeoutMs 需为数字";return false;}p.timeoutMs=(int)std::clamp(j["timeoutMs"].num(3000.0),500.0,10000.0);}
        if(j.has("enabled")){if(!isBool(j["enabled"])){err="enabled 需为布尔值";return false;}p.enabled=j["enabled"].boolean();}
        if(j.has("capabilities")){if(!j["capabilities"].array()){err="capabilities 需为字符串数组";return false;}for(auto&c:j["capabilities"].items())if(isString(c))p.capabilities+=c.str()+" ";}
        if(j.has("contributes")){
            const Json&c=j["contributes"];if(!c.object()){err="contributes 需为对象";return false;}
            if(c.has("settings")){
                if(!c["settings"].array()){err="contributes.settings 需为数组";return false;}
                std::set<std::string> keys;
                for(auto&s:c["settings"].items()){
                    if(!s.object()){err="settings 项需为对象";return false;}
                    SettingSpec sp;sp.key=s["key"].str();sp.type=lowerAscii(s["type"].str());sp.label=s["label"].str();
                    if(sp.key.empty()||sp.key.size()>48||!keys.insert(sp.key).second){err="settings.key 缺失或重复";return false;}
                    if(sp.type!="boolean"&&sp.type!="text"&&sp.type!="select"&&sp.type!="number"&&sp.type!="password"&&sp.type!="path"&&sp.type!="file"){err="settings.type 不受支持："+sp.type;return false;}
                    if(sp.label.empty())sp.label=sp.key;
                    if(sp.type=="boolean")sp.def=Json(false);
                    else if(sp.type=="number")sp.def=Json(0.0);
                    else sp.def=Json(std::string(""));
                    if(s.has("options")){if(!s["options"].array()){err="settings.options 需为数组";return false;}for(auto&o:s["options"].items())if(isString(o))sp.options.push_back(o.str());}
                    if(s.has("default")){
                        const Json&d=s["default"];
                        if(sp.type=="boolean"&&isBool(d))sp.def=d;
                        else if(sp.type=="number"&&isNumber(d))sp.def=d;
                        else if(sp.type!="boolean"&&sp.type!="number"&&isString(d))sp.def=d;
                        else{err="settings.default 类型与 settings.type 不一致";return false;}
                    }
                    p.settings.push_back(std::move(sp));if(p.settings.size()>=32){err="contributes.settings 最多 32 项";return false;}
                }
            }
            if(c.has("actions")){
                if(!c["actions"].array()){err="contributes.actions 需为数组";return false;}
                for(auto&a:c["actions"].items()){
                    if(!a.object()){err="actions 项需为对象";return false;}
                    ActionSpec as;as.id=a["id"].str();as.title=a["title"].str();as.input=a["input"].str("text");
                    if(as.id.empty()||!validId(as.id)){err="actions.id 需为有效标识";return false;}
                    p.actions.push_back(std::move(as));
                }
            }
        }
        p.valid=true;out=p;return true;
    }catch(const std::exception&e){err=std::string("清单字段类型错误：")+e.what();return false;}
}

inline std::string matchedPrefix(const PluginInfo&p,const std::wstring&raw,std::wstring&prefixOut,std::wstring&term){
    auto original=trimWide(raw);auto low=lowerWide(original);
    if(low.empty())return {};
    for(auto&pre_ascii:p.prefixes){
        std::wstring pre;try{pre=wide(pre_ascii);}catch(...){continue;}
        if(pre.empty())continue;auto preLow=lowerWide(pre);
        if(low.rfind(preLow,0)==0){prefixOut=pre;term=trimWide(original.substr(pre.size()));return pre_ascii;}
    }
    return {};
}

// Merge on-disk settings over manifest defaults; type mismatches are ignored.
inline Json mergeSettings(const PluginInfo&p,const Json&file){
    Json out=Json::Object{};
    for(auto&s:p.settings){
        out[s.key]=s.def;
        if(file.object()&&file.has(s.key)){
            const Json&v=file[s.key];
            if(isBool(v)&&s.type=="boolean")out[s.key]=v;
            else if(isNumber(v)&&s.type=="number")out[s.key]=v;
            else if(isString(v)&&s.type!="boolean"&&s.type!="number")out[s.key]=v;
        }
    }
    return out;
}
inline Json loadSettings(const PluginInfo&p){
    Json file=Json::Object{};
    try{if(!p.settingsFile.empty()&&fs::exists(p.settingsFile))file=Json::parse(readFile(p.settingsFile));}catch(...){file=Json::Object{};}
    return mergeSettings(p,file);
}
inline std::string queryRequest(const PluginInfo&p,const std::wstring&term,const std::wstring&raw,const std::wstring&prefix,const Json&settings,const std::string&requestId){
    Json j=Json::Object{};j["apiVersion"]=2;j["method"]="query";j["requestId"]=requestId;j["prefix"]=utf8(prefix);j["query"]=utf8(term);j["rawQuery"]=utf8(raw);j["settings"]=settings;
    Json ctx=Json::Object{};ctx["surface"]="search";j["context"]=ctx;return j.dump();
}
inline std::string actionRequest(const PluginInfo&p,const std::wstring&term,const std::wstring&raw,const std::wstring&prefix,const std::string&itemId,const std::string&actionId,const Json&settings,const std::string&requestId){
    Json j=Json::Object{};j["apiVersion"]=2;j["method"]="action";j["requestId"]=requestId;j["prefix"]=utf8(prefix);j["query"]=utf8(term);j["rawQuery"]=utf8(raw);j["itemId"]=itemId;j["actionId"]=actionId;j["settings"]=settings;
    Json ctx=Json::Object{};ctx["surface"]="search";j["context"]=ctx;return j.dump();
}

inline bool parseQueryResponse(const std::string&raw,QueryOutcome&out){
    out.ok=false;out.items.clear();out.error.clear();
    try{
        Json j;
        try{j=Json::parse(raw);}catch(...){out.error="插件返回的不是有效 JSON";return false;}
        if(!j.object()){out.error="插件响应需为 JSON 对象";return false;}
        if(j.has("error")){
            if(j["error"].object())out.error=j["error"]["message"].str("插件报告错误");
            else if(isString(j["error"]))out.error=j["error"].str();
            else out.error="插件报告了未知错误";
            try{auto w=clipWide(wide(out.error),240);out.error=utf8(w);}catch(...){out.error="插件报告错误";}
            if(out.error.empty())out.error="插件报告错误";return false;
        }
        if(!j.has("items")||!j["items"].array()){out.error="插件响应缺少 items 数组";return false;}
        int idx=0;
        for(auto&it:j["items"].items()){
            if(out.items.size()>=50)break;
            if(!it.object()){out.error="items["+std::to_string(idx)+"] 需为对象";out.items.clear();return false;}
            ResultItem r;
            std::string title=it["title"].str();if(trimAscii(title).empty()){++idx;continue;}
            try{r.title=clipWide(wide(title),200);r.subtitle=clipWide(wide(it["subtitle"].str()),300);r.preview=clipWide(wide(it["preview"].str()),6000);r.id=clipWide(wide(it["id"].str("r"+std::to_string(idx))),64);}catch(...){out.error="结果文本不是有效 UTF-8";out.items.clear();return false;}
            if(r.id.empty())r.id=L"r"+std::to_wstring(idx);
            if(isNumber(it["score"])){double sc=it["score"].num(0);if(std::isfinite(sc))r.score=sc;}
            if(it.has("actions")&&it["actions"].array()){
                for(auto&a:it["actions"].items()){
                    if(!a.object())continue;std::wstring aid,label;
                    try{aid=clipWide(wide(a["id"].str()),64);label=clipWide(wide(a["label"].str()),80);}catch(...){continue;}
                    if(aid.empty())continue;if(label.empty())label=aid;
                    if(std::find_if(r.actions.begin(),r.actions.end(),[&](const ResultAction&x){return x.id==aid;})!=r.actions.end())continue;
                    r.actions.push_back({aid,label});if(r.actions.size()>=8)break;
                }
            }
            out.items.push_back(std::move(r));++idx;
        }
        std::stable_sort(out.items.begin(),out.items.end(),[](const ResultItem&a,const ResultItem&b){return a.score>b.score;});
        out.ok=true;return true;
    }catch(const std::exception&e){out.error=std::string("解析插件响应失败：")+e.what();out.items.clear();return false;}
}

inline bool parseActionResponse(const std::string&raw,Effect&effect,std::string&err){
    try{
        Json j;
        try{j=Json::parse(raw);}catch(...){err="插件返回的不是有效 JSON";return false;}
        if(!j.object()){err="动作响应需为 JSON 对象";return false;}
        if(j.has("error")){err=j["error"].object()?j["error"]["message"].str("插件动作失败"):j["error"].str("插件动作失败");if(err.empty())err="插件动作失败";return false;}
        if(!j.has("effect")||!j["effect"].object()){err="动作响应缺少 effect 对象";return false;}
        const Json&e=j["effect"];effect=Effect{};effect.type=e["type"].str();
        std::string type=effect.type;
        auto str=[&](const char*k){return e[k].str();};
        if(type=="copy"){auto s=str("text");if(s.empty()&&!e.has("text")){err="copy 效果缺少 text";return false;}effect.text=wide(s);if(effect.text.size()>600000){err="复制内容超过 600000 字符上限";return false;}}
        else if(type=="openUrl"){effect.url=wide(str("url"));auto u=lowerAscii(str("url"));if(u.rfind("http://",0)!=0&&u.rfind("https://",0)!=0){err="openUrl 仅支持 http/https 链接";return false;}if(effect.url.size()>4000){err="链接过长";return false;}}
        else if(type=="openPath"){effect.path=wide(str("path"));if(effect.path.empty()){err="openPath 缺少 path";return false;}}
        else if(type=="notify"){effect.message=wide(str("message"));if(effect.message.empty()){err="notify 缺少 message";return false;}effect.message=clipWide(effect.message,400);}
        else if(type=="setQuery"){effect.query=wide(str("query"));if(effect.query.size()>500){err="setQuery 内容过长";return false;}}
        else if(type=="invokeAction"){effect.actionId=str("actionId");if(effect.actionId.empty()){err="invokeAction 缺少 actionId";return false;}if(e.has("args")&&e["args"].object())effect.args=e["args"];}
        else{err="不支持的 effect.type："+type;return false;}
        return true;
    }catch(const std::exception&ex){err=std::string("解析动作响应失败：")+ex.what();return false;}
}

template<class Test> inline void selfTest(Test&&test){
    Json good=Json::parse("{\"schema\":2,\"id\":\"demo\",\"name\":\"Demo\",\"version\":\"0.1.0\",\"apiVersion\":2,\"author\":\"Tester\",\"description\":\"test\",\"entry\":{\"runtime\":\"powershell\",\"script\":\"main.ps1\"},\"prefixes\":[\"demo \",\"dm \"],\"queryMode\":\"required\",\"timeoutMs\":3000,\"enabled\":true,\"capabilities\":[\"query\",\"action\"],\"contributes\":{\"settings\":[{\"key\":\"upper\",\"type\":\"boolean\",\"label\":\"Upper\",\"default\":false},{\"key\":\"mode\",\"type\":\"select\",\"options\":[\"a\",\"b\"],\"default\":\"a\"}],\"actions\":[{\"id\":\"run\",\"title\":\"Run\",\"input\":\"text\"}]}}");
    PluginInfo p;std::string err;test(parseManifest(good,L"X:\\data\\packages\\demo",p,err));test(p.valid&&p.id=="demo"&&p.prefixes.size()==2&&p.enabled&&p.settings.size()==2&&p.actions.size()==1&&p.timeoutMs==3000);
    test(validId("hash")&&validId("my-plugin_2")&&!validId("bad id")&&!validId("")&&!validId("a/b"));
    test(safeRelativeEntry("main.ps1")&&safeRelativeEntry("bin\\app.exe")&&!safeRelativeEntry("../x.ps1")&&!safeRelativeEntry("C:\\x.ps1")&&!safeRelativeEntry("/x.sh")&&!safeRelativeEntry("a/../../b")&&!safeRelativeEntry(""));
    auto bad=[&](const char*s){PluginInfo tmp;std::string e2;return !parseManifest(Json::parse(s),L"X",tmp,e2)&&!e2.empty();};
    test(bad("[]"));test(bad("{\"schema\":1,\"id\":\"x\",\"name\":\"x\",\"apiVersion\":2,\"entry\":{\"script\":\"a.ps1\"},\"prefixes\":[\"x \"]}"));
    test(bad("{\"schema\":2,\"id\":\"bad id\",\"name\":\"x\",\"apiVersion\":2,\"entry\":{\"script\":\"a.ps1\"},\"prefixes\":[\"x \"]}"));
    test(bad("{\"schema\":2,\"id\":\"x\",\"name\":\"x\",\"apiVersion\":2,\"entry\":{\"runtime\":\"ruby\",\"script\":\"a.rb\"},\"prefixes\":[\"x \"]}"));
    test(bad("{\"schema\":2,\"id\":\"x\",\"name\":\"x\",\"apiVersion\":2,\"entry\":{\"script\":\"../evil.ps1\"},\"prefixes\":[\"x \"]}"));
    test(bad("{\"schema\":2,\"id\":\"x\",\"name\":\"x\",\"apiVersion\":2,\"entry\":{\"script\":\"a.ps1\"},\"prefixes\":[\"\"]}"));
    test(bad("{\"schema\":2,\"id\":\"x\",\"name\":\"x\",\"apiVersion\":2,\"timeoutMs\":\"fast\",\"entry\":{\"script\":\"a.ps1\"},\"prefixes\":[\"x \"]}"));
    test(bad("{\"schema\":2,\"id\":\"x\",\"name\":\"x\",\"apiVersion\":2,\"enabled\":1,\"entry\":{\"script\":\"a.ps1\"},\"prefixes\":[\"x \"]}"));
    // Minimal manifests without prefixes stay valid but never match a query.
    PluginInfo noPre;test(parseManifest(Json::parse("{\"schema\":2,\"id\":\"nopre\",\"name\":\"NoPrefix\",\"apiVersion\":2,\"entry\":{\"script\":\"a.ps1\"}}"),L"X",noPre,err)&&!noPre.enabled);
    test(p.timeoutMs==3000);PluginInfo clamp;Json cj=good;cj["timeoutMs"]=99999.0;test(parseManifest(cj,L"X",clamp,err)&&clamp.timeoutMs==10000);
    std::wstring pre,term;test(matchedPrefix(p,L"DEMO Hello World",pre,term)=="demo "&&pre==L"demo "&&term==L"Hello World");test(matchedPrefix(p,L"dm  abc ",pre,term)=="dm "&&term==L"abc");
    test(matchedPrefix(p,L"demon x",pre,term).empty());test(matchedPrefix(p,L"",pre,term).empty());
    Json file=Json::parse("{\"upper\":true,\"mode\":\"b\"}");Json merged=mergeSettings(p,file);test(merged["upper"].boolean()&&merged["mode"].str()=="b");
    Json badFile=Json::parse("{\"upper\":\"yes\",\"mode\":3}");Json fallback=mergeSettings(p,badFile);test(!fallback["upper"].boolean()&&fallback["mode"].str()=="a");
    auto req=queryRequest(p,L"hello",L"demo hello",L"demo ",merged,"q-1");Json rq=Json::parse(req);test(rq["apiVersion"].num()==2&&rq["method"].str()=="query"&&rq["query"].str()=="hello"&&rq["rawQuery"].str()=="demo hello"&&rq["requestId"].str()=="q-1"&&rq["settings"]["upper"].boolean());
    auto areq=actionRequest(p,L"hello",L"demo hello",L"demo ","r0","copy",merged,"a-2");Json aq=Json::parse(areq);test(aq["method"].str()=="action"&&aq["itemId"].str()=="r0"&&aq["actionId"].str()=="copy");
    QueryOutcome out;test(parseQueryResponse("{\"items\":[{\"id\":\"low\",\"title\":\"Low\",\"subtitle\":\"s\",\"score\":1,\"actions\":[{\"id\":\"default\",\"label\":\"Copy\"}]},{\"id\":\"high\",\"title\":\"High\",\"score\":9,\"preview\":\"pv\"}]}",out)&&out.ok&&out.items.size()==2&&out.items[0].id==L"high"&&out.items[1].actions.size()==1&&out.items[1].actions[0].label==L"Copy"&&out.items[0].preview==L"pv");
    test(parseQueryResponse("{\"items\":[]}",out)&&out.ok&&out.items.empty());
    test(!parseQueryResponse("not json",out)&&!out.error.empty());test(!parseQueryResponse("[]",out));test(!parseQueryResponse("{\"items\":{}}",out));test(!parseQueryResponse("{\"error\":{\"code\":\"bad\",\"message\":\"broken\"}}",out)&&out.error=="broken");
    test(!parseQueryResponse("{\"items\":[{\"title\":\"x\",\"score\":\"high\"},\"bad\"]}",out));
    std::string raw;
    for(int i=0;i<60;++i)raw+=(i?std::string(","):std::string(""))+"{\"title\":\"T"+std::to_string(i)+"\"}";raw="{\"items\":["+raw+"]}";test(parseQueryResponse(raw,out)&&out.ok&&out.items.size()==50);
    Effect fx;std::string ferr;
    test(parseActionResponse("{\"effect\":{\"type\":\"copy\",\"text\":\"hello\"}}",fx,ferr)&&fx.type=="copy"&&fx.text==L"hello");test(parseActionResponse("{\"effect\":{\"type\":\"openUrl\",\"url\":\"https://example.com/a\"}}",fx,ferr)&&fx.url==L"https://example.com/a");
    test(parseActionResponse("{\"effect\":{\"type\":\"openPath\",\"path\":\"C:\\\\temp\\\\a.txt\"}}",fx,ferr)&&fx.path==L"C:\\temp\\a.txt");test(parseActionResponse("{\"effect\":{\"type\":\"notify\",\"message\":\"done\"}}",fx,ferr)&&fx.message==L"done");
    test(parseActionResponse("{\"effect\":{\"type\":\"setQuery\",\"query\":\"demo world\"}}",fx,ferr)&&fx.query==L"demo world");test(parseActionResponse("{\"effect\":{\"type\":\"invokeAction\",\"actionId\":\"vault.refresh\"}}",fx,ferr)&&fx.actionId=="vault.refresh");
    test(!parseActionResponse("{\"effect\":{\"type\":\"openUrl\",\"url\":\"file:///c:/windows/win.ini\"}}",fx,ferr)&&!ferr.empty());test(!parseActionResponse("{\"effect\":{\"type\":\"runShell\",\"cmd\":\"whoami\"}}",fx,ferr));test(!parseActionResponse("{\"effect\":{\"type\":\"copy\"}}",fx,ferr));test(!parseActionResponse("{\"error\":{\"message\":\"nope\"}}",fx,ferr)&&ferr=="nope");
}
} // namespace dvplugin
