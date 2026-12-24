#pragma once
// DesktopVault Organize Engine (Rule Organizer v1) — pure data model, rule
// parsing/validation, filename matching, path/name template rendering and
// deterministic preview/undo protocol tests. Filesystem execution lives in
// organize.inc; confirmation UI lives in organize_ui.inc.
#include "core.h"
#include <regex>
#include <ctime>

namespace dvorganize {

inline bool isStr(const Json&j){return std::holds_alternative<std::string>(j.v);}
inline bool isNum(const Json&j){return std::holds_alternative<double>(j.v);}
inline bool isBool(const Json&j){return std::holds_alternative<bool>(j.v);}
inline bool validId(const std::string&id){if(id.empty()||id.size()>48)return false;for(unsigned char c:id)if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='-'||c=='_'))return false;return true;}

struct Rule {
    int schema=1;
    std::string id,name,description,actionType="move",onConflict="skip";
    bool enabled=true,recursive=false,valid=false;
    std::vector<std::wstring> scope;
    std::vector<std::wstring> ext;
    std::wstring nameRegex,globPattern,target,dirTemplate,nameTemplate;
    bool hasNameRegex=false,hasGlob=false;
    double minSize=-1,maxSize=-1;
    int olderThanDays=-1,newerThanDays=-1;
    std::wstring file;std::string error;
};
struct PlanItem { std::wstring from,to,status;bool skipped=false; };
struct Plan {
    std::string ruleId,ruleName;std::wstring onConflict=L"skip";std::wstring targetTemplate,nameTemplate;
    std::vector<PlanItem> items;int planned=0,skipped=0;bool ok=false;std::wstring error;uint64_t createdAt=0;
    int okCount()const{int n=0;for(auto&i:items)if(!i.skipped&&i.status==L"待执行")++n;return n;}
};
struct RecentOp {
    bool valid=false;std::string opId,ruleId;std::wstring ruleName,timeText,logPath;
    int ok=0,skipped=0,failed=0,pending=0,undone=0;std::wstring statusText;
};

inline std::string lowerAscii(std::string s){for(char&c:s)if(c>='A'&&c<='Z')c=(char)(c-'A'+'a');return s;}
inline std::string trimAscii(std::string s){size_t a=0,b=s.size();while(a<b&&(s[a]==' '||s[a]=='\t'||s[a]=='\r'||s[a]=='\n'))++a;while(b>a&&(s[b-1]==' '||s[b-1]=='\t'||s[b-1]=='\r'||s[b-1]=='\n'))--b;return s.substr(a,b-a);}

inline std::wstring globToWregex(const std::wstring&g){
    std::wstring out=L"^";
    for(wchar_t c:g){
        if(c==L'*')out+=L".*";
        else if(c==L'?')out+=L".";
        else if(std::wstring(L".^$+(){}[]|\\").find(c)!=std::wstring::npos){out+=L'\\';out+=c;}
        else out+=c;
    }
    return out+L"$";
}

inline bool parseRuleJson(const Json&j,const std::wstring&file,Rule&out,std::string&err){
    Rule r;r.file=file;
    try{
        if(!j.object()){err="规则顶层需为 JSON 对象";return false;}
        if(!isNum(j["schema"])||(int)j["schema"].num(0)!=1){err="schema 需为 1";return false;}
        r.id=j["id"].str();if(!validId(r.id)){err="id 需为 1–48 个字母、数字、- 或 _";return false;}
        r.name=trimAscii(j["name"].str());if(r.name.empty()||r.name.size()>100){err="name 需为 1–100 字节";return false;}
        if(j.has("description")){if(!isStr(j["description"])){err="description 需为字符串";return false;}r.description=j["description"].str();}
        if(j.has("enabled")){if(!isBool(j["enabled"])){err="enabled 需为布尔值";return false;}r.enabled=j["enabled"].boolean();}
        if(j.has("recursive")){if(!isBool(j["recursive"])){err="recursive 需为布尔值";return false;}r.recursive=j["recursive"].boolean();}
        if(!j.has("scope")||!j["scope"].array()||j["scope"].items().empty()){err="scope 需为非空字符串数组";return false;}
        for(auto&s:j["scope"].items()){if(!isStr(s)||trimAscii(s.str()).empty()){err="scope 每项需为非空字符串";return false;}if(r.scope.size()>=8){err="scope 最多 8 项";return false;}r.scope.push_back(wide(s.str()));}
        if(!j.has("match")||!j["match"].object()){err="缺少 match 对象";return false;}
        const Json&m=j["match"];int criteria=0;
        if(m.has("ext")){
            if(!m["ext"].array()||m["ext"].items().empty()){err="match.ext 需为非空字符串数组";return false;}
            for(auto&x:m["ext"].items()){
                if(!isStr(x)){err="match.ext 每项需为字符串";return false;}
                auto e=lower(wide(x.str()));if(e.empty()||e.size()>16||e.find(L'/')!=std::wstring::npos||e.find(L'\\')!=std::wstring::npos){err="扩展名需形如 .pdf";return false;}
                if(e[0]!=L'.')e=L"."+e;if(std::find(r.ext.begin(),r.ext.end(),e)==r.ext.end())r.ext.push_back(e);if(r.ext.size()>32){err="match.ext 最多 32 项";return false;}
            }++criteria;
        }
        if(m.has("nameRegex")){if(!isStr(m["nameRegex"])){err="match.nameRegex 需为字符串";return false;}r.nameRegex=wide(m["nameRegex"].str());if(r.nameRegex.empty()||r.nameRegex.size()>300){err="match.nameRegex 长度需在 1–300";return false;}try{std::wregex test(r.nameRegex,std::regex::ECMAScript|std::regex::icase|std::regex::optimize);(void)test;}catch(const std::regex_error&){err="match.nameRegex 不是有效的正则表达式";return false;}r.hasNameRegex=true;++criteria;}
        if(m.has("glob")){if(!isStr(m["glob"])){err="match.glob 需为字符串";return false;}r.globPattern=wide(m["glob"].str());if(r.globPattern.empty()||r.globPattern.size()>200){err="match.glob 长度需在 1–200";return false;}try{std::wregex test(globToWregex(r.globPattern),std::regex::ECMAScript|std::regex::icase|std::regex::optimize);(void)test;}catch(const std::regex_error&){err="match.glob 无效";return false;}r.hasGlob=true;++criteria;}
        if(m.has("minSize")){if(!isNum(m["minSize"])){err="match.minSize 需为数字";return false;}r.minSize=m["minSize"].num(-1);if(r.minSize<0){err="match.minSize 需 ≥ 0";return false;}++criteria;}
        if(m.has("maxSize")){if(!isNum(m["maxSize"])){err="match.maxSize 需为数字";return false;}r.maxSize=m["maxSize"].num(-1);if(r.maxSize<0){err="match.maxSize 需 ≥ 0";return false;}++criteria;}
        if(r.minSize>=0&&r.maxSize>=0&&r.minSize>r.maxSize){err="match.minSize 需 ≤ maxSize";return false;}
        if(m.has("olderThanDays")){if(!isNum(m["olderThanDays"])){err="match.olderThanDays 需为数字";return false;}double d=m["olderThanDays"].num(-1);if(d<0||d>36500){err="match.olderThanDays 需在 0–36500";return false;}r.olderThanDays=(int)d;++criteria;}
        if(m.has("newerThanDays")){if(!isNum(m["newerThanDays"])){err="match.newerThanDays 需为数字";return false;}double d=m["newerThanDays"].num(-1);if(d<0||d>36500){err="match.newerThanDays 需在 0–36500";return false;}r.newerThanDays=(int)d;++criteria;}
        if(r.olderThanDays>=0&&r.newerThanDays>=0&&r.olderThanDays>r.newerThanDays){err="同时指定时 match.olderThanDays 需 ≤ newerThanDays（年龄区间）";return false;}
        if(criteria==0){err="match 至少需要一个条件（扩展名/正则/通配符/大小/时间），避免把整个目录全部整理";return false;}
        if(!j.has("action")||!j["action"].object()){err="缺少 action 对象";return false;}
        const Json&a=j["action"];r.actionType=lowerAscii(a["type"].str());if(r.actionType!="move"&&r.actionType!="rename"){err="action.type 仅支持 move 或 rename";return false;}
        if(r.actionType=="move"){if(!isStr(a["target"])){err="move 需要 action.target 目录模板";return false;}r.dirTemplate=wide(a["target"].str());if(r.dirTemplate.empty()||r.dirTemplate.size()>500){err="action.target 需为 1–500 字符";return false;}}
        else{if(!isStr(a["nameTemplate"])){err="rename 需要 action.nameTemplate";return false;}r.nameTemplate=wide(a["nameTemplate"].str());if(r.nameTemplate.empty()||r.nameTemplate.size()>200){err="action.nameTemplate 需为 1–200 字符";return false;}}
        if(j.has("onConflict")){if(!isStr(j["onConflict"])){err="onConflict 需为字符串";return false;}r.onConflict=lowerAscii(j["onConflict"].str());if(r.onConflict!="skip"&&r.onConflict!="rename"){err="onConflict 仅支持 skip 或 rename（不提供覆盖）";return false;}}
        r.valid=true;out=r;return true;
    }catch(const std::exception&e){err=std::string("规则字段类型错误：")+e.what();return false;}
}

inline std::wstring expandEnv(const std::wstring&s){
    DWORD n=ExpandEnvironmentStringsW(s.c_str(),nullptr,0);if(!n)return s;std::wstring out(n,L'\0');DWORD got=ExpandEnvironmentStringsW(s.c_str(),&out[0],n);if(!got)return s;out.resize(got);while(!out.empty()&&out.back()==L'\0')out.pop_back();return out;
}
inline bool matches(const Rule&r,const std::wstring&filename,uint64_t size,int64_t nowSeconds,int64_t mtimeSeconds){
    std::wstring ext=lower(fs::path(filename).extension().wstring());
    if(!r.ext.empty()&&std::find(r.ext.begin(),r.ext.end(),ext)==r.ext.end())return false;
    if(r.hasNameRegex){try{if(!std::regex_search(filename,std::wregex(r.nameRegex,std::regex::ECMAScript|std::regex::icase|std::regex::optimize)))return false;}catch(...){return false;}}
    if(r.hasGlob){try{if(!std::regex_match(filename,std::wregex(globToWregex(r.globPattern),std::regex::ECMAScript|std::regex::icase|std::regex::optimize)))return false;}catch(...){return false;}}
    if(r.minSize>=0&&(double)size<r.minSize)return false;
    if(r.maxSize>=0&&(double)size>r.maxSize)return false;
    if(r.olderThanDays>=0){double age=(double)(nowSeconds-mtimeSeconds)/86400.0;if(age<(double)r.olderThanDays)return false;}
    if(r.newerThanDays>=0){double age=(double)(nowSeconds-mtimeSeconds)/86400.0;if(age>(double)r.newerThanDays)return false;}
    return true;
}
// Replace {name},{ext},{yyyy},{MM},{dd},{HH},{mm},{ss} using the file's mtime.
inline std::wstring applyTemplate(const std::wstring&tmpl,const std::wstring&filename,int64_t mtimeSeconds,bool&ok){
    ok=true;fs::path p(filename);std::wstring stem=p.stem().wstring(),ext=p.extension().wstring();
    time_t tt=(time_t)mtimeSeconds;tm lt{};if(localtime_s(&lt,&tt)!=0){ok=false;return L"";}
    wchar_t y[8],mo[4],d[4],h[4],mi[4],se[4];swprintf_s(y,L"%04d",lt.tm_year+1900);swprintf_s(mo,L"%02d",lt.tm_mon+1);swprintf_s(d,L"%02d",lt.tm_mday);swprintf_s(h,L"%02d",lt.tm_hour);swprintf_s(mi,L"%02d",lt.tm_min);swprintf_s(se,L"%02d",lt.tm_sec);
    const std::vector<std::pair<std::wstring,std::wstring>> vars={{L"{name}",stem},{L"{ext}",ext},{L"{yyyy}",y},{L"{MM}",mo},{L"{dd}",d},{L"{HH}",h},{L"{mm}",mi},{L"{ss}",se}};
    std::wstring out=tmpl;
    for(auto&v:vars){size_t pos=0;while((pos=out.find(v.first,pos))!=std::wstring::npos){out.replace(pos,v.first.size(),v.second);pos+=v.second.size();}}
    if(out.find(L'{')!=std::wstring::npos||out.find(L'}')!=std::wstring::npos){ok=false;return L"";}
    return out;
}
inline bool validNewFilename(const std::wstring&name){
    if(name.empty()||name.size()>200)return false;
    if(name==L"."||name==L"..")return false;
    if(name.back()==L' '||name.back()==L'.')return false;
    for(wchar_t c:name)if(c<32||std::wstring(L"<>:\"/\\|?*").find(c)!=std::wstring::npos)return false;
    std::wstring stem=lower(fs::path(name).stem().wstring());
    static const wchar_t*reserved[]={L"con",L"prn",L"aux",L"nul",L"com1",L"com2",L"com3",L"com4",L"com5",L"com6",L"com7",L"com8",L"com9",L"lpt1",L"lpt2",L"lpt3",L"lpt4",L"lpt5",L"lpt6",L"lpt7",L"lpt8",L"lpt9"};
    for(auto r:reserved)if(stem==r)return false;return true;
}
inline std::wstring suffixName(const std::wstring&filename,int n){fs::path p(filename);return p.stem().wstring()+L" ("+std::to_wstring(n)+L")"+p.extension().wstring();}

template<class Test> inline void selfTest(Test&&test){
    auto good=[](){return Json::parse("{\"schema\":1,\"id\":\"shots\",\"name\":\"Screenshots\",\"description\":\"d\",\"scope\":[\"%USERPROFILE%/Desktop\"],\"recursive\":false,\"match\":{\"ext\":[\"PNG\",\".jpg\"],\"nameRegex\":\"^screen\",\"minSize\":1,\"maxSize\":1000000,\"newerThanDays\":10,\"olderThanDays\":2},\"action\":{\"type\":\"move\",\"target\":\"%USERPROFILE%/Pictures/{yyyy}/{MM}\"},\"onConflict\":\"rename\"}");};
    Rule r;std::string err;test(parseRuleJson(good(),L"x",r,err));test(r.valid&&r.id=="shots"&&r.ext.size()==2&&r.ext[0]==L".png"&&r.ext[1]==L".jpg"&&r.nameRegex==L"^screen"&&r.recursive==false&&r.onConflict=="rename"&&r.dirTemplate==L"%USERPROFILE%/Pictures/{yyyy}/{MM}");
    auto bad=[&](const char*s){Rule t;std::string e2;return !parseRuleJson(Json::parse(s),L"x",t,e2)&&!e2.empty();};
    test(bad("[]"));test(bad("{\"schema\":1,\"id\":\"a\",\"name\":\"A\",\"scope\":[\"x\"],\"match\":{},\"action\":{\"type\":\"move\",\"target\":\"y\"}}"));test(bad("{\"schema\":1,\"id\":\"bad id\",\"name\":\"A\",\"scope\":[\"x\"],\"match\":{\"ext\":[\".txt\"]},\"action\":{\"type\":\"move\",\"target\":\"y\"}}"));
    test(bad("{\"schema\":1,\"id\":\"a\",\"name\":\"A\",\"scope\":[],\"match\":{\"ext\":[\".txt\"]},\"action\":{\"type\":\"move\",\"target\":\"y\"}}"));test(bad("{\"schema\":1,\"id\":\"a\",\"name\":\"A\",\"scope\":[\"x\"],\"match\":{\"nameRegex\":\"[\"},\"action\":{\"type\":\"move\",\"target\":\"y\"}}"));
    test(bad("{\"schema\":1,\"id\":\"a\",\"name\":\"A\",\"scope\":[\"x\"],\"match\":{\"minSize\":10,\"maxSize\":5},\"action\":{\"type\":\"move\",\"target\":\"y\"}}"));test(bad("{\"schema\":1,\"id\":\"a\",\"name\":\"A\",\"scope\":[\"x\"],\"match\":{\"ext\":[\".txt\"]},\"action\":{\"type\":\"delete\",\"target\":\"y\"}}"));test(bad("{\"schema\":1,\"id\":\"a\",\"name\":\"A\",\"scope\":[\"x\"],\"match\":{\"ext\":[\".txt\"]},\"action\":{\"type\":\"rename\"}}"));test(bad("{\"schema\":1,\"id\":\"a\",\"name\":\"A\",\"scope\":[\"x\"],\"match\":{\"ext\":[\".txt\"]},\"action\":{\"type\":\"move\",\"target\":\"y\"},\"onConflict\":\"overwrite\"}"));
    test(parseRuleJson(Json::parse("{\"schema\":1,\"id\":\"ren\",\"name\":\"Rename\",\"scope\":[\"x\"],\"match\":{\"glob\":\"*.tmp\"},\"action\":{\"type\":\"rename\",\"nameTemplate\":\"archived-{name}{ext}\"}}"),L"x",r,err)&&r.actionType=="rename"&&r.nameTemplate==L"archived-{name}{ext}"&&r.enabled);
    Rule m;test(parseRuleJson(good(),L"x",m,err));test(matches(m,L"Screen Shot 1.PNG",100,1700000000,1700000000-86400*3));test(!matches(m,L"Screen.PNG",100,1700000000,1700000000-86400*40));test(!matches(m,L"other.png",100,1700000000,1700000000-86400));test(!matches(m,L"screen.png",0,1700000000,1700000000));test(!matches(m,L"screen.png",2000000,1700000000,1700000000));test(!matches(m,L"screen.exe",100,1700000000,1700000000));
    Rule extOnly;test(parseRuleJson(Json::parse("{\"schema\":1,\"id\":\"e\",\"name\":\"E\",\"scope\":[\"x\"],\"match\":{\"ext\":[\".png\"]},\"action\":{\"type\":\"move\",\"target\":\"y\"}}"),L"x",extOnly,err));test(matches(extOnly,L"screen.png",100,1700000000,1700000000+3600));
    Rule g;test(parseRuleJson(Json::parse("{\"schema\":1,\"id\":\"g\",\"name\":\"G\",\"scope\":[\"x\"],\"match\":{\"glob\":\"report-??-*.pdf\"},\"action\":{\"type\":\"move\",\"target\":\"y\"}}"),L"x",g,err));test(matches(g,L"REPORT-12-final.PDF",1,1700000000,1700000000));test(!matches(g,L"report-1-final.pdf",1,1700000000,1700000000));test(!matches(g,L"xreport-12-final.pdf",1,1700000000,1700000000));
    bool ok=true;time_t tt=1734782400;tm lt{};localtime_s(&lt,&tt);wchar_t mo[4];swprintf_s(mo,L"%02d",lt.tm_mon+1);
    test(applyTemplate(L"{yyyy}-{MM}-{name}{ext}",L"photo.PNG",tt,ok)==std::to_wstring(lt.tm_year+1900)+L"-"+mo+L"-photo.PNG"&&ok);
    test(applyTemplate(L"{name}",L"a.b.txt",tt,ok)==L"a.b"&&ok);test(!applyTemplate(L"{bogus}",L"a.txt",tt,ok).size()&&!ok);
    test(validNewFilename(L"report.pdf")&&validNewFilename(L"中文 2026.txt")&&!validNewFilename(L"")&&!validNewFilename(L"a/b.txt")&&!validNewFilename(L"a:b.txt")&&!validNewFilename(L"..")&&!validNewFilename(L"trail.")&&!validNewFilename(L"CON.txt")&&!validNewFilename(L"a?.txt"));
    test(suffixName(L"report.final.pdf",2)==L"report.final (2).pdf");test(suffixName(L"note",3)==L"note (3)");
    test(expandEnv(L"%SystemRoot%\\x").find(L"%SystemRoot%")==std::wstring::npos);test(globToWregex(L"*.tmp")==L"^.*\\.tmp$");
}
} // namespace dvorganize
