    void controlPageFromBar(const std::string& page){
        if(!IsWindowVisible(controlWindow.h)||displayForHwnd(controlWindow.h)!=&screen())controls();
        controlView(page);
    }
    void topContext(float x){
        auto areas=topbarAreas(screen().top.surface->width());
        Window& bar=screen().top;
        if(x<areas.cornerLeft.right){cornerMenu(true);return;}
        if(x>=areas.cornerRight.left){cornerMenu(false);return;}
        if(areas.desktop.right>areas.desktop.left&&contains(areas.desktop,x,15)){showDesktop();return;}
        if(areas.notices.right>areas.notices.left&&contains(areas.notices,x,15)){toggleNotificationCenter();return;}
        if(areas.shelf.right>areas.shelf.left&&contains(areas.shelf,x,15)){toggleShelf();return;}
        if(areas.wifi.right>areas.wifi.left&&contains(areas.wifi,x,15)){controlPageFromBar("wifi");return;}
        if(areas.bluetooth.right>areas.bluetooth.left&&contains(areas.bluetooth,x,15)){controlPageFromBar("bluetooth");return;}
        if(contains(areas.clipboard,x,15)){
            int id=popup(bar,{{L"打开剪贴板历史",1},{L"清空未固定条目",2},{L"暂停记录剪贴板",3}});
            if(id==1)toggleClipboardPanel();if(id==2)clipboardClearUnpinned();if(id==3){settings["clipboardHistoryEnabled"]=false;save();syncClipboardListener();paintShells();}
            return;
        }
        if(contains(areas.resources,x,15)){
            int id=popup(bar,{{L"任务管理器",1},{L"资源监视器",2},{L"关闭",3}});
            if(id==1&&!safe)launch(L"taskmgr.exe");if(id==2&&!safe)launch(L"resmon.exe");if(id==3)closePopovers();
        }else if(contains(areas.manager,x,15)){
            int id=popup(bar,{{L"打开任务管理器",1},{L"打开资源监视器",2}});
            if(id&&!safe)launch(id==1?L"taskmgr.exe":L"resmon.exe");
        }else if(contains(areas.controls,x,15)){
            int id=popup(bar,{{L"网络与 Wi-Fi",1},{L"蓝牙设备",2},{L"应用音量混合器",3},{L"显示设置",4}});
            if(id==1)controlPageFromBar("wifi");if(id==2)controlPageFromBar("bluetooth");
            if(id==3)controlPageFromBar("mixer");if(id==4)controlSettings(L"ms-settings:display");
        }else if(contains(areas.clock,x,15)){
            int id=popup(bar,{{L"打开日历",1},{L"日期和时间设置",2}});
            if(id==1)showCalendar();if(id==2)controlSettings(L"ms-settings:dateandtime");
        }else if(contains(areas.tray,x,15)){
            int id=popup(bar,{{L"托盘图标",1},{L"Windows 系统托盘",2},{L"任务栏设置",3}});
            if(id==1)trayMenu(false);if(id==2)openNativeTray();if(id==3)controlSettings(L"ms-settings:taskbar");
        }else if(contains(areas.input,x,15)){
            int id=popup(bar,{{L"切换输入法",1},{L"语言和键盘设置",2}});
            if(id==1&&!safe)chord(VK_SPACE,false,true);if(id==2)controlSettings(L"ms-settings:regionlanguage");
        }else if(contains(areas.weather,x,15)){
            int id=popup(bar,{{L"天气详情",1},{L"设置天气城市",2}});
            if(id){showWeather();if(id==2)configureWeather();}
        }else if(x<44||x<areas.weather.left)topMenu(x);
    }
    std::string dockRuleKey(const Target& t)const{
        if(!t.appId.empty())return "app:"+utf8(lower(t.appId));
        return t.exe.empty()?"":"exe:"+utf8(pathKey(t.exe));
    }
    std::string activeDockRule(HWND hwnd)const{
        if(!hwnd)return {};
        const auto& rules=settings["dockAppRules"];if(!rules.object()||std::get<Json::Object>(rules.v).empty())return {};
        for(auto& item:screen().items)if(item.pinned&&std::any_of(item.windows.begin(),item.windows.end(),[hwnd](const Task& t){return t.h==hwnd;})){
            auto value=rules[dockRuleKey(item.target)].str();if(!value.empty())return value;
        }
        for(auto& task:tasks)if(task.h==hwnd){
            if(!task.appId.empty()){
                auto value=rules["app:"+utf8(lower(task.appId))].str();
                if(!value.empty())return value;
            }
            if(!task.exe.empty())return rules["exe:"+utf8(pathKey(task.exe))].str();
        }
        return {};
    }
    void chooseDockRule(const DockItem& item){
        auto key=dockRuleKey(item.target);if(key.empty())return;
        auto current=settings["dockAppRules"][key].str();
        const char* modes[]={"","show","auto","fullscreen"};
        const wchar_t* labels[]={L"跟随全局设置",L"始终显示",L"自动隐藏，靠近底边唤起",L"全屏时完全隐藏"};
        std::vector<std::pair<std::wstring,int>> rows;
        for(int i=0;i<4;++i)rows.emplace_back((current==modes[i]?L"✓  ":L"    ")+std::wstring(labels[i]),i+1);
        int id=popup(screen().dock,rows);
        if(id==1){auto& rules=settings["dockAppRules"];if(rules.object())std::get<Json::Object>(rules.v).erase(key);save();}
        else if(id){settings["dockAppRules"][key]=modes[id-1];save();}
    }
    bool shellFileOver=false;
    struct DockDropTarget final:IDropTarget{
        App& app; Window& window; ULONG refs=1; bool supported=false;
        DockDropTarget(App& a,Window& w):app(a),window(w){}
        HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id,void** out)override{
            if(!out)return E_POINTER;*out=nullptr;if(id!=IID_IUnknown&&id!=IID_IDropTarget)return E_NOINTERFACE;
            *out=static_cast<IDropTarget*>(this);AddRef();return S_OK;
        }
        ULONG STDMETHODCALLTYPE AddRef()override{return ++refs;}
        ULONG STDMETHODCALLTYPE Release()override{auto n=--refs;if(!n)delete this;return n;}
        HRESULT STDMETHODCALLTYPE DragEnter(IDataObject* object,DWORD,POINTL,DWORD* effect)override{
            FORMATETC format={CF_HDROP,nullptr,DVASPECT_CONTENT,-1,TYMED_HGLOBAL};
            supported=object&&object->QueryGetData(&format)==S_OK;app.shellFileOver=supported;
            if(supported)app.hidePreview();*effect=supported?(*effect&DROPEFFECT_COPY):DROPEFFECT_NONE;return S_OK;
        }
        HRESULT STDMETHODCALLTYPE DragOver(DWORD,POINTL,DWORD* effect)override{
            *effect=supported?(*effect&DROPEFFECT_COPY):DROPEFFECT_NONE;return S_OK;
        }
        HRESULT STDMETHODCALLTYPE DragLeave()override{supported=false;app.shellFileOver=false;return S_OK;}
        HRESULT STDMETHODCALLTYPE Drop(IDataObject* object,DWORD,POINTL position,DWORD* effect)override{
            app.shellFileOver=false;*effect=DROPEFFECT_NONE;
            FORMATETC format={CF_HDROP,nullptr,DVASPECT_CONTENT,-1,TYMED_HGLOBAL};STGMEDIUM storage={};
            if(!supported||!object||FAILED(object->GetData(&format,&storage)))return S_OK;
            supported=false;POINT client={position.x,position.y};ScreenToClient(window.h,&client);
            try{DisplayScope scope(app,app.displayFor(window));app.receiveFiles(window,(HDROP)storage.hGlobal,&client);*effect=DROPEFFECT_COPY;}
            catch(...){app.message(L"无法处理拖入的文件");}
            ReleaseStgMedium(&storage);return S_OK;
        }
    };
    void receiveFiles(Window& w,HDROP drop,const POINT* eventPoint=nullptr){
        POINT pt={};bool onClient=eventPoint||DragQueryPoint(drop,&pt)!=FALSE;
        if(eventPoint)pt=*eventPoint;
        std::vector<std::wstring> paths;UINT count=DragQueryFileW(drop,0xffffffff,nullptr,0);
        for(UINT i=0;i<count;++i){
            auto size=DragQueryFileW(drop,i,nullptr,0);std::wstring path(size+1,0);
            auto copied=DragQueryFileW(drop,i,path.data(),size+1);if(copied){path.resize(copied);paths.push_back(std::move(path));}
        }
        if(!eventPoint)DragFinish(drop);if(paths.empty()||w.kind!=0)return;
        auto display=screen().key;float x=pt.x/w.scale,y=pt.y/w.scale;
        DockItem targetItem;
        if(onClient)for(auto& item:screen().items)if(contains(item.hit,x,y)){targetItem=item;break;}
        post([this,display,targetItem,paths=std::move(paths)]{DisplayScope scope(*this,displayByKey(display));processDroppedFiles(targetItem,paths);});
    }
    void processDroppedFiles(const DockItem& item,const std::vector<std::wstring>& paths){
        bool launchers=std::all_of(paths.begin(),paths.end(),[](const auto& p){
            auto ext=lower(fs::path(p).extension().wstring());std::error_code ec;
            return ext==L".lnk"||ext==L".exe"||ext==L".url"||fs::is_directory(p,ec);
        });
        if(!item.path.empty()&&!launchers){
                auto t=item.target;if(t.exe.empty()&&t.appId.empty())t=resolve(item.path);
                try{
                    if(t.appId.find(L'!')!=std::wstring::npos){
                        std::vector<PCWSTR> names;for(auto& p:paths)names.push_back(p.c_str());
                        std::vector<PIDLIST_ABSOLUTE> pidls;for(auto p:names){auto id=ILCreateFromPathW(p);if(id)pidls.push_back(id);}
                        ComPtr<IShellItemArray> files;HRESULT hr=pidls.size()==paths.size()?SHCreateShellItemArrayFromIDLists((UINT)pidls.size(),(PCIDLIST_ABSOLUTE*)pidls.data(),&files):E_FAIL;
                        for(auto id:pidls)ILFree(id);ComPtr<IApplicationActivationManager> manager;DWORD pid=0;
                        if(SUCCEEDED(hr))hr=CoCreateInstance(CLSID_ApplicationActivationManager,nullptr,CLSCTX_ALL,IID_PPV_ARGS(&manager));
                        if(!safe&&SUCCEEDED(hr))hr=manager->ActivateForFile(t.appId.c_str(),files.Get(),L"open",&pid);
                        if(FAILED(hr))message(L"该应用未接受这些文件");return;
                    }
                    if(lower(fs::path(t.exe).extension().wstring())==L".exe"){
                        std::wstring args=t.args;for(auto& path:paths){if(!args.empty())args+=L" ";args+=quote(path);}
                        if(!safe)launch(t.exe,args);return;
                    }
                }catch(const std::exception&){message(L"无法使用此应用打开文件");return;}
        }
        bool changed=false;
        for(auto& path:paths)if(!inArray("dockPins",path)){settings["dockPins"].items().push_back(utf8(path));changed=true;}
        if(changed){save();loadPins();}
    }
    void startFileDrag(Window& w,float x,float y){
        auto& entries=w.kind==4?folderEntries:visible;
        for(auto& hit:gridHits[w.kind])if(contains(hit.rect,x,y)&&hit.index>=0&&hit.index<(int)entries.size()){
            auto path=entries[hit.index].path;
            if(w.kind==4&&!within(stackRoot,path))return;
            fileDragPath=path;fileDragOrigin={x,y};SetCapture(w.h);return;
        }
    }
    std::wstring fileDragPath;D2D1_POINT_2F fileDragOrigin={};
    void moveFileDrag(Window& w,float x,float y){
            if(fileDragPath.empty()||(fabsf(x-fileDragOrigin.x)*w.scale<GetSystemMetrics(SM_CXDRAG)&&fabsf(y-fileDragOrigin.y)*w.scale<GetSystemMetrics(SM_CYDRAG)))return;
            auto path=std::move(fileDragPath);fileDragPath.clear();ReleaseCapture();
            ComPtr<IShellItem> item;ComPtr<IDataObject> object;
            if(FAILED(SHCreateItemFromParsingName(path.c_str(),nullptr,IID_PPV_ARGS(&item)))||
               FAILED(item->BindToHandler(nullptr,BHID_DataObject,IID_PPV_ARGS(&object)))){message(L"无法拖出此项目");return;}
            DWORD effect=0;HRESULT hr=SHDoDragDrop(w.h,object.Get(),nullptr,DROPEFFECT_COPY|DROPEFFECT_MOVE,&effect);
            if(hr==DRAGDROP_S_DROP&&effect==DROPEFFECT_MOVE){if(w.kind==4)openStack(stackRoot,stackPath);else scan();}
    }
