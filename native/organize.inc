// DesktopVault Organize Engine v1 — rule templates, preview planning, move-only
// execution with write-ahead undo journal, and reverse-order undo. Destructive
// steps run on the existing worker after an explicit in-UI confirmation; preview
// performs read-only filesystem inspection and never creates directories.
// Included inside App.

struct OrgExecOutcome {
    bool ok=true;std::string opId,ruleId;std::wstring title,summary;int okN=0,skipN=0,failN=0,undoneN=0;
    std::vector<dvorganize::PlanItem> report;
};

void organizeSeedRules(){
    try{
        fs::path dir=data/L"rules";fs::create_directories(dir);std::error_code ec;bool any=false;
        for(fs::directory_iterator it(dir,ec),end;it!=end;it.increment(ec)){if(it->is_regular_file(ec)&&lower(it->path().extension().wstring())==L".json"){any=true;break;}}
        if(any)return;
        Json r=Json::parse("{\"schema\":1,\"id\":\"screenshots-monthly\",\"name\":\"截图按月归档\",\"description\":\"把桌面上的屏幕截图按修改时间归到图片目录的年月子文件夹；只匹配常见截图文件名。\",\"scope\":[\"%USERPROFILE%\\\\Desktop\"],\"recursive\":false,\"match\":{\"ext\":[\".png\",\".jpg\",\".jpeg\"],\"nameRegex\":\"^(Screenshot|Screen Shot|屏幕截图|截屏|微信截图|QQ截图).*\"},\"action\":{\"type\":\"move\",\"target\":\"%USERPROFILE%\\\\Pictures\\\\Screenshots\\\\{yyyy}-{MM}\"},\"onConflict\":\"skip\"}");
        atomicWrite(dir/L"screenshots-monthly.json",r.dump()+"\n");
        r=Json::parse("{\"schema\":1,\"id\":\"downloads-docs\",\"name\":\"下载文档归档\",\"description\":\"把下载目录中常见的文档移到「文档\\\\下载归档」，不处理安装包、图片、压缩包与子文件夹。\",\"scope\":[\"%USERPROFILE%\\\\Downloads\"],\"recursive\":false,\"match\":{\"ext\":[\".pdf\",\".doc\",\".docx\",\".xls\",\".xlsx\",\".ppt\",\".pptx\",\".txt\",\".md\"]},\"action\":{\"type\":\"move\",\"target\":\"%USERPROFILE%\\\\Documents\\\\下载归档\"},\"onConflict\":\"skip\"}");
        atomicWrite(dir/L"downloads-docs.json",r.dump()+"\n");
        log("organize rule templates seeded");
    }catch(const std::exception&e){log(std::string("organize seeding: ")+e.what());}
}
void organizeRulesReload(){
    organizeRules.clear();organizeRuleErrors.clear();std::error_code ec;fs::path dir=data/L"rules";fs::create_directories(dir,ec);
    std::vector<fs::path> files;
    for(fs::directory_iterator it(dir,ec),end;it!=end;it.increment(ec)){if(it->is_regular_file(ec)&&lower(it->path().extension().wstring())==L".json")files.push_back(it->path());}
    std::sort(files.begin(),files.end());
    for(auto&file:files){
        dvorganize::Rule r;r.file=file.wstring();std::string err;
        try{
            Json j=Json::parse(readFile(file));
            if(!dvorganize::parseRuleJson(j,file.wstring(),r,err)){r.valid=false;r.error=err;r.id=file.stem().string();r.name=r.id;}
        }catch(const std::exception&e){r.valid=false;r.error=e.what();r.id=file.stem().string();r.name=r.id;}
        if(!r.valid)organizeRuleErrors+=r.id+": "+r.error+"; ";
        organizeRules.push_back(std::move(r));
    }
    std::sort(organizeRules.begin(),organizeRules.end(),[](const dvorganize::Rule&a,const dvorganize::Rule&b){return a.id<b.id;});
    log("organize rules loaded count="+std::to_string(organizeRules.size())+" errors="+std::to_string(organizeRuleErrors.empty()?0:1));
}
void organizeRefreshLastOp(){
    organizeLastOp=dvorganize::RecentOp{};std::error_code ec;fs::path ops=data/L"organize"/L"ops";fs::path best;
    for(fs::directory_iterator it(ops,ec),end;it!=end;it.increment(ec)){
        if(!it->is_regular_file(ec)||lower(it->path().extension().wstring())!=L".jsonl")continue;
        std::error_code te;auto t=fs::last_write_time(it->path(),te);if(te)continue;
        if(best.empty()){best=it->path();continue;}
        std::error_code tb;auto bt=fs::last_write_time(best,tb);if(!tb&&t>bt)best=it->path();
    }
    if(best.empty())return;
    dvorganize::RecentOp ro;ro.valid=true;ro.logPath=best.wstring();ro.opId=best.stem().string();
    std::set<std::string> okRefs,removed;
    try{
        std::istringstream stream(readFile(best));std::string line;bool first=true;
        while(std::getline(stream,line)){
            if(line.empty())continue;Json j;
            try{j=Json::parse(line);}catch(...){continue;}
            std::string kind=j["kind"].str(),status=j["status"].str();
            if(kind=="organize"){
                if(first){ro.ruleId=j["ruleId"].str();ro.ruleName=wide(j["ruleName"].str());double ms=j["time"].num(0);time_t tt=(time_t)((long long)ms/1000);tm lt{};if(localtime_s(&lt,&tt)==0){wchar_t buf[32];swprintf_s(buf,L"%02d-%02d %02d:%02d",lt.tm_mon+1,lt.tm_mday,lt.tm_hour,lt.tm_min);ro.timeText=buf;}first=false;}
                if(status=="ok"){++ro.ok;okRefs.insert(j["recordId"].str());}
                else if(status=="skip")++ro.skipped;
                else if(status=="error")++ro.failed;
            }else if(kind=="undo"){
                std::string ref=j["ref"].str();if(ref.empty())continue;
                if(status=="undone"){++ro.undone;if(okRefs.erase(ref)){}removed.insert(ref);}
                else if(status=="undo_skip"){if(okRefs.erase(ref))removed.insert(ref);}
            }
        }
    }catch(...){ro.valid=false;}
    ro.pending=(int)okRefs.size();
    if(!ro.valid)ro.statusText=L"日志不可读";
    else if(ro.pending>0)ro.statusText=L"可撤销 "+std::to_wstring(ro.pending)+L" 项";
    else if(ro.undone>0)ro.statusText=L"已撤销 "+std::to_wstring(ro.undone)+L" 项";
    else if(ro.ok==0)ro.statusText=L"没有成功项";
    else ro.statusText=L"无待撤销项";
    organizeLastOp=ro;
}
void organizeInit(){
    organizeSeedRules();organizeRulesReload();organizeRefreshLastOp();
    log("organize initialized rules="+std::to_string(organizeRules.size())+" lastOp="+(organizeLastOp.valid?organizeLastOp.opId:"none"));
}
dvorganize::Rule* organizeFindRule(const std::string&id){for(auto&r:organizeRules)if(r.id==id)return &r;return nullptr;}
std::string organizeNewOpId(){auto tt=time(nullptr);tm lt{};localtime_s(&lt,&tt);wchar_t b[48];swprintf_s(b,L"op-%04d%02d%02d-%02d%02d%02d-%llu",lt.tm_year+1900,lt.tm_mon+1,lt.tm_mday,lt.tm_hour,lt.tm_min,lt.tm_sec,(unsigned long long)(++organizeActionSerial));return utf8(b);}

bool organizeUniqueTarget(const fs::path&desired,bool skipConflict,const std::set<std::wstring>&reserved,fs::path&out,std::wstring&reason){
    auto occupied=[&](const fs::path&p){std::error_code ec;if(fs::exists(p,ec))return true;return reserved.count(lower(p.lexically_normal().wstring()))>0;};
    if(!occupied(desired)){out=desired;return true;}
    if(skipConflict){reason=L"目标已存在（onConflict=skip）";return false;}
    fs::path parent=desired.parent_path();
    for(int n=2;n<=999;++n){fs::path cand=parent/dvorganize::suffixName(desired.filename().wstring(),n);if(!occupied(cand)){out=cand;return true;}}
    reason=L"同名目标过多（已达 999 个）";return false;
}
bool organizeFileTime(const fs::path&p,uint64_t&size,int64_t&mtime){
    WIN32_FILE_ATTRIBUTE_DATA fad{};if(!GetFileAttributesExW(p.c_str(),GetFileExInfoStandard,&fad))return false;
    size=((uint64_t)fad.nFileSizeHigh<<32)|fad.nFileSizeLow;uint64_t ft=((uint64_t)fad.ftLastWriteTime.dwHighDateTime<<32)|fad.ftLastWriteTime.dwLowDateTime;
    if(ft<116444736000000000ULL)mtime=0;else mtime=(int64_t)((ft-116444736000000000ULL)/10000000ULL);return true;
}

void organizeBuildPlan(const dvorganize::Rule&rule,dvorganize::Plan&plan){
    plan=dvorganize::Plan{};plan.ruleId=rule.id;plan.ruleName=rule.name;plan.createdAt=now();plan.onConflict=wide(rule.onConflict);
    if(!rule.valid){plan.error=L"规则无效："+wide(rule.error);return;}
    if(!rule.enabled){plan.error=L"规则已停用（enabled=false）";return;}
    std::vector<fs::path> roots;
    for(auto&raw:rule.scope){
        std::wstring ex=dvorganize::expandEnv(raw);if(!ex.empty()&&ex.find(L'%')==std::wstring::npos){std::error_code ec;fs::path root=fs::path(ex).lexically_normal();if(fs::exists(root,ec)&&fs::is_directory(root,ec))roots.push_back(root);}
    }
    if(roots.empty()){plan.error=L"没有找到规则范围内的可用目录（scope 不存在或环境变量未定义）";return;}
    std::vector<fs::path> files;std::vector<std::pair<fs::path,int>> queue;
    for(auto&root:roots)queue.push_back({root,0});
    for(size_t qi=0;qi<queue.size();++qi){
        fs::path dir=queue[qi].first;int depth=queue[qi].second;std::error_code ec;
        for(fs::directory_iterator it(dir,fs::directory_options::skip_permission_denied,ec),end;it!=end;it.increment(ec)){
            fs::path p=it->path();std::error_code te;if(it->is_directory(te)){
                if(!rule.recursive||depth>=24)continue;
                DWORD attr=GetFileAttributesW(p.c_str());if(attr==INVALID_FILE_ATTRIBUTES||(attr&(FILE_ATTRIBUTE_REPARSE_POINT|FILE_ATTRIBUTE_SYSTEM|FILE_ATTRIBUTE_HIDDEN)))continue;
                queue.push_back({p,depth+1});continue;
            }
            if(!it->is_regular_file(te))continue;files.push_back(p);
        }
        if(ec)log("organize scan warning: "+ec.message());
    }
    std::sort(files.begin(),files.end(),[](const fs::path&a,const fs::path&b){return lower(a.wstring())<lower(b.wstring());});
    std::set<std::wstring> reserved;int64_t nowSec=(int64_t)(now()/1000);
    auto pushItem=[&](const dvorganize::PlanItem&it)->bool{plan.items.push_back(it);if(plan.items.size()>=500){plan.ok=false;plan.error=L"匹配文件超过 500 个上限，本次未生成可执行计划；请缩小范围或细化规则";return false;}return true;};
    for(auto&src:files){
        std::wstring name=src.filename().wstring();uint64_t size=0;int64_t mtime=0;if(!organizeFileTime(src,size,mtime))continue;
        if(!dvorganize::matches(rule,name,size,nowSec,mtime))continue;
        DWORD attr=GetFileAttributesW(src.c_str());if(attr==INVALID_FILE_ATTRIBUTES)continue;
        dvorganize::PlanItem it;it.from=src.wstring();
        if(attr&FILE_ATTRIBUTE_REPARSE_POINT){it.skipped=true;it.status=L"跳过：重解析点/符号链接";++plan.skipped;if(!pushItem(it))return;}
        else if(attr&(FILE_ATTRIBUTE_HIDDEN|FILE_ATTRIBUTE_SYSTEM)){it.skipped=true;it.status=L"跳过：隐藏或系统文件";++plan.skipped;if(!pushItem(it))return;}
        else{
            bool tok=true;fs::path desired;
            if(rule.actionType=="rename"){
                std::wstring newName=dvorganize::applyTemplate(rule.nameTemplate,name,mtime,tok);
                if(!tok||!dvorganize::validNewFilename(newName)){it.skipped=true;it.status=L"跳过：nameTemplate 生成了无效文件名";desired.clear();}
                else desired=(src.parent_path()/newName).lexically_normal();
            }else{
                std::wstring dirT=dvorganize::applyTemplate(rule.dirTemplate,name,mtime,tok);
                if(!tok){it.skipped=true;it.status=L"跳过：target 含未知占位符";desired.clear();}
                else{
                    std::wstring ex=dvorganize::expandEnv(dirT);fs::path dirP=fs::path(ex).lexically_normal();
                    if(ex.find(L'%')!=std::wstring::npos||!dirP.is_absolute()){it.skipped=true;it.status=L"跳过：target 展开后需为绝对路径";desired.clear();}
                    else desired=(dirP/name).lexically_normal();
                }
            }
            if(desired.empty()){++plan.skipped;if(!pushItem(it))return;}
            else if(lower(desired.wstring())==lower(src.lexically_normal().wstring())){it.skipped=true;it.status=L"跳过：文件已在目标位置";++plan.skipped;if(!pushItem(it))return;}
            else{
                fs::path chosen;std::wstring reason;
                if(!organizeUniqueTarget(desired,rule.onConflict=="skip",reserved,chosen,reason)){it.skipped=true;it.status=L"跳过："+reason;++plan.skipped;if(!pushItem(it))return;}
                else{it.to=chosen.wstring();it.status=L"待执行";reserved.insert(lower(chosen.lexically_normal().wstring()));++plan.planned;if(!pushItem(it))return;}
            }
        }
    }
    plan.ok=true;
}
void organizeOpenManager(){
    organizeRulesReload();organizeRefreshLastOp();organizeStage=0;organizeReport.clear();organizeReportTitle.clear();
    showOptions();optionsOrganizePage=true;optionsThemePage=false;optionsPluginsPage=false;optionsScroll=0;
    if(options.h)paint(options);
}
void organizeStartPreview(const std::string&ruleId){
    if(organizeBusy){if(!options.h||!IsWindowVisible(options.h))organizeOpenManager();return;}
    auto*r=organizeFindRule(ruleId);if(!r){message(L"未找到整理规则："+wide(ruleId));return;}
    if(!options.h||!IsWindowVisible(options.h))organizeOpenManager();
    optionsOrganizePage=true;optionsThemePage=false;optionsPluginsPage=false;optionsScroll=0;organizeStage=1;organizeReport.clear();organizeReportTitle=wide(r->name);
    organizePlan=dvorganize::Plan{};organizePlan.ruleName=r->name;organizeBusy=true;dvorganize::Rule copy=*r;
    log("organize preview start rule="+ruleId);
    if(options.h)paint(options);
    worker.add([this,copy]{
        dvorganize::Plan plan;organizeBuildPlan(copy,plan);
        post([this,plan=std::move(plan)]()mutable{
            organizePlan=std::move(plan);organizeBusy=false;organizeStage=1;
            log("organize preview done rule="+organizePlan.ruleId+" ok="+(organizePlan.ok?"1":"0")+" planned="+std::to_string(organizePlan.planned)+" skipped="+std::to_string(organizePlan.skipped)+(organizePlan.error.empty()?"":" error="+utf8(organizePlan.error)));
            if(options.h&&optionsOrganizePage)paint(options);dump();
        });
    });
}
void organizeStartExecute(){
    if(organizeBusy||organizeStage!=1||!organizePlan.ok||!organizePlan.okCount())return;
    dvorganize::Plan plan=organizePlan;std::string opId=organizeNewOpId();fs::path opsDir=data/L"organize"/L"ops";fs::path logPath=opsDir/(wide(opId)+L".jsonl");
    organizeBusy=true;organizeReportTitle=wide(plan.ruleName)+L" · 正在整理…";
    if(options.h)paint(options);dump();
    worker.add([this,plan,opId,opsDir,logPath]{
        OrgExecOutcome out;out.opId=opId;out.ruleId=plan.ruleId;out.title=wide(plan.ruleName)+L" · 执行结果";
        std::error_code ec;fs::create_directories(opsDir,ec);std::ofstream logFile(logPath,std::ios::app|std::ios::binary);
        if(!logFile){out.ok=false;out.summary=L"无法创建撤销日志，本次整理已取消，文件未变动";post([this,out=std::move(out)]()mutable{organizeBusy=false;organizeStage=2;organizeReportTitle=out.title;organizeReportSummary=out.summary;organizeReport.clear();paint(options);dump();});return;}
        auto writeLine=[&](const Json&j){logFile<<j.dump()<<"\n";logFile.flush();};
        auto base=[&](const std::wstring&src,const std::wstring&dst,const std::wstring&status)->Json{Json j=Json::Object{};j["opId"]=opId;j["time"]=(double)now();j["kind"]="organize";j["ruleId"]=plan.ruleId;j["ruleName"]=plan.ruleName;j["from"]=utf8(src);j["to"]=utf8(dst);j["status"]=utf8(status);return j;};
        std::set<std::wstring> used;int record=0;
        auto skip=[&](const dvorganize::PlanItem&pi,const std::wstring&reason){dvorganize::PlanItem r=pi;r.status=L"跳过："+reason;out.report.push_back(r);++out.skipN;Json j=base(pi.from,pi.to,L"skip");j["reason"]=utf8(reason);writeLine(j);};
        for(auto&pi:plan.items){
            if(pi.skipped||pi.status!=L"待执行"){out.report.push_back(pi);continue;}
            fs::path src(pi.from),dst(pi.to);DWORD attr=GetFileAttributesW(src.c_str());
            if(attr==INVALID_FILE_ATTRIBUTES||(attr&FILE_ATTRIBUTE_DIRECTORY)||(attr&FILE_ATTRIBUTE_REPARSE_POINT)||(attr&(FILE_ATTRIBUTE_HIDDEN|FILE_ATTRIBUTE_SYSTEM))){skip(pi,L"源文件已变化或不存在");continue;}
            auto occupied=[&](const fs::path&p){std::error_code e;return fs::exists(p,e)||used.count(lower(p.lexically_normal().wstring()))>0;};
            if(occupied(dst)){
                if(plan.onConflict==L"skip"){skip(pi,L"目标在执行前已存在");continue;}
                fs::path parent=dst.parent_path(),chosen;bool found=false;
                for(int n=2;n<=999;++n){fs::path c=parent/dvorganize::suffixName(dst.filename().wstring(),n);if(!occupied(c)){chosen=c;found=true;break;}}
                if(!found){skip(pi,L"同名目标过多");continue;}dst=chosen;
            }
            if(lower(src.lexically_normal().wstring())==lower(dst.lexically_normal().wstring())){skip(pi,L"名称未变化");continue;}
            std::error_code de;fs::create_directories(dst.parent_path(),de);
            if(de){dvorganize::PlanItem r=pi;r.to=dst.wstring();r.status=L"失败：无法创建目标目录";out.report.push_back(r);++out.failN;Json j=base(pi.from,pi.to,L"error");j["error"]="create_directories";writeLine(j);continue;}
            writeLine(base(pi.from,dst.wstring(),L"intent"));
            BOOL moved=MoveFileExW(src.c_str(),dst.c_str(),MOVEFILE_COPY_ALLOWED);
            if(moved){
                used.insert(lower(dst.lexically_normal().wstring()));++record;std::string rec=opId+"-"+std::to_string(record);
                dvorganize::PlanItem r;r.from=pi.from;r.to=dst.wstring();r.status=L"已移动";out.report.push_back(r);++out.okN;
                Json j=base(pi.from,dst.wstring(),L"ok");j["recordId"]=rec;writeLine(j);
            }else{
                DWORD e=GetLastError();dvorganize::PlanItem r;r.from=pi.from;r.to=dst.wstring();r.status=L"失败：系统错误 "+std::to_wstring((unsigned)e);out.report.push_back(r);++out.failN;
                Json j=base(pi.from,dst.wstring(),L"error");j["error"]="MoveFileExW "+std::to_string((unsigned)e);writeLine(j);
            }
        }
        logFile.close();
        out.summary=L"已移动 "+std::to_wstring(out.okN)+L" 项 · 跳过 "+std::to_wstring(out.skipN)+L" 项 · 失败 "+std::to_wstring(out.failN)+L" 项";
        log("organize exec op="+opId+" rule="+plan.ruleId+" ok="+std::to_string(out.okN)+" skip="+std::to_string(out.skipN)+" fail="+std::to_string(out.failN));
        post([this,out=std::move(out)]()mutable{
            organizeBusy=false;organizeStage=2;organizeReportTitle=out.title;organizeReportSummary=out.summary;organizeReport=std::move(out.report);organizeRefreshLastOp();
            if(options.h&&optionsOrganizePage)paint(options);dump();
        });
    });
}
void organizeStartUndo(const std::string&opIdIn={}){
    if(organizeBusy)return;
    std::string opId=opIdIn.empty()?organizeLastOp.opId:opIdIn;if(opId.empty()){message(L"还没有可撤销的整理记录");return;}
    if(opId.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_")!=std::string::npos){message(L"撤销记录编号无效");return;}
    if(!options.h||!IsWindowVisible(options.h))organizeOpenManager();
    optionsOrganizePage=true;optionsThemePage=false;optionsPluginsPage=false;optionsScroll=0;organizeStage=3;organizeBusy=true;organizeReport.clear();organizeReportTitle=L"正在撤销…";
    fs::path logPath=data/L"organize"/L"ops"/(wide(opId)+L".jsonl");
    if(options.h)paint(options);dump();
    worker.add([this,opId,logPath]{
        OrgExecOutcome out;out.opId=opId;out.title=L"撤销结果";out.ruleId="";
        if(!fs::exists(logPath)){out.ok=false;out.summary=L"找不到撤销日志，文件未变动";post([this,out=std::move(out)]()mutable{organizeBusy=false;organizeStage=3;organizeReportTitle=out.title;organizeReportSummary=out.summary;organizeReport.clear();if(options.h&&optionsOrganizePage)paint(options);dump();});return;}
        std::vector<std::string> lines;{std::istringstream ss(readFile(logPath));std::string line;while(std::getline(ss,line))if(!line.empty())lines.push_back(line);}
        std::vector<std::string> order;std::map<std::string,std::pair<std::wstring,std::wstring>> recs;std::set<std::string> removed;
        for(auto&line:lines){
            try{Json j=Json::parse(line);std::string kind=j["kind"].str(),status=j["status"].str();
                if(kind=="organize"&&status=="ok"){std::string id=j["recordId"].str();if(!id.empty()){order.push_back(id);recs[id]={wide(j["from"].str()),wide(j["to"].str())};}}
                else if(kind=="undo"){std::string ref=j["ref"].str();if(!ref.empty())removed.insert(ref);}
            }catch(...){}
        }
        std::ofstream logFile(logPath,std::ios::app|std::ios::binary);if(!logFile){out.ok=false;out.summary=L"无法追加撤销日志，撤销已取消";post([this,out=std::move(out)]()mutable{organizeBusy=false;organizeStage=3;organizeReportTitle=out.title;organizeReportSummary=out.summary;organizeReport.clear();if(options.h&&optionsOrganizePage)paint(options);dump();});return;}
        auto writeLine=[&](const Json&j){logFile<<j.dump()<<"\n";logFile.flush();};
        int attempted=0;
        for(auto it=order.rbegin();it!=order.rend();++it){
            if(removed.count(*it))continue;auto&rec=recs[*it];if(rec.second.empty())continue;const std::wstring&original=rec.first;const std::wstring&current=rec.second;++attempted;
            auto reportSkip=[&](const dvorganize::PlanItem&r,const std::wstring&reason){out.report.push_back(r);++out.skipN;Json j=Json::Object{};j["opId"]=opId;j["time"]=(double)now();j["kind"]="undo";j["ref"]=*it;j["from"]=utf8(current);j["to"]=utf8(original);j["status"]="undo_skip";j["reason"]=utf8(reason);writeLine(j);};
            DWORD ca=GetFileAttributesW(current.c_str());
            if(ca==INVALID_FILE_ATTRIBUTES||(ca&FILE_ATTRIBUTE_DIRECTORY)){dvorganize::PlanItem r{original,current,L"跳过：文件已不在整理后的位置",true};reportSkip(r,L"整理后的位置找不到文件");continue;}
            if(ca&FILE_ATTRIBUTE_REPARSE_POINT){dvorganize::PlanItem r{original,current,L"跳过：当前位置是重解析点",true};reportSkip(r,L"当前位置是重解析点");continue;}
            std::error_code ce;if(fs::exists(fs::path(original),ce)){dvorganize::PlanItem r{original,current,L"跳过：原位置已有同名文件",true};reportSkip(r,L"原位置已有同名文件");continue;}
            std::error_code de;fs::create_directories(fs::path(original).parent_path(),de);
            if(de){dvorganize::PlanItem r{original,current,L"跳过：无法重建原目录",true};reportSkip(r,L"无法重建原目录");continue;}
            if(MoveFileExW(current.c_str(),original.c_str(),MOVEFILE_COPY_ALLOWED)){
                ++out.undoneN;++out.okN;out.report.push_back({original,current,L"已撤销：移回原位置",false});
                Json j=Json::Object{};j["opId"]=opId;j["time"]=(double)now();j["kind"]="undo";j["ref"]=*it;j["from"]=utf8(current);j["to"]=utf8(original);j["status"]="undone";writeLine(j);
            }else{DWORD e=GetLastError();std::wstring reason=L"系统错误 "+std::to_wstring((unsigned)e);dvorganize::PlanItem r{original,current,L"撤销失败："+reason,true};reportSkip(r,reason);}
        }
        logFile.close();
        if(attempted==0)out.summary=L"没有待撤销的记录（可能已经撤销过）";else out.summary=L"已撤销 "+std::to_wstring(out.undoneN)+L" 项 · 跳过 "+std::to_wstring(out.skipN)+L" 项";
        out.ok=attempted>0;log("organize undo op="+opId+" undone="+std::to_string(out.undoneN)+" skipped="+std::to_string(out.skipN));
        post([this,out=std::move(out)]()mutable{
            organizeBusy=false;organizeStage=3;organizeReportTitle=out.title;organizeReportSummary=out.summary;organizeReport=std::move(out.report);organizeRefreshLastOp();
            if(options.h&&optionsOrganizePage)paint(options);dump();
        });
    });
}
