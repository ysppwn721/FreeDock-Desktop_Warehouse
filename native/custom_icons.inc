    std::map<std::wstring,std::wstring> iconKeys;std::set<std::wstring> customIconReady;uint64_t iconEpoch=0;bool customIconBusy=false;std::wstring customIconError;
    std::wstring customIconKey(const std::wstring&path){auto i=iconKeys.find(pathKey(path));return i==iconKeys.end()?applicationIconKey(path,resolve(path)):i->second;}
    bool hasCustomIcon(const std::wstring&path){auto key=customIconKey(path);return settings["customAppIcons"].has(utf8(key));}
    void refreshCustomIcons(){++iconEpoch;icons.clear();iconLastUsed.clear();customIconReady.clear();iconPending.clear();iconRetryAt.clear();paintShells();paint(panel);paint(stack);paint(overview);paint(notifications);paint(trayWindow);}
    void setCustomIcon(const std::wstring&path,const fs::path&source){
        if(customIconBusy)return;customIconBusy=true;customIconError.clear();auto key=customIconKey(path);
        worker.add([this,key,source]{
            std::wstring relative;std::wstring error;
            try{auto image=decodeCustomIcon(source);relative=L"custom-icons/"+wide(image.digest)+L".png";saveCustomIcon(data/relative,image);}catch(const std::exception&){error=L"图片无法读取。请选择 PNG、ICO、JPEG 或 BMP，文件不超过 32 MB。";}
            post([this,key,relative,error]{customIconBusy=false;customIconError=error;if(!error.empty()){message(error);if(!safe)MessageBoxW(primary.dock.h,error.c_str(),L"图标未更换",MB_OK|MB_ICONINFORMATION);return;}settings["customAppIcons"][utf8(key)]=utf8(relative);save();refreshCustomIcons();message(L"已设置自定义应用图标");});
        });
    }
    void restoreCustomIcon(const std::wstring&path){
        if(customIconBusy)return;auto key=utf8(customIconKey(path));auto&v=settings["customAppIcons"];if(v.object())std::get<Json::Object>(v.v).erase(key);save();customIconError.clear();refreshCustomIcons();
    }
    void chooseCustomIcon(const std::wstring&path,HWND owner){
        if(safe||customIconBusy)return;ComPtr<IFileOpenDialog> dialog;if(FAILED(CoCreateInstance(CLSID_FileOpenDialog,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&dialog))))return;
        COMDLG_FILTERSPEC filters[]={{L"图标图片（PNG、ICO、JPEG、BMP）",L"*.png;*.ico;*.jpg;*.jpeg;*.bmp"}};dialog->SetTitle(L"选择应用图标");dialog->SetFileTypes(1,filters);dialog->SetOptions(FOS_FILEMUSTEXIST|FOS_PATHMUSTEXIST|FOS_FORCEFILESYSTEM|FOS_DONTADDTORECENT);
        if(FAILED(dialog->Show(owner)))return;ComPtr<IShellItem> item;PWSTR file=nullptr;if(SUCCEEDED(dialog->GetResult(&item))&&SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH,&file))){fs::path source=file;CoTaskMemFree(file);setCustomIcon(path,source);}
    }
    void dumpCustomIcons(Json&j){j["customAppIcons"]=settings["customAppIcons"];j["customIconBusy"]=customIconBusy;j["customIconError"]=utf8(customIconError);j["iconEpoch"]=(long long)iconEpoch;j["customIconSize"]=256;Json ready=Json::Array{};for(auto&path:customIconReady)ready.items().push_back(utf8(path));j["customIconReady"]=ready;}
