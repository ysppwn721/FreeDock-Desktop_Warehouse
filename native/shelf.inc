// Sprint 3: lightweight desktop file shelf. Stores only path references (max 24),
// accepts Explorer drags (WM_DROPFILES) and file-dialog picks, opens/reveals/copies
// paths; never copies file contents or allocates image data.
static constexpr int ShelfMaxItems=24,ShelfRowsPerPage=6;

void loadShelf(){
    shelfItems.clear();
    for(auto&item:settings["shelfItems"].items()){
        try{auto p=wide(item.str());if(!p.empty()&&shelfItems.size()<(size_t)ShelfMaxItems)shelfItems.push_back(std::move(p));}catch(...){}
    }
}
void saveShelf(){
    Json arr=Json::Array{};for(auto&p:shelfItems)arr.items().push_back(utf8(p));settings["shelfItems"]=std::move(arr);save();
}
void addShelfPath(const std::wstring& p){
    if(p.empty()||shelfItems.size()>=(size_t)ShelfMaxItems)return;
    std::error_code ec;if(!fs::exists(fs::path(p),ec))return;
    auto key=lower(pathKey(p));
    for(auto&x:shelfItems)if(lower(pathKey(x))==key)return;
    shelfItems.push_back(p);shelfPage=(int)(shelfItems.size()-1)/ShelfRowsPerPage;
}
void addShelfDrop(HDROP drop){
    if(!drop)return;UINT count=DragQueryFileW(drop,0xFFFFFFFF,nullptr,0);
    for(UINT i=0;i<count&&i<32;++i){
        UINT len=DragQueryFileW(drop,i,nullptr,0);if(!len||len>32000)continue;
        std::wstring p(len,L'\0');DragQueryFileW(drop,i,&p[0],len+1);p.resize(len);addShelfPath(p);
    }
    saveShelf();paint(shelfWindow);
}
void addShelfDialog(){
    std::vector<wchar_t> buffer(32768,0);
    OPENFILENAMEW ofn={sizeof(ofn)};ofn.hwndOwner=shelfWindow.h?shelfWindow.h:primary.dock.h;
    ofn.lpstrFilter=L"All files\0*.*\0";ofn.lpstrFile=buffer.data();ofn.nMaxFile=(DWORD)buffer.size();
    ofn.lpstrTitle=L"添加文件或文件夹到货架";
    ofn.Flags=OFN_EXPLORER|OFN_ALLOWMULTISELECT|OFN_FILEMUSTEXIST|OFN_PATHMUSTEXIST|OFN_NOCHANGEDIR;
    if(!GetOpenFileNameW(&ofn))return;
    wchar_t* p=buffer.data();std::wstring first=p;p+=wcslen(p)+1;
    if(*p==0)addShelfPath(first);
    else{while(*p&&shelfItems.size()<(size_t)ShelfMaxItems){std::wstring item=first+L"\\"+p;p+=wcslen(p)+1;addShelfPath(item);}}
    saveShelf();paint(shelfWindow);
}
void removeShelfItem(size_t index){
    if(index>=shelfItems.size())return;shelfItems.erase(shelfItems.begin()+(ptrdiff_t)index);
    int pages=std::max(1,((int)shelfItems.size()+ShelfRowsPerPage-1)/ShelfRowsPerPage);shelfPage=std::clamp(shelfPage,0,pages-1);
    saveShelf();paint(shelfWindow);
}
void toggleShelf(){
    togglePopover(shelfWindow,340,430,false);
    if(shelfWindow.h&&IsWindowVisible(shelfWindow.h)){DragAcceptFiles(shelfWindow.h,TRUE);paint(shelfWindow);}
}
void drawShelfButton(Surface&s,D2D1_RECT_F area){
    if(area.right-area.left<24)return;
    bool open=shelfWindow.h&&IsWindowVisible(shelfWindow.h);
    auto r=box(area.left+1,2,area.right-area.left-2,26);
    s.fill(r,open?accent(.22f):color(1,1,1,.26f),7);
    s.stroke(r,open?accent(.65f):color(1,1,1,.48f),7);
    s.text(L"货架",r,10,open?accent():color(.17f,.31f,.44f),open,DWRITE_TEXT_ALIGNMENT_CENTER);
    if(!shelfItems.empty()){
        wchar_t badge[12];swprintf_s(badge,12,L"%d",(int)std::min<size_t>(shelfItems.size(),99));
        auto b=box(area.right-18,1,16,13);s.fill(b,color(.93f,.30f,.32f),6.5f);s.text(badge,b,8,color(1,1,1),true,DWRITE_TEXT_ALIGNMENT_CENTER);
    }
}
void drawShelf(Surface&s){
    float w=s.width(),h=s.height();auto&hits=panelHits[15];hits.clear();
    s.fill(box(0,0,w,h),color(.955f,.975f,.994f,1.f),17);s.glass(box(1,1,w-2,h-2),17,.20f);
    s.text(L"文件架",box(20,10,w-140,30),18,color(.14f,.28f,.41f),true);
    wchar_t summary[48];swprintf_s(summary,48,L"%d / %d · 仅保存路径引用",(int)shelfItems.size(),ShelfMaxItems);
    s.text(summary,box(w-200,15,168,22),9,color(.38f,.52f,.64f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
    auto close=box(w-41,11,28,28);s.text(L"×",close,18,color(.32f,.47f,.60f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    hits.emplace_back(close,[this]{ShowWindow(shelfWindow.h,SW_HIDE);});
    int pages=std::max(1,((int)shelfItems.size()+ShelfRowsPerPage-1)/ShelfRowsPerPage);shelfPage=std::clamp(shelfPage,0,pages-1);
    if(shelfItems.empty()){
        auto drop=box(20,76,w-40,238);s.fill(drop,color(1,1,1,.38f),14);s.stroke(drop,color(.57f,.74f,.89f,.75f),14,1.4f);
        s.text(L"把文件或文件夹拖到这里",box(24,160,w-48,30),15,color(.26f,.43f,.57f),true,DWRITE_TEXT_ALIGNMENT_CENTER);
        s.text(L"或点击下方「添加文件…」；重启后仍保留",box(24,198,w-48,24),10,color(.42f,.57f,.69f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        s.text(L"只保存路径引用，不复制文件内容，占用极小内存",box(24,226,w-48,22),9,color(.48f,.61f,.71f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    }else{
        float listTop=54,rowH=46,pitch=51;int first=shelfPage*ShelfRowsPerPage;
        for(int i=0;i<ShelfRowsPerPage&&first+i<(int)shelfItems.size();++i){
            size_t index=(size_t)first+i;const auto&p=shelfItems[index];
            float y=listTop+i*pitch;auto row=box(12,y,w-24,rowH);
            s.fill(row,color(1,1,1,.48f),10);s.stroke(row,color(1,1,1,.60f),10);
            drawIcon(s,p,box(row.left+8,row.top+8,30,30));
            std::wstring name=fs::path(p).filename().wstring();if(name.empty())name=p;
            std::error_code ec;bool dir=fs::is_directory(fs::path(p),ec);
            s.text(name,box(row.left+46,row.top+4,row.right-row.left-84,21),11,color(.14f,.29f,.42f),true);
            s.text((dir?std::wstring(L"文件夹 · "):std::wstring(L"文件 · "))+p,box(row.left+46,row.top+23,row.right-row.left-82,18),9,color(.38f,.53f,.66f));
            auto del=box(row.right-30,row.top+9,24,24);s.text(L"×",del,14,color(.38f,.53f,.66f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
            hits.emplace_back(del,[this,index]{removeShelfItem(index);});
            hits.emplace_back(box(row.left,row.top,row.right-row.left-34,rowH),[this,index,p]{try{launch(p);}catch(const std::exception&e){message(L"打开货架项目失败："+wide(e.what()));paint(shelfWindow);}});
        }
    }
    float fy=h-42;
    auto btn=[&](float bx,float bw,const std::wstring&label,std::function<void()>fn,bool enabled=true){
        auto b=box(bx,fy,bw,29);s.fill(b,enabled?color(1,1,1,.55f):color(1,1,1,.22f),8);if(enabled)s.stroke(b,color(1,1,1,.68f),8);
        s.text(label,b,10,enabled?color(.20f,.37f,.52f):color(.48f,.58f,.68f,.7f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        if(enabled)hits.emplace_back(b,std::move(fn));
    };
    btn(14,120,L"添加文件…",[this]{addShelfDialog();});
    btn(146,30,L"‹",[this]{if(shelfPage>0){--shelfPage;paint(shelfWindow);}},shelfPage>0);
    wchar_t pg[24];swprintf_s(pg,24,L"%d/%d",shelfPage+1,pages);
    s.text(pg,box(178,fy,44,29),10,color(.34f,.50f,.62f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    btn(224,30,L"›",[this]{int pages=std::max(1,((int)shelfItems.size()+ShelfRowsPerPage-1)/ShelfRowsPerPage);if(shelfPage+1<pages){++shelfPage;paint(shelfWindow);}},shelfPage+1<pages);
    btn(w-72,58,L"清空",[this]{shelfItems.clear();shelfPage=0;saveShelf();paint(shelfWindow);},!shelfItems.empty());
}
void shelfClick(float x,float y){auto hits=panelHits[15];for(auto&h:hits)if(contains(h.first,x,y)){h.second();return;}}
void shelfWheel(int delta){int pages=std::max(1,((int)shelfItems.size()+ShelfRowsPerPage-1)/ShelfRowsPerPage);int next=std::clamp(shelfPage+(delta<0?1:-1),0,pages-1);if(next!=shelfPage){shelfPage=next;paint(shelfWindow);}}
void shelfKey(WPARAM k){if(k==VK_ESCAPE){ShowWindow(shelfWindow.h,SW_HIDE);return;}if(k==VK_PRIOR)shelfWheel(120);if(k==VK_NEXT)shelfWheel(-120);}
void shelfContext(float x,float y){
    if(shelfItems.empty()||x<12||x>308||y<54||y>=54+ShelfRowsPerPage*51)return;
    int row=(int)((y-54)/51);int index=shelfPage*ShelfRowsPerPage+row;if(index<0||index>=(int)shelfItems.size())return;
    if(x>=284)return; // delete button handles click
    std::wstring p=shelfItems[index];
    int id=popup(shelfWindow,{{L"打开",1},{L"在资源管理器中显示",2},{L"复制路径",3},{L"移除",4}});
    try{
        if(id==1)launch(p);
        else if(id==2){std::error_code ec;if(fs::is_directory(fs::path(p),ec))launch(L"explorer.exe",quote(p));else launch(L"explorer.exe",std::wstring(L"/select,")+quote(p));}
        else if(id==3){inlinecmd::copyText(p);message(L"已复制路径");paint(shelfWindow);}
        else if(id==4)removeShelfItem((size_t)index);
    }catch(const std::exception&e){message(L"货架操作失败："+wide(e.what()));paint(shelfWindow);}
}
void dumpShelf(Json&j){
    Json arr=Json::Array{};for(auto&p:shelfItems)arr.items().push_back(utf8(p));
    j["shelfItems"]=std::move(arr);j["shelfWindow"]=(long long)(intptr_t)shelfWindow.h;j["shelfOpen"]=shelfWindow.h&&IsWindowVisible(shelfWindow.h);j["shelfPage"]=shelfPage;
}
