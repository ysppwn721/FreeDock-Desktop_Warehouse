static uint64_t launchpadShortcutStamp(){
    uint64_t stamp=0;
    std::vector<std::wstring> roots={known(FOLDERID_StartMenu),known(FOLDERID_CommonStartMenu),known(FOLDERID_Desktop),known(FOLDERID_PublicDesktop)};
    auto fold=[&](const fs::path&dir){
        std::error_code ec;auto t=fs::last_write_time(dir,ec);if(ec)return;
        uint64_t v=(uint64_t)t.time_since_epoch().count();
        stamp^=v+0x9e3779b97f4a7c15ULL+(stamp<<6)+(stamp>>2);
    };
    for(auto&base:roots){
        if(base.empty())continue;
        fold(fs::path(base));fold(fs::path(base)/L"Programs");
    }
    return stamp;
}
    void scanApps(){
        if(appsBusy||quitting)return;cancelAppDrag();appsBusy=true;paint(panel);
        worker.add([this]{auto at=now();std::vector<InstalledApp> result;try{result=scanInstalledApps();}catch(const std::exception&e){auto error=wide(e.what());post([this,error]{appsBusy=false;message(L"读取应用列表失败："+error);});return;}auto signature=launchpadShortcutStamp();int elapsed=(int)(now()-at);post([this,result=std::move(result),elapsed,signature]()mutable{
            cancelAppDrag();applications=std::move(result);appsBusy=false;appsLoaded=true;appsScannedAt=now();appScanMs=elapsed;appScanStamp=signature;filterApps();merge();dump();
        });});
    }
    const InstalledApp* installedApp(const std::wstring&path)const{auto key=pathKey(path);for(auto&a:applications){if(pathKey(a.entry.path)==key)return &a;for(auto&alias:a.aliases)if(pathKey(alias)==key)return &a;}return nullptr;}
    bool appPinned(const InstalledApp&a){if(inArray("dockPins",a.entry.path))return true;for(auto&alias:a.aliases)if(inArray("dockPins",alias))return true;return false;}
    double appLastOpened(const InstalledApp&a)const{const auto&history=static_cast<const Json&>(settings)["lastOpened"];double at=history[utf8(a.entry.path)].num();for(auto&alias:a.aliases)at=std::max(at,history[utf8(alias)].num());return at;}
    // 常用应用: launch counts recorded by the launchpad itself; apps opened before
    // counting existed (or through other entry points) still count via lastOpened.
    double appLaunchCount(const InstalledApp&a)const{const auto&counts=static_cast<const Json&>(settings)["appLaunchCounts"];double n=counts[utf8(a.entry.path)].num();for(auto&alias:a.aliases)n+=counts[utf8(alias)].num();return n;}
    double appFrequentScore(const InstalledApp&a)const{double c=appLaunchCount(a);if(c<=0)return 0.0;double at=0;for(auto&alias:a.aliases)at=std::max(at,static_cast<const Json&>(settings)["lastOpened"][utf8(alias)].num(0));if(!at)at=appLastOpened(a);return vaultmeta::frequentScore(c,at,static_cast<double>(timestamp()));}
    static constexpr int frequentAppLimit=12;
    void pinApplication(const InstalledApp&a){bool pinned=appPinned(a);auto&pins=settings["dockPins"].items();if(pinned){auto matches=[&](const std::wstring&p){if(pathKey(p)==pathKey(a.entry.path))return true;for(auto&alias:a.aliases)if(pathKey(p)==pathKey(alias))return true;return false;};pins.erase(std::remove_if(pins.begin(),pins.end(),[&](const Json&pin){return matches(wide(pin.str()));}),pins.end());}else pins.push_back(utf8(a.entry.path));save();loadPins();filterApps();}
    const LaunchpadFolder* appTileFolder(int tile)const{return tile<0&&-tile<=(int)appLayout.folders.size()?&appLayout.folders[-tile-1]:nullptr;}
    std::wstring appTileKey(int tile)const{if(auto f=appTileFolder(tile))return f->id;return tile>=0&&tile<(int)applications.size()?applications[tile].identity:L"";}
    std::wstring appViewKey(int pos)const{return pos>=0&&pos<(int)appVisible.size()?appTileKey(appVisible[pos]):L"";}
    int appHit(float x,float y)const{auto it=gridHits.find(2);if(it!=gridHits.end())for(auto&hit:it->second)if(contains(hit.rect,x,y))return hit.index;return -1;}
    bool appCanArrange()const{return appSection==L"all"&&query.empty();}
    void cancelAppDrag(bool repaint=true){bool had=!appDragKey.empty();if(had)appIgnoreRelease=true;appDragKey.clear();appDragFolder.clear();appDropKey.clear();appDragging=appDropMerge=appDragDirty=false;appDropAt=appEdgeAt=0;appEdge=0;if(had&&GetCapture()==panel.h)ReleaseCapture();if(had&&repaint)paint(panel);}
    void filterApps(bool reset=true){
        cancelAppDrag(false);appIndices.clear();std::vector<std::wstring> keys;for(size_t i=0;i<applications.size();++i){appIndices[applications[i].identity]=(int)i;keys.push_back(applications[i].identity);}appLayout.sync(keys);
        if(!appFolder.empty()&&!appLayout.folder(appFolder))appFolder.clear();appVisible.clear();auto needle=lower(query);
        auto append=[&](const std::wstring&key){auto it=appIndices.find(key);if(it==appIndices.end())return;auto&a=applications[it->second];bool match=appSection==L"all"||appSection==L"pinned"&&appPinned(a)||appSection==L"recent"&&appLastOpened(a)>0||appSection==L"group:"+a.group;if(match&&(needle.empty()||vaultmeta::matchScore(a.entry.name,query)>0||a.search.find(needle)!=std::wstring::npos))appVisible.push_back(it->second);};
        if(auto f=appLayout.folder(appFolder)){for(auto&key:f->apps)append(key);}
        else for(auto&key:appLayout.order){if(auto f=appLayout.folder(key)){if(appCanArrange())appVisible.push_back(-(int)(f-appLayout.folders.data())-1);else for(auto&child:f->apps)append(child);}else append(key);}
        if(appSection==L"recent")std::stable_sort(appVisible.begin(),appVisible.end(),[this](int a,int b){return appLastOpened(applications[a])>appLastOpened(applications[b]);});
        if(appSection==L"frequent"){
            // 常用应用: independent of the layout order; ranked by how often the
            // app was launched from the launchpad, ties broken by last launch.
            appVisible.clear();
            for(size_t i=0;i<applications.size();++i){auto&a=applications[i];if(appFrequentScore(a)<=0)continue;if(!needle.empty()&&a.search.find(needle)==std::wstring::npos&&vaultmeta::matchScore(a.entry.name,query)==0)continue;appVisible.push_back((int)i);}
            std::stable_sort(appVisible.begin(),appVisible.end(),[this](int a,int b){double sa=appFrequentScore(applications[a]),sb=appFrequentScore(applications[b]);if(std::abs(sa-sb)>1e-9)return sa>sb;return appLastOpened(applications[a])>appLastOpened(applications[b]);});
            if((int)appVisible.size()>frequentAppLimit)appVisible.resize(frequentAppLimit);
        }
        if(!query.empty()&&appFolder.empty()&&appSection!=L"frequent"){
            // Relevance ordering while typing: exact/prefix/substring/pinyin/subsequence.
            std::stable_sort(appVisible.begin(),appVisible.end(),[this](int a,int b){
                int qa=a>=0?vaultmeta::matchScore(applications[a].entry.name,query):0;
                int qb=b>=0?vaultmeta::matchScore(applications[b].entry.name,query):0;
                if(qa!=qb)return qa>qb;return false;
            });
        }
        if(reset)appPage=0;appPage=std::clamp(appPage,0,appPages()-1);appSelected=appVisible.empty()?-1:std::min(appPage*appPageSize,(int)appVisible.size()-1);gridZoom.clear();if(launchpad)paint(panel);
    }
    void saveAppLayout(){settings["launchpadLayout"]=appLayout.json();save();filterApps(false);}
    void selectAppKey(const std::wstring&key){for(int i=0;i<(int)appVisible.size();++i)if(appViewKey(i)==key){appSelected=i;appPage=i/appPageSize;break;}paint(panel);}
    void appSectionSelect(const std::wstring&id){appFolder.clear();appSection=id;filterApps();}
    void setPanelMode(bool apps){
        cancelAppDrag();launchpad=apps;appFolder.clear();query.clear();if(search){SetWindowTextW(search,L"");SendMessageW(search,EM_SETCUEBANNER,TRUE,(LPARAM)(apps?L"搜索应用名称、分类…":L"搜索桌面、书签；> 系统命令 · f 文件索引 · = 计算"));if(IsWindowVisible(panel.h))SetFocus(search);}
        if(apps){filterApps();if(!appsLoaded||now()-appsScannedAt>600000||appScanStamp!=launchpadShortcutStamp())scanApps();}else{ensureBookmarks();filter();}paint(panel);
    }
    void showLaunchpad(){togglePanel(true);}
    int appPages()const{return std::max(1,((int)appVisible.size()+appPageSize-1)/appPageSize);}
    void appPageStep(int step){int next=std::clamp(appPage+step,0,appPages()-1);if(next==appPage)return;appPage=next;appSelected=appPage*appPageSize;gridZoom.clear();paint(panel);}
    void openAppFolder(const std::wstring&id){if(!appLayout.folder(id))return;appSection=L"all";appFolder=id;query.clear();if(search)SetWindowTextW(search,L"");filterApps();SetFocus(panel.h);}
    void appBack(){auto key=appFolder;appFolder.clear();query.clear();if(search)SetWindowTextW(search,L"");filterApps();selectAppKey(key);SetFocus(panel.h);}
    std::wstring appFolderName(const std::wstring&caption,const std::wstring&value){cancelAppDrag();EnableWindow(panel.h,FALSE);auto result=ask(caption,value);EnableWindow(panel.h,TRUE);SetForegroundWindow(panel.h);SetFocus(panel.h);return LaunchpadLayout::name(result);}
    void newAppFolder(const std::wstring&member={}){auto title=appFolderName(L"新建启动台文件夹",L"新建文件夹");if(title.empty())return;auto id=appLayout.create(title);if(id.empty()){message(L"文件夹数量已达上限");return;}if(!member.empty())appLayout.move(member,id);saveAppLayout();openAppFolder(id);}
    void renameAppFolder(const std::wstring&id){auto f=appLayout.folder(id);if(!f)return;auto title=appFolderName(L"重命名启动台文件夹",f->name);if(title.empty())return;if(appLayout.rename(id,title))saveAppLayout();}
    void dissolveAppFolder(const std::wstring&id){if(!appLayout.dissolve(id))return;if(appFolder==id)appFolder.clear();saveAppLayout();message(L"文件夹已解散，应用已保留");}
    void moveAppToFolder(const std::wstring&key){
        std::vector<std::pair<std::wstring,int>> rows;std::vector<std::wstring> ids;auto owner=appLayout.owner(key);for(auto&f:appLayout.folders)if(f.id!=owner){ids.push_back(f.id);rows.emplace_back(f.name,(int)ids.size());}
        if(rows.empty()){newAppFolder(key);return;}int id=popup(panel,rows);if(id>0&&id<=(int)ids.size()&&appLayout.move(key,ids[id-1]))saveAppLayout();
    }
    void removeAppFromFolder(const std::wstring&key){auto owner=appLayout.owner(key);if(!owner.empty()&&appLayout.move(key,{},owner,true)){saveAppLayout();message(L"已移回全部应用");}}
    void openApplication(int index){
        if(index<0||index>=(int)appVisible.size())return;int tile=appVisible[index];if(auto f=appTileFolder(tile)){openAppFolder(f->id);return;}Entry e=applications[tile].entry;
        openInstalledEntry(e);
    }
    void openInstalledEntry(const Entry&e){try{launchApplication(e.path);recordAppLaunch(e.path);save();hidePanel();}catch(const std::exception&e){message(wide(e.what()));}}
    void applicationMenu(float x,float y){
        cancelAppDrag();int selected=appHit(x,y);
        if(selected<0||selected>=(int)appVisible.size()){int id=popup(panel,{{L"新建文件夹",1},{L"刷新应用",2}});if(id==1)newAppFolder();if(id==2)scanApps();return;}
        appSelected=selected;int tile=appVisible[selected];
        if(auto f=appTileFolder(tile)){auto key=f->id;int id=popup(panel,{{f->name,0},{L"打开文件夹",1},{L"重命名",2},{L"解散文件夹（保留应用）",3}});if(id==1)openAppFolder(key);if(id==2)renameAppFolder(key);if(id==3)dissolveAppFolder(key);return;}
        InstalledApp chosen=applications[tile];Entry entry=chosen.entry;auto key=chosen.identity;
        bool shell=lower(entry.path).rfind(L"shell:",0)==0;std::vector<std::pair<std::wstring,int>> rows={{entry.name,0},{L"打开",1},{appPinned(chosen)?L"从 Dock 取消固定":L"固定到 Dock",2},{shell?L"在 Windows 应用中查看":L"在资源管理器中显示",3},{L"",0},{L"新建文件夹并移入…",4},{L"移入文件夹…",5}};
        if(!appLayout.owner(key).empty())rows.emplace_back(L"移出文件夹",6);rows.emplace_back(L"自定义图标…",7);rows.emplace_back(hasCustomIcon(entry.path)?L"恢复默认图标":L"当前使用默认图标",hasCustomIcon(entry.path)?8:0);std::vector<RecentFileInfo> recent=recentFilesForApp(chosen.target.appId,chosen.target.exe,entry.path);int id=popupWithRecent(panel,rows,L"最近文件",recent);if(id>=20000&&id-20000<(int)recent.size()){openRecentFile(recent[id-20000]);return;}if(id==7)chooseCustomIcon(entry.path,panel.h);if(id==8)restoreCustomIcon(entry.path);
        if(id==1)openInstalledEntry(entry);if(id==2)pinApplication(chosen);if(id==3){if(shell)launch(L"explorer.exe",L"shell:AppsFolder");else launch(L"explorer.exe",L"/select,"+quote(entry.path));}if(id==4)newAppFolder(key);if(id==5)moveAppToFolder(key);if(id==6)removeAppFromFolder(key);
    }
    bool appDragBegin(float x,float y){
        appIgnoreRelease=false;if(!appCanArrange())return false;int pos=appHit(x,y);if(pos<0)return false;cancelAppDrag();appIgnoreRelease=false;appDragKey=appViewKey(pos);appDragFolder=appFolder;appSelected=pos;appDragX=appPointerX=x;appDragY=appPointerY=y;SetFocus(panel.h);SetCapture(panel.h);paint(panel);return true;
    }
    void appDragHover(uint64_t n){
        auto previous=appDropKey;bool merged=appDropMerge;int pos=appHit(appPointerX,appPointerY);appDropKey=appViewKey(pos);bool center=false;
        if(appDropKey!=appDragKey&&pos>=0&&!LaunchpadLayout::folderKey(appDragKey)&&appFolder.empty())for(auto&hit:gridHits[2])if(hit.index==pos){auto r=hit.rect;center=std::abs(appPointerX-(r.left+r.right)/2)<25&&std::abs(appPointerY-(r.top+35))<27;break;}
        if(previous!=appDropKey||!center)appDropAt=0;if(center&&!appDropAt)appDropAt=n;appDropMerge=center&&n-appDropAt>=450;
        if(previous!=appDropKey||merged!=appDropMerge)appDragDirty=true;
    }
    void appDragMove(float x,float y){if(appDragKey.empty())return;appPointerX=x;appPointerY=y;if(!appDragging&&std::abs(x-appDragX)+std::abs(y-appDragY)<8)return;if(!appDragging)pacing(true);appDragging=true;appDragHover(now());appDragDirty=true;}
    void appDragTick(uint64_t n){
        if(!appDragging)return;appDragHover(n);float w=panel.surface->width(),h=panel.surface->height();int edge=0;
        if(appPointerY>112&&appPointerY<h-76){if(appPointerX>=195&&appPointerX<218)edge=-1;if(appPointerX>w-34&&appPointerX<w)edge=1;}
        if(appPointerY>=h-76&&appPointerY<h&&appPointerX>w-195&&appPointerX<w-40)edge=appPointerX<w-120?-1:1;
        if(edge!=appEdge){appEdge=edge;appEdgeAt=n;}if(edge&&n-appEdgeAt>=650){appPageStep(edge);appDropKey.clear();appDropAt=0;appDropMerge=false;appEdgeAt=n;}
        if(appDragDirty){appDragDirty=false;paint(panel);}
    }
    bool appDragEnd(float x,float y){
        if(appDragKey.empty()){bool ignore=appIgnoreRelease;appIgnoreRelease=false;return ignore;}appPointerX=x;appPointerY=y;if(appDragging)appDragHover(now());auto source=appDragKey,sourceFolder=appDragFolder,target=appDropKey;bool dragged=appDragging,merge=appDropMerge;cancelAppDrag();appIgnoreRelease=false;if(!dragged)return false;
        if(!sourceFolder.empty()&&(x>=0&&x<190&&y>=80&&y<200||x>=216&&x<330&&y>=77&&y<111)){
            if(appLayout.move(source,{},sourceFolder,true)){saveAppLayout();appBack();selectAppKey(source);}return true;
        }
        float w=panel.surface->width(),h=panel.surface->height();if(x<216||x>w-22||y<112||y>h-76)return true;bool changed=false;std::wstring selected=source;
        if(source==target)return true;
        if(merge&&appFolder.empty()){
            if(LaunchpadLayout::folderKey(target))changed=appLayout.move(source,target);
            else {auto id=appLayout.group(source,target);changed=!id.empty();if(changed)selected=id;}
        }else{
            bool after=false;int pos=appHit(x,y);if(pos>=0)for(auto&hit:gridHits[2])if(hit.index==pos){after=x>(hit.rect.left+hit.rect.right)/2;break;}
            if(target.empty()){int last=std::min((int)appVisible.size(),(appPage+1)*appPageSize)-1;target=appViewKey(last);after=true;if(target==source)target.clear();}
            changed=appLayout.move(source,appFolder,target,after);
        }
        if(changed){saveAppLayout();selectAppKey(selected);}
        return true;
    }
    void appKey(WPARAM k){
        if(k==VK_ESCAPE){if(!appDragKey.empty())cancelAppDrag();else if(!appFolder.empty())appBack();else hidePanel();return;}
        if(k==VK_BACK&&!appFolder.empty()){appBack();return;}
        if(k==VK_TAB||(GetKeyState(VK_CONTROL)&0x8000)&&k=='F'){SetFocus(search);if(k=='F')SendMessageW(search,EM_SETSEL,0,-1);return;}
        if(k=='N'&&(GetKeyState(VK_CONTROL)&0x8000)&&(GetKeyState(VK_SHIFT)&0x8000)){newAppFolder();return;}
        if(k==VK_F2){auto key=appViewKey(appSelected);if(LaunchpadLayout::folderKey(key))renameAppFolder(key);else if(!appFolder.empty())renameAppFolder(appFolder);return;}
        if(k==VK_DELETE&&!appFolder.empty()){removeAppFromFolder(appViewKey(appSelected));return;}
        if(k==VK_F5){scanApps();return;}if(k==VK_RETURN){openApplication(appSelected);return;}
        if(k==VK_PRIOR||k==VK_NEXT){appPageStep(k==VK_NEXT?1:-1);return;}
        if(appVisible.empty())return;
        int next=appSelected;if(k==VK_HOME)next=0;else if(k==VK_END)next=(int)appVisible.size()-1;else if(k==VK_LEFT)--next;else if(k==VK_RIGHT)++next;else if(k==VK_UP)next-=appCols;else if(k==VK_DOWN)next+=appCols;else return;
        appSelected=std::clamp(next,0,(int)appVisible.size()-1);appPage=appSelected/appPageSize;paint(panel);
    }
    bool routeSearchKey(const MSG&msg){
        if(panel.h&&IsWindowVisible(panel.h)&&!launchpad&&(msg.hwnd==search||msg.hwnd==panel.h)&&(msg.message==WM_KEYDOWN||msg.message==WM_SYSKEYDOWN)){
            if(msg.message==WM_KEYDOWN&&msg.wParam==VK_F1){smartPreviewOpen=!smartPreviewOpen;paint(panel);return true;}
            if(msg.message==WM_KEYDOWN&&msg.wParam==VK_F12&&(GetKeyState(VK_CONTROL)&0x8000)){toggleGameMode();return true;}
            if((msg.wParam=='G'||msg.wParam=='g')&&(msg.message==WM_SYSKEYDOWN||(GetKeyState(VK_MENU)&0x8000))){dialogJump();return true;}
        }
        if(msg.hwnd!=search||msg.message!=WM_KEYDOWN)return false;
        auto k=msg.wParam;
        bool appShortcut=launchpad&&(k==VK_PRIOR||k==VK_NEXT||k=='F'&&(GetKeyState(VK_CONTROL)&0x8000));
        if(k!=VK_RETURN&&k!=VK_ESCAPE&&k!=VK_DOWN&&k!=VK_UP&&k!=VK_F5&&!appShortcut)return false;
        if(launchpad&&(k==VK_DOWN||k==VK_UP))SetFocus(panel.h);
        key(panel,k);return true;
    }
    void dumpLaunchpad(Json&j){
        dumpInteraction(j);
        j["appFolder"]=utf8(appFolder);j["appFolders"]=(int)appLayout.folders.size();j["appDragging"]=appDragging;j["appDropMerge"]=appDropMerge;
        if(!safe)return;j["appLayout"]=appLayout.json();Json list=Json::Array{},tiles=Json::Array{};
        for(int tile:appVisible){Json info=Json::Object{};if(auto f=appTileFolder(tile)){info["name"]=utf8(f->name);info["path"]=utf8(f->id);info["identity"]=utf8(f->id);info["group"]="";info["folder"]=true;}
            else{auto&app=applications[tile];info["name"]=utf8(app.entry.name);info["path"]=utf8(app.entry.path);info["identity"]=utf8(app.identity);info["group"]=utf8(app.group);info["folder"]=false;}list.items().push_back(std::move(info));}
        for(auto&hit:gridHits[2]){if(hit.index<0||hit.index>=(int)appVisible.size())continue;auto r=hit.rect;Json v=Json::Object{};v["identity"]=utf8(appViewKey(hit.index));v["index"]=hit.index;v["x"]=(int)((r.left+r.right)/2*panel.scale);v["y"]=(int)((r.top+35)*panel.scale);v["left"]=(int)(r.left*panel.scale);v["right"]=(int)(r.right*panel.scale);tiles.items().push_back(std::move(v));}
        j["appResults"]=std::move(list);j["appTiles"]=std::move(tiles);
        // 常用应用 diagnostics: ranked list with launch counts.
        std::vector<std::pair<double,int>> ranked;for(size_t i=0;i<applications.size();++i){double sc=appFrequentScore(applications[i]);if(sc>0)ranked.emplace_back(sc,(int)i);}
        std::stable_sort(ranked.begin(),ranked.end(),[this](const std::pair<double,int>&a,const std::pair<double,int>&b){if(std::abs(a.first-b.first)>1e-9)return a.first>b.first;return appLastOpened(applications[a.second])>appLastOpened(applications[b.second]);});
        Json frequent=Json::Array{};for(size_t k=0;k<ranked.size()&&k<(size_t)frequentAppLimit;++k){auto&a=applications[ranked[k].second];Json v=Json::Object{};v["name"]=utf8(a.entry.name);v["path"]=utf8(a.entry.path);v["count"]=appLaunchCount(a);v["score"]=ranked[k].first;frequent.items().push_back(std::move(v));}
        j["appFrequent"]=frequent;j["appFrequentMax"]=ranked.empty()?0.0:ranked.front().first;j["appFrequentLimit"]=frequentAppLimit;
    }
    void drawLaunchpad(Surface&s){
        float w=s.width(),h=s.height();s.contentGlass((float)settings["panelOpacity"].num(.8));
        auto&hits=panelHits[2];auto&grid=gridHits[2];hits.clear();grid.clear();appFirstHit={};
        auto button=[&](D2D1_RECT_F r,const std::wstring&text,std::function<void()>f,bool active=false){s.fill(r,active?accent(.20f):color(.88f,.96f,1,.74f),7);s.text(text,r,11,active?color(.10f,.29f,.43f):color(.19f,.36f,.51f),active,DWRITE_TEXT_ALIGNMENT_CENTER);hits.emplace_back(r,std::move(f));};

        float tx=22;for(auto c:{color(1,.42f,.40f),color(1,.76f,.33f),color(.32f,.79f,.51f)}){s.fill(box(tx,23,12,12),c,6);tx+=20;}
        hits.emplace_back(box(17,18,39,23),[this]{hidePanel();});hits.emplace_back(box(57,18,19,23),[this]{showOptions();});
        s.text(L"应用启动台",box(94,12,190,40),17,color(.14f,.28f,.41f),true);
        auto field=box(302,19,std::max(120.f,w-550),32);
        bool fieldFocused=GetForegroundWindow()==panel.h;
        s.fill(field,color(.985f,.995f,1,1.f),7);
        s.stroke(field,fieldFocused?accent(.85f):color(.60f,.77f,.9f,.8f),7,fieldFocused?1.7f:1.1f);
        auto fieldText=box(312,19,field.right-field.left-20,32);
        if(query.empty())s.text(L"搜索应用名称、分类…",box(313,19,field.right-field.left-24,32),12,color(.42f,.55f,.66f,.95f));
        else{
            s.text(query,fieldText,12,color(.14f,.26f,.36f));
            if(fieldFocused){float tw=s.measureText(query,12,false),cw=fieldText.right-fieldText.left;float cx=fieldText.left+std::min(std::max(0.f,tw),std::max(0.f,cw-2));s.fill(box(cx,field.top+7,1.6f,field.bottom-field.top-14),color(.14f,.28f,.40f,.95f));}
        }
        hits.emplace_back(field,[this]{if(search)SetFocus(search);});
        button(box(w-222,17,48,29),appsBusy?L"扫描中":L"刷新",[this]{scanApps();});button(box(w-165,17,105,29),L"桌面仓库",[this]{setPanelMode(false);});button(box(w-42,17,26,29),L"×",[this]{hidePanel();});
        auto sectionButton=[&](float y,const std::wstring&id,const std::wstring&label){button(box(14,y,162,33),label,[this,id]{appSectionSelect(id);},appSection==id&&appFolder.empty());};
        sectionButton(86,L"all",L"全部应用");sectionButton(125,L"frequent",L"常用应用");sectionButton(164,L"pinned",L"已固定到 Dock");sectionButton(203,L"recent",L"最近打开");
        s.text(L"应用分类",box(27,247,145,26),10,color(.23f,.38f,.48f));
        std::map<std::wstring,int> groups;for(auto&a:applications)++groups[a.group];float y=274;
        for(auto&group:groups){if(y>h-139)break;sectionButton(y,L"group:"+group.first,group.first+L"  "+std::to_wstring(group.second));y+=37;}
        button(box(18,h-97,151,28),L"全部分类…",[this,groups]{std::vector<std::pair<std::wstring,int>> rows;int i=1;for(auto&g:groups)rows.emplace_back(g.first,i++);int id=popup(panel,rows);if(id>0&&id<=(int)groups.size()){auto it=groups.begin();std::advance(it,id-1);appSectionSelect(L"group:"+it->first);}});
        button(box(18,h-62,151,28),L"桌面仓库",[this]{setPanelMode(false);});s.line(190,80,190,h-35,color(.6f,.76f,.87f,.3f));
        float left=216,topY=118,area=w-left-28;
        if(auto f=appLayout.folder(appFolder)){
            auto id=f->id;button(box(left,79,105,27),L"‹ 全部应用",[this]{appBack();});
            button(box(left+116,79,std::max(100.f,area-300),27),f->name+L"  ✎",[this,id]{renameAppFolder(id);});
            button(box(w-194,79,165,27),L"解散文件夹（保留应用）",[this,id]{dissolveAppFolder(id);});
        }else{
            button(box(left,79,113,27),L"新建文件夹",[this]{newAppFolder();});
            s.caption(appCanArrange()?L"拖动排序 · 在图标中央停留片刻可合并":appSection==L"frequent"?L"常用应用 · 按启动台打开次数排序，最多显示 12 个":L"搜索包含文件夹内应用 · 在全部应用中拖动整理",box(left+126,79,std::max(1.f,area-126),27),10,DWRITE_TEXT_ALIGNMENT_LEADING);
        }
        appCols=std::max(1,(int)(area/112));float cellW=area/appCols,cellH=112;int rows=std::max(1,(int)((h-topY-76)/cellH));appPageSize=std::max(1,appCols*rows);appPage=std::clamp(appPage,0,appPages()-1);
        int offset=appPage*appPageSize;
        auto folderIcon=[&](const LaunchpadFolder&f,D2D1_RECT_F r){
            s.fill(r,color(.82f,.93f,1,.45f),12);s.stroke(r,color(1,1,1,.65f),12);float size=(r.right-r.left-16)/2;int n=0;
            for(auto&key:f.apps){auto it=appIndices.find(key);if(it==appIndices.end())continue;drawIcon(s,applications[it->second].entry.path,box(r.left+5+(n%2)*(size+6),r.top+5+(n/2)*(size+6),size,size));if(++n==4)break;}
            if(!n)s.symbol(0xE8B7,r,28,accent(.6f));
        };
        for(int j=0;j<appPageSize&&offset+j<(int)appVisible.size();++j){int index=offset+j,tile=appVisible[index];auto f=appTileFolder(tile);float x=left+(j%appCols)*cellW,y=topY+(j/appCols)*cellH;auto r=box(x+3,y,cellW-6,cellH-8);grid.push_back({index,r});if(j==0)appFirstHit=r;
            auto it=gridZoom.find({2,index});float zoom=it==gridZoom.end()?0.f:it->second;if(index==appSelected||zoom>0)s.fill(r,accent(.09f+.06f*zoom),10);
            float size=54*(1+.20f*zoom);auto iconRect=box(x+(cellW-size)/2,y+35-size/2,size,size);auto key=appTileKey(tile);
            if(f)folderIcon(*f,iconRect);else drawIcon(s,applications[tile].entry.path,iconRect);
            s.caption(f?f->name:applications[tile].entry.name,box(x+4,y+72,cellW-8,25));
            if(f){int count=0;for(auto&member:f->apps)if(appIndices.count(member))++count;s.caption(std::to_wstring(count),box(x+cellW-24,y+3,21,18),9);}
            else if(appPinned(applications[tile]))s.fill(box(x+cellW-16,y+7,4,4),accent(.85f),2);
            if(appDragging&&key==appDragKey)s.fill(r,color(.9f,.97f,1,.28f),10);
            if(appDragging&&key==appDropKey&&key!=appDragKey){if(appDropMerge){s.fill(r,accent(.18f),10);s.stroke(iconRect,accent(.9f),12);}else{float mark=appPointerX<(r.left+r.right)/2?r.left:r.right;s.line(mark,r.top+10,mark,r.bottom-10,accent(.9f));}}
            hits.emplace_back(r,[this,index]{openApplication(index);});
        }
        if(appDragging){auto ghost=box(appPointerX-25,appPointerY-25,50,50);if(auto f=appLayout.folder(appDragKey))folderIcon(*f,ghost);else{auto it=appIndices.find(appDragKey);if(it!=appIndices.end())drawIcon(s,applications[it->second].entry.path,ghost);}}
        if(appVisible.empty())s.caption(appsBusy?L"正在读取已安装应用…":!query.empty()?L"没有找到匹配的应用":!appFolder.empty()?L"文件夹为空 · 可用应用右键菜单移入":appSection==L"frequent"?L"还没有常用应用 · 从启动台打开过的应用会按使用频率出现在这里":L"此分类中没有应用",box(left,topY,area,150),14);
        s.line(20,h-39,w-20,h-39,color(.6f,.76f,.87f,.3f));s.text(std::to_wstring(appVisible.size())+L" 个项目"+(appsBusy?L" · 正在刷新":appDragging?(appDropMerge?L" · 松开以合并":L" · 拖到页边缘可翻页，Esc 取消"):!appFolder.empty()?L" · 拖到左侧返回，移出文件夹":L" · 单击打开，右键管理"),box(23,h-35,w-340,30),10,color(.23f,.38f,.48f));
        float pageX=left+area/2-55;s.caption(std::to_wstring(appPage+1)+L" / "+std::to_wstring(appPages()),box(pageX,h-73,110,28));
        button(box(w-190,h-32,66,24),L"上一页",[this]{appPageStep(-1);});button(box(w-114,h-32,66,24),L"下一页",[this]{appPageStep(1);});
        if(now()<toastUntil)s.caption(toast,box(left,h-108,area,25),11,DWRITE_TEXT_ALIGNMENT_LEADING);
    }
