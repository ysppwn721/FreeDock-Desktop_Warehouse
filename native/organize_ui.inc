// DesktopVault Organize manager / preview / result UI (native options window).
// Included inside App after organize.inc.
void drawOrganizePage(Surface&s){
    float w=s.width(),h=s.height();s.glass(box(1,1,w-2,h-2),17,.99f);optionHits.clear();
    const bool listPage=(organizeStage==0);
    std::wstring title=listPage?L"整理方案":(organizeStage==1?L"整理预览 · "+wide(organizePlan.ruleName):organizeReportTitle);
    std::wstring subtitle;
    if(listPage)subtitle=L"规则整理 · 只移动或重命名，不覆盖已有文件 · 先预览再确认 · 每次执行都写入撤销日志";
    else if(organizeStage==1){if(organizeBusy)subtitle=L"正在只读扫描目录并生成整理计划…";else if(!organizePlan.ok)subtitle=organizePlan.error;else subtitle=L"计划 "+std::to_wstring(organizePlan.planned)+L" 项 · 跳过 "+std::to_wstring(organizePlan.skipped)+L" 项 · 预览阶段未改动任何文件";}
    else subtitle=organizeReportSummary;
    s.text(title,box(26,14,w-190,38),20,color(.14f,.28f,.41f),true);
    s.text(subtitle,box(26,50,w-190,24),11,color(.42f,.55f,.66f));
    auto back=box(w-148,18,112,30);s.fill(back,color(.85f,.94f,1,.70f),7);s.text(listPage?L"‹ 返回设置":L"‹ 返回规则",back,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    optionHits.emplace_back(back,[this]{if(organizeBusy)return;if(organizeStage!=0){organizeStage=0;organizeReport.clear();organizeReportTitle.clear();organizeRefreshLastOp();}else{optionsOrganizePage=false;}optionsScroll=0;paint(options);});
    auto closeBtn=box(w-42,12,34,36);s.text(L"×",closeBtn,20,color(.14f,.28f,.41f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    optionHits.emplace_back(closeBtn,[this]{ShowWindow(options.h,SW_HIDE);});
    const float contentTop=82.f,contentBottom=h-160.f,fy=h-156.f;
    s.dc->PushAxisAlignedClip(box(12,76,w-24,contentBottom-76),D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
    s.dc->SetTransform(D2D1::Matrix3x2F::Translation(0,(float)-optionsScroll));
    size_t contentStart=optionHits.size();float y=contentTop;
    auto clrWarn=color(.86f,.32f,.28f),clrBody=color(.14f,.26f,.36f),clrSub=color(.42f,.55f,.66f);
    if(listPage){
        int validCount=0;for(auto&r:organizeRules)if(r.valid)++validCount;
        s.text(L"规则列表（data/rules）",box(28,y,w-56,20),11,color(.12f,.24f,.35f),true);y+=22;
        if(organizeRules.empty()){s.text(L"还没有规则文件。把 *.json 规则放进 data/rules 后点「重新加载规则」。",box(32,y,w-64,24),11,clrSub);y+=30;}
        for(auto&r:organizeRules){
            float ch=r.valid?106.f:60.f;auto card=box(22,y,w-44,ch);
            s.fill(card,color(.88f,.96f,1,.62f),10);s.stroke(card,r.valid?color(.6f,.76f,.87f,.28f):color(.9f,.45f,.4f,.55f),10,1.f);
            if(!r.valid){
                s.text(wide(r.name)+L"  ·  规则无效",box(36,y+6,w-72,22),12,color(.75f,.30f,.27f),true);
                s.text(L"原因: "+wide(r.error),box(36,y+31,w-72,20),10,color(.75f,.30f,.27f));y+=ch+8;continue;
            }
            s.text(wide(r.name)+L"  ·  "+wide(r.id)+(r.enabled?L"":L"  ·  已停用"),box(36,y+5,w-160,22),12,clrBody,true);
            std::wstring scopeLine=L"范围: ";for(size_t i=0;i<r.scope.size();++i){if(i)scopeLine+=L" ; ";scopeLine+=r.scope[i];}scopeLine+=r.recursive?L"  ·  含子文件夹":L"  ·  仅当前文件夹";
            s.text(scopeLine,box(36,y+27,w-180,18),10,clrSub);
            std::wstring matchLine=L"匹配: ";bool any=false;for(size_t i=0;i<r.ext.size();++i){if(i)matchLine+=L" ";matchLine+=r.ext[i];any=true;}
            if(r.hasNameRegex){if(any)matchLine+=L" · ";matchLine+=L"regex "+r.nameRegex;any=true;}if(r.hasGlob){if(any)matchLine+=L" · ";matchLine+=L"glob "+r.globPattern;any=true;}
            if(r.minSize>=0||r.maxSize>=0){if(any)matchLine+=L" · ";matchLine+=L"size";any=true;}if(r.olderThanDays>=0||r.newerThanDays>=0){if(any)matchLine+=L" · ";matchLine+=L"时间范围";}
            s.text(matchLine,box(36,y+45,w-180,18),10,clrSub);
            std::wstring actionLine=L"动作: "+wide(r.actionType)+(r.actionType=="move"?L" → "+r.dirTemplate:L" → "+r.nameTemplate)+L"  ·  冲突: "+wide(r.onConflict);
            s.text(actionLine,box(36,y+63,w-180,18),10,accent());
            s.text(r.description.empty()?L"手写规则":wide(r.description),box(36,y+82,w-150,18),10,clrSub);
            auto btn=box(w-26-98,y+36,98,32);s.fill(btn,accent(.16f),8);s.stroke(btn,accent(.55f),8,1.f);s.text(L"预览整理",btn,11,color(.12f,.26f,.39f),true,DWRITE_TEXT_ALIGNMENT_CENTER);
            std::string id=r.id;bool enabled=r.enabled;
            optionHits.emplace_back(btn,[this,id,enabled]{if(!enabled){message(L"该规则已停用（enabled=false），可编辑规则文件后重新加载");return;}organizeStartPreview(id);});
            y+=ch+8;
        }
        if(!organizeRuleErrors.empty()){s.text(L"规则加载问题："+wide(organizeRuleErrors),box(28,y+2,w-56,30),10,clrWarn);y+=32;}
    }else{
        // Preview (stage 1) or execution / undo report (stages 2,3).
        const bool report=(organizeStage!=1);const auto&items=report?organizeReport:organizePlan.items;
        if(!report&&organizeBusy){s.text(L"正在扫描… 请稍候",box(36,y+30,w-72,32),13,clrBody,true);y+=70;}
        else if(!report&&!organizePlan.ok){s.text(L"未生成可执行计划",box(36,y+20,w-72,28),13,color(.75f,.30f,.27f),true);s.text(organizePlan.error,box(36,y+52,w-72,60),11,color(.75f,.30f,.27f));y+=120;}
        else if(items.empty()){s.text(report?L"没有产生任何文件操作。":L"规则范围内没有发现匹配的文件。",box(36,y+26,w-72,30),12,clrBody);y+=70;}
        int plannedShown=0;
        for(auto&it:items){
            float rh=48.f;auto row=box(22,y,w-44,rh);s.fill(row,color(.88f,.96f,1,.50f),8);
            bool bad=it.skipped||it.status.find(L"失败")!=std::wstring::npos||it.status.find(L"跳过")!=std::wstring::npos;
            s.text(it.from,box(34,y+4,w-68,18),10,clrBody);
            if(report){s.text(L"→ "+it.to,box(34,y+22,w-220,18),10,clrSub);s.text(it.status,box(w-206,y+22,170,18),10,bad?color(.75f,.30f,.27f):accent(),true,DWRITE_TEXT_ALIGNMENT_TRAILING);}
            else if(bad){s.text(it.status,box(34,y+22,w-68,18),10,color(.75f,.30f,.27f),true);}
            else{s.text(L"→ "+it.to,box(34,y+22,w-68,18),10,accent());}
            y+=rh+5;if(!report&&!bad)++plannedShown;
        }
        y+=6;
    }
    float contentEnd=y;
    optionsMaxScroll=std::max(0,(int)std::ceil(contentEnd-contentBottom));
    for(size_t i=contentStart;i<optionHits.size();++i){auto&hit=optionHits[i].first;hit.top-=optionsScroll;hit.bottom-=optionsScroll;if(hit.bottom<=78.f||hit.top>=contentBottom)hit={};}
    s.dc->SetTransform(D2D1::Matrix3x2F::Identity());s.dc->PopAxisAlignedClip();

    s.line(22,fy,w-22,fy,color(.6f,.76f,.87f,.3f));
    if(listPage){
        if(organizeLastOp.valid){
            std::wstring t=L"最近操作："+organizeLastOp.ruleName+L" · "+organizeLastOp.timeText+L" · 成功 "+std::to_wstring(organizeLastOp.ok)+L" / 跳过 "+std::to_wstring(organizeLastOp.skipped)+L" / 失败 "+std::to_wstring(organizeLastOp.failed)+L" · "+organizeLastOp.statusText;
            s.text(t,box(26,fy+7,w-52,22),11,clrBody,true);
        }else s.text(L"最近操作：还没有整理记录。规则不会自动运行，只有在你预览并确认后才会移动或重命名文件。",box(26,fy+7,w-52,22),11,clrBody);
        float bw=(w-44-16)/3.f;
        auto fb=[&](int idx,const std::wstring&label,bool enabled,std::function<void()>fn){auto r=box(22+idx*(bw+8),fy+36,bw,31);s.fill(r,color(.88f,.96f,1,.74f),7);s.stroke(r,color(.6f,.76f,.87f,.32f),7,1.f);s.text(label,r,11,enabled?color(.2f,.37f,.52f):color(.62f,.7f,.78f),false,DWRITE_TEXT_ALIGNMENT_CENTER);if(enabled)optionHits.emplace_back(r,std::move(fn));};
        fb(0,L"重新加载规则",!organizeBusy,[this]{organizeRulesReload();organizeRefreshLastOp();optionsScroll=0;paint(options);});
        fb(1,L"打开规则目录",true,[this]{fs::create_directories(data/L"rules");launch((data/L"rules").wstring());});
        fb(2,organizeLastOp.pending>0?L"撤销最近一次（"+std::to_wstring(organizeLastOp.pending)+L" 项）":L"撤销最近一次",!organizeBusy&&organizeLastOp.valid&&organizeLastOp.pending>0,[this]{organizeStartUndo();});
        s.text(L"规则文件位于 data/rules/*.json；每个规则需包含 scope、match 与 action（move 目标目录模板 / rename 文件名模板），非对应字段见 docs/organize.md。",box(24,fy+75,w-48,18),9,clrSub);
        s.text(L"安全约定：只处理规则范围内的普通文件；跳过隐藏/系统文件与重解析点；目标同名时按 onConflict 跳过或自动加 (2)；不覆盖已有文件。",box(24,fy+95,w-48,18),9,clrSub);
    }else{
        float bw=(w-44-16)/3.f;
        auto fb=[&](int idx,const std::wstring&label,bool enabled,std::function<void()>fn){auto r=box(22+idx*(bw+8),fy+10,bw,32);s.fill(r,enabled?accent(.16f):color(.88f,.96f,1,.55f),8);s.stroke(r,enabled?accent(.5f):color(.6f,.76f,.87f,.25f),8,1.f);s.text(label,r,11,enabled?color(.12f,.26f,.39f):color(.62f,.7f,.78f),enabled,DWRITE_TEXT_ALIGNMENT_CENTER);if(enabled)optionHits.emplace_back(r,std::move(fn));};
        if(organizeStage==1){
            fb(0,L"返回规则列表",!organizeBusy,[this]{organizeStage=0;organizeReport.clear();optionsScroll=0;paint(options);});
            fb(1,L"重新扫描预览",!organizeBusy&&!organizePlan.ruleId.empty(),[this]{std::string id=organizePlan.ruleId;organizeStartPreview(id);});
            int ready=organizePlan.ok?organizePlan.okCount():0;
            fb(2,L"确认执行（"+std::to_wstring(ready)+L" 项）",!organizeBusy&&organizePlan.ok&&ready>0,[this]{organizeStartExecute();});
            s.text(L"确认后会把上面每一行“→ 目标”真正移动或重命名，并写入 data/organize/ops 的撤销日志；关闭窗口不会执行。",box(24,fy+53,w-48,18),9,clrSub);
            s.text(L"执行前会再次检查源文件与目标；预览后文件发生变化的目标会被跳过。移动后目标目录中不存在的父目录会自动创建。",box(24,fy+73,w-48,18),9,clrSub);
        }else if(organizeStage==2){
            fb(0,L"返回整理首页",!organizeBusy,[this]{organizeStage=0;organizeReport.clear();organizeRefreshLastOp();optionsScroll=0;paint(options);});
            fb(1,L"查看撤销说明",false,[]{});
            fb(2,L"撤销本次整理（"+std::to_wstring(organizeLastOp.pending)+L" 项）",!organizeBusy&&organizeLastOp.valid&&organizeLastOp.pending>0,[this]{organizeStartUndo(organizeLastOp.opId);});
            s.text(L"每次成功移动都先写日志再改文件；撤销按逆序把文件移回原位。若原位置已有同名文件或目标已被改动，对应项会跳过并在结果里列出。",box(24,fy+53,w-48,18),9,clrSub);
            s.text(L"撤销只恢复本工具记录为成功的文件移动；整理时新建的空文件夹会保留。关闭窗口后仍可在整理首页的「撤销最近一次」找回。",box(24,fy+73,w-48,18),9,clrSub);
        }else{
            fb(0,L"返回整理首页",!organizeBusy,[this]{organizeStage=0;organizeReport.clear();organizeRefreshLastOp();optionsScroll=0;paint(options);});
            fb(1,L"打开撤销日志目录",!organizeBusy,[this]{fs::create_directories(data/L"organize"/L"ops");launch((data/L"organize"/L"ops").wstring());});
            fb(2,L"完成",!organizeBusy,[this]{organizeStage=0;organizeReport.clear();organizeRefreshLastOp();optionsScroll=0;paint(options);});
            s.text(L"撤销结果已写入日志。重复点击撤销只会处理尚未撤销的记录；原位置被新文件占用时对应文件保留在整理后的位置。",box(24,fy+53,w-48,18),9,clrSub);
            s.text(L"若需要移动那些被跳过的文件，请先处理原位置的同名文件，再手动移回。",box(24,fy+73,w-48,18),9,clrSub);
        }
    }
}
