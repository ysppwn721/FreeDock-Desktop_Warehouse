    void releaseOverviewTiles(){for(auto&t:overviewTiles)if(t.thumbnail)DwmUnregisterThumbnail(t.thumbnail);overviewTiles.clear();}
    void hideOverview(){
        releaseOverviewTiles();overviewTasks.clear();overviewSelected=-1;
        HWND h=overview.h;overview.h=nullptr;if(h){ShowWindow(h,SW_HIDE);overview.surface.reset();DestroyWindow(h);}
    }
    void layoutOverview(){
        if(!overview.h||!overview.surface)return;releaseOverviewTiles();auto&s=*overview.surface;
        float w=s.width(),h=s.height();overviewCols=std::clamp((int)((w-40)/270),1,4);
        int rows=std::clamp((int)((h-146)/180),1,3);overviewCapacity=overviewCols*rows;
        int pages=std::max(1,((int)overviewTasks.size()+overviewCapacity-1)/overviewCapacity);
        overviewPage=std::clamp(overviewPage,0,pages-1);float cw=(w-40)/overviewCols,ch=(h-146)/rows;
        int end=std::min((int)overviewTasks.size(),(overviewPage+1)*overviewCapacity);
        for(int index=overviewPage*overviewCapacity;index<end;++index){
            int pos=index-overviewPage*overviewCapacity;OverviewTile tile;tile.index=index;
            tile.card=box(20+(pos%overviewCols)*cw+4,88+(pos/overviewCols)*ch,cw-8,ch-10);
            auto&t=overviewTasks[index];float iw=cw-28,ih=ch-85;
            auto image=box(tile.card.left+10,tile.card.top+34,iw,ih);
            tile.image=image;
            // Minimized/protected windows stay untouched and use an icon fallback.
            if(IsWindow(t.h)&&!IsIconic(t.h)&&SUCCEEDED(DwmRegisterThumbnail(overview.h,t.h,&tile.thumbnail))){
                SIZE source={};if(SUCCEEDED(DwmQueryThumbnailSourceSize(tile.thumbnail,&source))&&source.cx>0&&source.cy>0){
                    float fit=std::min(iw/source.cx,ih/source.cy);float tw=source.cx*fit,th=source.cy*fit;
                    DWM_THUMBNAIL_PROPERTIES p={};p.dwFlags=DWM_TNP_RECTDESTINATION|DWM_TNP_VISIBLE|DWM_TNP_OPACITY|DWM_TNP_SOURCECLIENTAREAONLY;
                    p.rcDestination={(LONG)((image.left+(iw-tw)/2)*overview.scale),(LONG)((image.top+(ih-th)/2)*overview.scale),(LONG)((image.left+(iw+tw)/2)*overview.scale),(LONG)((image.top+(ih+th)/2)*overview.scale)};
                    p.fVisible=TRUE;p.opacity=255;p.fSourceClientAreaOnly=TRUE;
                    if(FAILED(DwmUpdateThumbnailProperties(tile.thumbnail,&p))){DwmUnregisterThumbnail(tile.thumbnail);tile.thumbnail=nullptr;}
                }else{DwmUnregisterThumbnail(tile.thumbnail);tile.thumbnail=nullptr;}
            }
            overviewTiles.push_back(std::move(tile));
        }paint(overview);
    }
    void refreshOverview(bool force=false){
        if(!overview.h)return;std::vector<Task> next;
        for(auto&t:tasks)if(!overviewScoped||(!overviewAppId.empty()?lower(t.appId)==lower(overviewAppId):pathKey(t.exe)==pathKey(overviewExe)))next.push_back(t);
        bool same=next.size()==overviewTasks.size();if(same)for(size_t i=0;i<next.size();++i)if(next[i].h!=overviewTasks[i].h||next[i].title!=overviewTasks[i].title||next[i].minimized!=overviewTasks[i].minimized||!EqualRect(&next[i].rect,&overviewTasks[i].rect)){same=false;break;}
        if(same&&!force)return;
        HWND selected=overviewSelected>=0&&overviewSelected<(int)overviewTasks.size()?overviewTasks[overviewSelected].h:nullptr;
        overviewTasks=std::move(next);overviewSelected=overviewTasks.empty()?-1:0;
        for(size_t i=0;i<overviewTasks.size();++i)if(overviewTasks[i].h==selected)overviewSelected=(int)i;
        overviewPage=overviewSelected<0?0:overviewSelected/overviewCapacity;
        layoutOverview();
    }
    void showOverview(bool current=false,const Task*requested=nullptr){
        if(overview.h){hideOverview();return;}Task origin;
        if(requested)origin=*requested;else for(auto&t:tasks)if(t.h==active){origin=t;break;}
        overviewExe=origin.exe;overviewAppId=origin.appId;overviewScoped=current;
        hidePreview();if(animation.active&&animation.ownPanel)finishAnimation();if(panel.h)ShowWindow(panel.h,SW_HIDE);if(stack.h)ShowWindow(stack.h,SW_HIDE);
        for(Window*w:{&calendarWindow,&controlWindow,&trayWindow})if(w->h)ShowWindow(w->h,SW_HIDE);
        overviewPage=0;overviewSelected=-1;
        create(overview,1180,730,WS_EX_TOOLWINDOW|WS_EX_TOPMOST);center(overview,1180,730);
        overviewOpenedAt=now();ShowWindow(overview.h,SW_SHOW);focus(overview.h);SetFocus(overview.h);
        refreshOverview(true);refreshTasks();
    }
    void overviewScope(bool current){overviewScoped=current;overviewPage=0;overviewSelected=-1;refreshOverview(true);}
    void overviewPageStep(int delta){
        int pages=std::max(1,((int)overviewTasks.size()+overviewCapacity-1)/overviewCapacity);
        overviewPage=std::clamp(overviewPage+delta,0,pages-1);
        overviewSelected=overviewTasks.empty()?-1:overviewPage*overviewCapacity;layoutOverview();
    }
    void chooseOverview(int index){
        if(index<0||index>=(int)overviewTasks.size())return;Task target=overviewTasks[index];
        if(!IsWindow(target.h)){refreshTasks();return;}
        hideOverview();if(IsIconic(target.h))restore(target.h);else focus(target.h);
    }
    void overviewKey(WPARAM k){
        if(k==VK_ESCAPE){hideOverview();return;}if(k==VK_RETURN){chooseOverview(overviewSelected);return;}
        if(k==VK_TAB){overviewScope(!overviewScoped);return;}
        if(k==VK_PRIOR||k==VK_NEXT){overviewPageStep(k==VK_PRIOR?-1:1);return;}
        if(k==VK_F5){refreshTasks();return;}
        int delta=k==VK_LEFT?-1:k==VK_RIGHT?1:k==VK_UP?-overviewCols:k==VK_DOWN?overviewCols:0;
        if(!delta||overviewTasks.empty())return;
        overviewSelected=std::clamp(overviewSelected+delta,0,(int)overviewTasks.size()-1);
        int page=overviewSelected/overviewCapacity;if(page!=overviewPage){overviewPage=page;layoutOverview();}else paint(overview);
    }
    void drawOverview(Surface&s){
        float w=s.width(),h=s.height();s.glass(box(1,1,w-2,h-2),20,.94f);panelHits[11].clear();
        s.text(L"窗口总览",box(24,12,170,40),20,color(.12f,.27f,.40f),true);
        s.text(L"方向键选择 · Enter 切换 · Tab 切换范围 · Esc 返回",box(25,51,w-50,24),11,color(.25f,.40f,.51f));
        auto button=[&](D2D1_RECT_F r,const std::wstring&text,std::function<void()> fn,bool on=false){s.fill(r,on?accent(.20f):color(1,1,1,.48f),8);s.text(text,r,11,color(.15f,.31f,.43f),on,DWRITE_TEXT_ALIGNMENT_CENTER);panelHits[11].emplace_back(r,std::move(fn));};
        button(box(w-290,20,100,30),L"全部窗口",[this]{overviewScope(false);},!overviewScoped);
        button(box(w-182,20,110,30),L"当前应用",[this]{overviewScope(true);},overviewScoped);
        button(box(w-56,20,30,30),L"×",[this]{hideOverview();});
        for(auto&tile:overviewTiles){auto&t=overviewTasks[tile.index];auto r=tile.card;
            s.fill(r,color(.93f,.98f,1,.80f),11);s.stroke(r,tile.index==overviewSelected?accent():color(1,1,1,.8f),11,tile.index==overviewSelected?2.f:1.f);
            drawIcon(s,t.exe,box(r.left+9,r.top+6,20,20));s.text(t.title,box(r.left+37,r.top+3,r.right-r.left-48,26),11,color(.12f,.27f,.40f),true);
            s.fill(tile.image,color(.75f,.86f,.94f,.65f),5);
            if(!tile.thumbnail){float cx=(tile.image.left+tile.image.right)/2,cy=(tile.image.top+tile.image.bottom)/2;drawIcon(s,t.exe,box(cx-21,cy-21,42,42));}
            s.text(t.minimized?L"已最小化 · 点击恢复":tile.thumbnail?L"点击切换窗口":L"无可用预览 · 点击切换",box(r.left+8,r.bottom-29,r.right-r.left-16,24),10,color(.25f,.40f,.51f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
            int index=tile.index;panelHits[11].emplace_back(r,[this,index]{chooseOverview(index);});
        }
        if(overviewTasks.empty())s.caption(overviewScoped?L"当前应用没有可切换窗口":L"没有可切换窗口",box(40,110,w-80,100),14);
        int pages=std::max(1,((int)overviewTasks.size()+overviewCapacity-1)/overviewCapacity);
        s.text(std::to_wstring(overviewTasks.size())+L" 个窗口  ·  "+std::to_wstring(overviewPage+1)+L" / "+std::to_wstring(pages),box(26,h-44,w-250,30),11,color(.25f,.40f,.51f));
        button(box(w-208,h-44,80,28),L"上一页",[this]{overviewPageStep(-1);});button(box(w-116,h-44,80,28),L"下一页",[this]{overviewPageStep(1);});
    }
    void dumpOverview(Json&j){
        j["overviewHotkeyRegistered"]=overviewHotkeyRegistered;j["overview"]=(long long)(intptr_t)overview.h;j["overviewScoped"]=overviewScoped;j["overviewPage"]=overviewPage;j["overviewSelected"]=overviewSelected;j["overviewCapacity"]=overviewCapacity;
        int count=0;Json visible=Json::Array{};for(auto&tile:overviewTiles){if(tile.thumbnail)++count;auto&t=overviewTasks[tile.index];Json row=Json::Object{};row["hwnd"]=(long long)(intptr_t)t.h;row["title"]=utf8(t.title);row["minimized"]=t.minimized;row["live"]=tile.thumbnail!=nullptr;row["x"]=(int)((tile.card.left+tile.card.right)/2*overview.scale);row["y"]=(int)((tile.card.top+tile.card.bottom)/2*overview.scale);visible.items().push_back(std::move(row));}
        j["overviewWindows"]=(int)overviewTasks.size();j["overviewThumbnails"]=count;j["overviewTiles"]=std::move(visible);
    }
