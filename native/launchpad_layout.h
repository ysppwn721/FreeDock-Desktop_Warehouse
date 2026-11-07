#pragma once
#include "core.h"
#include <set>

// These are Shell application identities, not paths to user-created files.
// Keep temporarily missing identities so a rescan/reinstall preserves placement.
struct LaunchpadFolder {std::wstring id,name;std::vector<std::wstring> apps;};
struct LaunchpadLayout {
    std::vector<std::wstring> order;std::vector<LaunchpadFolder> folders;
    static bool folderKey(const std::wstring&key){return key.rfind(L"folder:",0)==0;}
    static bool appKey(const std::wstring&key){return key.rfind(L"target:",0)==0||key.rfind(L"id:",0)==0||key.rfind(L"path:",0)==0;}
    static std::wstring name(std::wstring text){
        text.erase(std::remove_if(text.begin(),text.end(),[](wchar_t c){return c<32;}),text.end());
        auto first=text.find_first_not_of(L" \t\r\n");if(first==std::wstring::npos)return {};
        text=text.substr(first,text.find_last_not_of(L" \t\r\n")-first+1);
        if(text.size()>40){text.resize(40);if(text.back()>=0xD800&&text.back()<=0xDBFF)text.pop_back();}return text;
    }
    LaunchpadFolder* folder(const std::wstring&id){for(auto&f:folders)if(f.id==id)return &f;return nullptr;}
    const LaunchpadFolder* folder(const std::wstring&id)const{for(auto&f:folders)if(f.id==id)return &f;return nullptr;}
    std::wstring owner(const std::wstring&key)const{for(auto&f:folders)if(std::find(f.apps.begin(),f.apps.end(),key)!=f.apps.end())return f.id;return {};}
    bool contains(const std::wstring&key)const{return std::find(order.begin(),order.end(),key)!=order.end()||!owner(key).empty();}
    void read(const Json&j){
        order.clear();folders.clear();std::set<std::wstring> seen,ids;
        for(auto&v:j["folders"].items()){
            if(folders.size()>=128)break;LaunchpadFolder f;
            try{f.id=wide(v["id"].str());f.name=name(wide(v["name"].str()));}catch(...){continue;}
            if(!folderKey(f.id)||f.id.size()>128||!ids.insert(f.id).second)continue;if(f.name.empty())f.name=L"未命名文件夹";
            for(auto&x:v["apps"].items()){if(seen.size()>=8192)break;try{auto key=wide(x.str());if(appKey(key)&&key.size()<65536&&seen.insert(key).second)f.apps.push_back(key);}catch(...){} }
            folders.push_back(std::move(f));
        }
        std::set<std::wstring> placed;
        for(auto&v:j["order"].items()){
            if(order.size()>=8192)break;try{auto key=wide(v.str());if(key.size()>=65536)continue;
                if(folderKey(key)){if(folder(key)&&placed.insert(key).second)order.push_back(key);}
                else if(appKey(key)&&seen.insert(key).second)order.push_back(key);
            }catch(...){} }
        for(auto&f:folders)if(!placed.count(f.id))order.push_back(f.id);
    }
    Json json()const{
        Json j=Json::Object{};j["version"]=1;j["order"]=Json::Array{};j["folders"]=Json::Array{};
        for(auto&key:order)j["order"].items().push_back(utf8(key));
        for(auto&f:folders){Json v=Json::Object{};v["id"]=utf8(f.id);v["name"]=utf8(f.name);v["apps"]=Json::Array{};for(auto&key:f.apps)v["apps"].items().push_back(utf8(key));j["folders"].items().push_back(std::move(v));}return j;
    }
    void sync(const std::vector<std::wstring>&keys){std::set<std::wstring> seen(order.begin(),order.end());for(auto&f:folders)seen.insert(f.apps.begin(),f.apps.end());for(auto&key:keys)if(appKey(key)&&seen.insert(key).second)order.push_back(key);}
    void detach(const std::wstring&key){auto erase=[&](auto&v){v.erase(std::remove(v.begin(),v.end(),key),v.end());};erase(order);for(auto&f:folders)erase(f.apps);}
    bool move(const std::wstring&key,const std::wstring&destination={},const std::wstring&anchor={},bool after=false){
        auto f=folder(destination);if(!contains(key)||key==anchor||(!destination.empty()&&!f)||(f&&folderKey(key)))return false;
        auto&list=f?f->apps:order;if(!anchor.empty()&&std::find(list.begin(),list.end(),anchor)==list.end())return false;
        detach(key);auto at=anchor.empty()?list.end():std::find(list.begin(),list.end(),anchor);if(after&&at!=list.end())++at;list.insert(at,key);return true;
    }
    std::wstring create(const std::wstring&label){
        if(folders.size()>=128)return {};auto title=name(label);if(title.empty())return {};
        int next=1;while(folder(L"folder:"+std::to_wstring(next)))++next;auto id=L"folder:"+std::to_wstring(next);folders.push_back({id,title,{}});order.push_back(id);return id;
    }
    std::wstring group(const std::wstring&source,const std::wstring&target){
        if(source==target||!appKey(source)||!appKey(target)||!contains(source)||!contains(target)||!owner(target).empty())return {};
        auto id=create(L"新建文件夹");if(id.empty())return {};move(id,{},target);move(target,id);move(source,id);return id;
    }
    bool rename(const std::wstring&id,const std::wstring&label){auto f=folder(id);auto title=name(label);if(!f||title.empty())return false;f->name=title;return true;}
    bool dissolve(const std::wstring&id){
        auto f=folder(id);if(!f)return false;auto members=f->apps;auto at=std::find(order.begin(),order.end(),id);auto pos=at==order.end()?order.size():(size_t)(at-order.begin());
        detach(id);order.insert(order.begin()+std::min(pos,order.size()),members.begin(),members.end());folders.erase(std::remove_if(folders.begin(),folders.end(),[&](auto&v){return v.id==id;}),folders.end());return true;
    }
};
