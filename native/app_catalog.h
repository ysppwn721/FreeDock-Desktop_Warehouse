#pragma once
#include "core.h"
#include <set>

// Shell enumeration and shortcut resolution run on the existing worker. Keep
// only metadata here; icons are requested for visible cells by the UI.
struct InstalledApp {
    Entry entry;Target target;
    std::wstring identity,group,source,search;std::vector<std::wstring> aliases;
};
inline std::wstring appIdentity(const Target&t,const std::wstring&path){
    if(t.appId.find(L'!')!=std::wstring::npos)return L"id:"+lower(t.appId);
    if(!t.exe.empty())return L"target:"+pathKey(t.exe)+L"|"+t.args;
    if(!t.appId.empty())return L"id:"+lower(t.appId);
    return L"path:"+pathKey(path);
}
inline void mergeInstalledApps(std::vector<InstalledApp>&apps){
    std::map<std::wstring,size_t> identities;std::vector<InstalledApp> out;
    for(auto&a:apps){
        if(a.entry.name.empty()||a.entry.path.empty())continue;
        if(a.identity.empty())a.identity=appIdentity(a.target,a.entry.path);
        auto found=identities.find(a.identity);if(found!=identities.end()){auto&original=out[found->second];original.aliases.push_back(a.entry.path);original.aliases.insert(original.aliases.end(),a.aliases.begin(),a.aliases.end());original.search+=L" "+lower(a.entry.name);continue;}
        identities[a.identity]=out.size();
        a.entry.category=L"应用";
        a.search=lower(a.entry.name+L" "+a.group+L" "+a.target.exe+L" "+a.target.appId);
        out.push_back(std::move(a));
    }
    std::sort(out.begin(),out.end(),[](const InstalledApp&a,const InstalledApp&b){int cmp=StrCmpLogicalW(a.entry.name.c_str(),b.entry.name.c_str());return cmp?cmp<0:a.identity<b.identity;});apps=std::move(out);
}
inline void scanAppShortcuts(const fs::path&root,const std::wstring&source,std::vector<InstalledApp>&out,bool recursive=true){
    if(root.empty())return;std::error_code ec;
    fs::recursive_directory_iterator it(root,fs::directory_options::skip_permission_denied,ec),end;
    while(it!=end&&out.size()<4096){
        auto p=it->path();DWORD attr=GetFileAttributesW(p.c_str());
        bool dir=it->is_directory(ec);ec.clear();
        if(dir){if(!recursive||it.depth()>=10||(attr!=INVALID_FILE_ATTRIBUTES&&(attr&FILE_ATTRIBUTE_REPARSE_POINT)))it.disable_recursion_pending();}
        else if(attr!=INVALID_FILE_ATTRIBUTES&&!(attr&(FILE_ATTRIBUTE_HIDDEN|FILE_ATTRIBUTE_SYSTEM))){
            auto ext=lower(p.extension().wstring()),display=lower(p.stem().wstring());bool uninstall=display.rfind(L"uninstall",0)==0||display.find(L"卸载")!=std::wstring::npos;
            if(!uninstall&&(ext==L".lnk"||ext==L".exe"||ext==L".url"||ext==L".appref-ms")){
                InstalledApp a;a.entry.path=p.wstring();a.entry.name=p.stem().wstring();a.source=source;
                auto relative=p.lexically_relative(root);a.group=relative.has_parent_path()?relative.begin()->wstring():L"其他应用";
                a.target=resolve(p);
                // A directory shortcut belongs in the desktop warehouse, not
                // in the installed-app grid. Documents stay in the warehouse.
                auto targetExt=lower(fs::path(a.target.exe).extension().wstring());
                bool document=ext==L".lnk"&&a.target.appId.empty()&&!a.target.exe.empty()&&!targetExt.empty()&&targetExt!=L".exe"&&targetExt!=L".com"&&targetExt!=L".bat"&&targetExt!=L".cmd"&&targetExt!=L".msc"&&targetExt!=L".appref-ms";
                if(!a.target.folder&&!document)out.push_back(std::move(a));
            }
        }
        it.increment(ec);if(ec)ec.clear();
    }
}
inline void scanShellApps(std::vector<InstalledApp>&out){
    ComPtr<IShellItem> folder;if(FAILED(SHCreateItemFromParsingName(L"shell:AppsFolder",nullptr,IID_PPV_ARGS(&folder))))return;
    ComPtr<IEnumShellItems> enumeration;if(FAILED(folder->BindToHandler(nullptr,BHID_EnumItems,IID_PPV_ARGS(&enumeration))))return;
    ComPtr<IShellItem> item;ULONG fetched=0;
    while(out.size()<4096&&enumeration->Next(1,item.ReleaseAndGetAddressOf(),&fetched)==S_OK){
        ComPtr<IShellItem2> details;if(FAILED(item.As(&details)))continue;
        PWSTR id=nullptr,name=nullptr;
        if(FAILED(details->GetString(PKEY_AppUserModel_ID,&id))||!id||!*id){CoTaskMemFree(id);continue;}
        if(SUCCEEDED(item->GetDisplayName(SIGDN_NORMALDISPLAY,&name))&&name&&*name){
            auto display=lower(name);if(display.rfind(L"uninstall",0)==0||display.find(L"卸载")!=std::wstring::npos){CoTaskMemFree(name);CoTaskMemFree(id);continue;}
            InstalledApp a;a.entry.name=name;a.target.appId=id;a.entry.path=L"shell:AppsFolder\\"+std::wstring(id);a.source=L"Windows 应用";a.group=std::wstring(id).find(L'!')!=std::wstring::npos?L"Microsoft Store":L"其他应用";
            PWSTR target=nullptr,args=nullptr;if(SUCCEEDED(details->GetString(PKEY_Link_TargetParsingPath,&target))&&target){a.target.exe=target;CoTaskMemFree(target);}if(SUCCEEDED(details->GetString(PKEY_Link_Arguments,&args))&&args){a.target.args=args;CoTaskMemFree(args);}out.push_back(std::move(a));
        }
        CoTaskMemFree(name);CoTaskMemFree(id);
    }
}
inline std::vector<InstalledApp> scanInstalledApps(){
    std::vector<InstalledApp> out;
    scanAppShortcuts(known(FOLDERID_Programs),L"开始菜单",out);
    scanAppShortcuts(known(FOLDERID_CommonPrograms),L"开始菜单",out);
    scanAppShortcuts(known(FOLDERID_Desktop),L"桌面",out,false);
    scanAppShortcuts(known(FOLDERID_PublicDesktop),L"桌面",out,false);
    scanShellApps(out);mergeInstalledApps(out);return out;
}
