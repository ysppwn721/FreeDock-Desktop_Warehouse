// DesktopVault Plugin Engine 2.0 — native plugin management page (shown in the
// settings window). Lists built-in extensions, schema-2 local packages and
// legacy v1 scripts; toggles write the manifest and take effect immediately.

void pluginSetEnabled(const std::string&id,bool enabled){
    const auto*it=pluginFind(id);if(!it)return;
    if(!it->valid){message(L"插件清单无效："+wide(it->error));paint(options);return;}
    std::string name=it->name;fs::path manifest=it->manifestPath;
    try{
        Json j=Json::parse(readFile(manifest));if(!j.object())throw std::runtime_error("清单不是 JSON 对象");
        j["enabled"]=enabled;atomicWrite(manifest,j.dump()+"\n");
    }catch(const std::exception&e){message(L"写入插件清单失败："+wide(e.what()));paint(options);return;}
    pluginRefresh();
    const auto*now=pluginFind(id);
    log(std::string("plugin ")+(enabled?"enabled ":"disabled ")+id);
    if(enabled&&now&&!now->conflict.empty())message(L"插件已启用，但"+wide(now->conflict));
    else message((enabled?L"已启用插件：" : L"已停用插件：")+wide(name));
    if(panel.h&&IsWindowVisible(panel.h)&&!launchpad)filter();else dump();
    if(options.h)paint(options);
}
void pluginSetLegacyEnabled(const std::wstring&id,bool enabled){
    auto it=std::find_if(legacyPlugins.begin(),legacyPlugins.end(),[&](const dvplugin::LegacyPlugin&l){return l.id==id;});
    if(it==legacyPlugins.end())return;
    fs::path file=it->file;std::wstring title=it->title;
    try{
        Json j=Json::parse(readFile(file));if(!j.object())throw std::runtime_error("清单不是 JSON 对象");
        j["enabled"]=enabled;atomicWrite(file,j.dump()+"\n");
    }catch(const std::exception&e){message(L"写入旧版插件清单失败："+wide(e.what()));paint(options);return;}
    reloadLocalExtensions(true);pluginRefresh();log(std::string("legacy plugin ")+(enabled?"enabled ":"disabled ")+utf8(id));
    message((enabled?L"已启用旧版脚本插件：" : L"已停用旧版脚本插件：")+title);
    if(panel.h&&IsWindowVisible(panel.h)&&!launchpad)filter();else dump();
    if(options.h)paint(options);
}
void pluginReloadAll(){
    reloadLocalExtensions(true);pluginRefresh();
    int local=0;for(auto&p:pluginCatalog)if(p.valid)++local;
    message(L"插件已重新加载：本地 "+std::to_wstring(local)+L" 个 · 旧版脚本 "+std::to_wstring(legacyPlugins.size())+L" 个");
    if(panel.h&&IsWindowVisible(panel.h)&&!launchpad)filter();else dump();
    if(options.h)paint(options);
}
void pluginResultMenu(const Entry&e){
    const dvplugin::ResultItem*item=nullptr;const dvplugin::PluginInfo*p=nullptr;int index=-1;
    if(!pluginResultByPath(e.path,item,index,p)||!item)return;
    dvplugin::ResultItem copy=*item;
    std::vector<std::pair<std::wstring,int>> rows;int row=100;
    for(auto&a:copy.actions){rows.emplace_back(a.label,row++);}
    if(rows.empty())rows.emplace_back(L"复制标题",100);
    int id=popup(panel,rows);
    if(id>=100&&id<100+(int)copy.actions.size()){pluginActivateResult(e.path,utf8(copy.actions[(size_t)(id-100)].id));}
    else if(id==100&&copy.actions.empty()){pluginCopyResult(copy.title,true);}
}
void drawPluginManager(Surface&s){
    float w=s.width(),h=s.height();s.glass(box(1,1,w-2,h-2),17,.99f);optionHits.clear();pluginEnsureFresh();
    int total=0,enabledCount=0;
    for(auto&p:smartPluginTable()){++total;if(pluginEnabled(p.id))++enabledCount;}
    for(auto&p:pluginCatalog)if(p.valid){++total;if(p.enabled&&p.conflict.empty())++enabledCount;}
    for(auto&l:legacyPlugins){++total;if(l.enabled)++enabledCount;}
    s.text(L"插件与扩展",box(26,14,w-260,38),20,color(.14f,.28f,.41f),true);
    s.text(L"已启用 "+std::to_wstring(enabledCount)+L" / "+std::to_wstring(total)+L"  ·  点击开关启用或停用，写入对应清单并立即生效",box(26,50,w-250,24),11,color(.42f,.55f,.66f));
    auto back=box(w-148,18,112,30);s.fill(back,color(.85f,.94f,1,.70f),7);
    s.text(L"‹ 返回设置",back,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    optionHits.emplace_back(back,[this]{optionsPluginsPage=false;optionsScroll=0;paint(options);});
    auto closeBtn=box(w-42,12,34,36);s.text(L"×",closeBtn,20,color(.14f,.28f,.41f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    optionHits.emplace_back(closeBtn,[this]{ShowWindow(options.h,SW_HIDE);});

    const float contentTop=82.f,contentBottom=h-162.f;
    s.dc->PushAxisAlignedClip(box(12,76,w-24,contentBottom-76),D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);
    s.dc->SetTransform(D2D1::Matrix3x2F::Translation(0,(float)-optionsScroll));
    size_t contentStart=optionHits.size();float y=contentTop;
    auto drawToggleButton=[&](float yy,bool on,std::function<void()>fn){
        auto r=box(w-26-82,yy,82,28);s.fill(r,on?accent(.18f):color(.88f,.96f,1,.74f),8);s.stroke(r,on?accent(.55f):color(.6f,.76f,.87f,.32f),8,1.f);
        s.text(on?L"已启用":L"已停用",r,10,on?color(.12f,.26f,.39f):color(.42f,.55f,.66f),on,DWRITE_TEXT_ALIGNMENT_CENTER);
        optionHits.emplace_back(r,std::move(fn));
    };
    // Built-in extensions
    s.text(L"内置扩展",box(28,y,w-56,22),12,color(.17f,.32f,.45f),true);y+=26;
    for(auto&p:smartPluginTable()){
        auto r=box(22,y,w-44,58);s.fill(r,color(.88f,.96f,1,.62f),10);s.stroke(r,color(.6f,.76f,.87f,.28f),10,1.f);
        s.text(std::wstring(p.name)+L"  v"+p.version+L"  ·  "+p.id,box(36,y+5,w-160,22),12,color(.14f,.28f,.41f),true);
        s.text(p.desc,box(36,y+29,w-160,20),10,color(.42f,.55f,.66f));
        std::wstring id=p.id;bool on=pluginEnabled(id);
        drawToggleButton(y+15,on,[this,id]{togglePlugin(id);if(options.h)paint(options);});
        y+=65;
    }
    y+=4;
    // Schema 2 packages
    s.text(L"本地插件（data/packages · 协议 2.0）",box(28,y,w-56,22),12,color(.17f,.32f,.45f),true);y+=26;
    if(pluginCatalog.empty()){s.text(L"还没有本地插件。运行 tools\\new-plugin.ps1 生成一个，或把插件文件夹放进 data\\packages。",box(36,y,w-70,24),11,color(.42f,.55f,.66f));y+=34;}
    for(auto&p:pluginCatalog){
        bool good=p.valid;float ch=good?68.f:58.f;auto r=box(22,y,w-44,ch);
        s.fill(r,color(.88f,.96f,1,.62f),10);s.stroke(r,good?color(.6f,.76f,.87f,.28f):color(.9f,.45f,.4f,.55f),10,1.f);
        std::wstring name=good?wide(p.name):fs::path(p.dir).filename().wstring();
        if(good){
            std::wstring meta=wide(p.name)+L"  v"+wide(p.version)+L"  ·  "+wide(p.id);
            s.text(meta,box(36,y+5,w-160,22),12,color(.14f,.28f,.41f),true);
            std::wstring line=L"触发词: ";
            for(size_t i=0;i<p.prefixes.size();++i){if(i)line+=L" / ";line+=L"“"+wide(p.prefixes[i])+L"”";}
            if(!p.author.empty())line+=L"  ·  "+wide(p.author);
            s.text(line,box(36,y+26,w-150,18),10,accent());
            if(!p.conflict.empty())s.text(L"冲突: "+wide(p.conflict),box(36,y+45,w-150,18),10,color(.86f,.32f,.28f));
            else s.text(p.description.empty()?L"新协议本地插件":wide(p.description),box(36,y+45,w-150,18),10,color(.42f,.55f,.66f));
            std::string id=p.id;bool next=!p.enabled;
            drawToggleButton(y+19,p.enabled&&p.conflict.empty(),[this,id,next]{pluginSetEnabled(id,next);});
            if(p.enabled&&!p.conflict.empty())s.text(L"已启用 · 被跳过",box(w-26-110,y+46,110,18),9,color(.86f,.32f,.28f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
        }else{
            s.text(name+L"  ·  清单无效",box(36,y+5,w-80,22),12,color(.75f,.30f,.27f),true);
            s.text(L"原因: "+wide(p.error),box(36,y+30,w-70,20),10,color(.75f,.30f,.27f));
        }
        y+=ch+8;
    }
    y+=4;
    // Legacy v1 scripts
    s.text(L"旧版脚本插件（data/plugins · 兼容模式）",box(28,y,w-56,22),12,color(.17f,.32f,.45f),true);y+=26;
    if(legacyPlugins.empty()){s.text(L"没有旧版脚本插件。",box(36,y,w-70,24),11,color(.42f,.55f,.66f));y+=32;}
    for(auto&l:legacyPlugins){
        auto r=box(22,y,w-44,60);s.fill(r,color(.88f,.96f,1,.62f),10);s.stroke(r,color(.6f,.76f,.87f,.28f),10,1.f);
        s.text(l.title+L"  ·  "+l.id,box(36,y+5,w-160,22),12,color(.14f,.28f,.41f),true);
        s.text(L"触发词 “"+l.prefix+L"” · stdout 文本写入剪贴板 · 建议迁移到协议 2.0",box(36,y+28,w-150,22),10,color(.42f,.55f,.66f));
        std::wstring id=l.id;bool next=!l.enabled;
        drawToggleButton(y+16,l.enabled,[this,id,next]{pluginSetLegacyEnabled(id,next);});
        y+=68;
    }
    y+=6;float contentEnd=y;
    optionsMaxScroll=std::max(0,(int)std::ceil(contentEnd-contentBottom));
    for(size_t i=contentStart;i<optionHits.size();++i){auto&hit=optionHits[i].first;hit.top-=optionsScroll;hit.bottom-=optionsScroll;if(hit.bottom<=78.f||hit.top>=contentBottom)hit={};}
    s.dc->SetTransform(D2D1::Matrix3x2F::Identity());s.dc->PopAxisAlignedClip();

    float fy=h-158.f;s.line(22,fy,w-22,fy,color(.6f,.76f,.87f,.3f));
    float bw=(w-44-16)/3.f;
    auto footerButton=[&](int index,const std::wstring&label,std::function<void()>fn){
        auto r=box(22+index*(bw+8),fy+10,bw,30);s.fill(r,color(.88f,.96f,1,.74f),7);s.stroke(r,color(.6f,.76f,.87f,.32f),7,1.f);
        s.text(label,r,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);optionHits.emplace_back(r,std::move(fn));
    };
    footerButton(0,L"重新加载插件",[this]{pluginReloadAll();});
    footerButton(1,L"打开插件目录",[this]{fs::create_directories(data/L"packages");launch((data/L"packages").wstring());});
    footerButton(2,L"打开开发文档",[this]{fs::path doc=root/L"docs"/L"plugins.md";if(fs::exists(doc))launch(doc.wstring());else launch((root/L"tools"/L"new-plugin.ps1").wstring());});
    s.text(L"新建插件：tools\\new-plugin.ps1 -Id demo -Name “我的插件” -Prefix “demo ”；协议见 docs\\plugins.md。",box(24,fy+47,w-48,18),9,color(.42f,.56f,.66f));
    if(!pluginScanErrors.empty())s.text(L"加载问题："+dvplugin::clipWide(wide(pluginScanErrors),90),box(24,fy+67,w-48,18),9,color(.86f,.32f,.28f));
    else s.text(L"本地插件以子进程运行，请求走 stdin、响应走 stdout；启用前请确认插件来源。",box(24,fy+67,w-48,18),9,color(.42f,.56f,.66f));
}
