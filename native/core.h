#pragma once
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <propkey.h>
#include <wrl/client.h>
#include <filesystem>
#include <fstream>
#include <algorithm>
#include <functional>
#include <thread>
#include <mutex>
#include <condition_variable>
#include <deque>
#include <memory>
#include <chrono>
#include "json.h"
using Microsoft::WRL::ComPtr;
namespace fs=std::filesystem;
inline std::wstring wide(const std::string&s){if(s.empty())return {};int n=MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,s.data(),(int)s.size(),nullptr,0);if(!n)throw std::runtime_error("Invalid UTF-8");std::wstring r(n,0);MultiByteToWideChar(CP_UTF8,0,s.data(),(int)s.size(),&r[0],n);return r;}
inline std::string utf8(const std::wstring&s){if(s.empty())return {};int n=WideCharToMultiByte(CP_UTF8,0,s.data(),(int)s.size(),nullptr,0,nullptr,nullptr);std::string r(n,0);WideCharToMultiByte(CP_UTF8,0,s.data(),(int)s.size(),&r[0],n,nullptr,nullptr);return r;}
inline std::wstring winShunSearchUri(const std::wstring&query){
    constexpr char hex[]="0123456789ABCDEF";std::string encoded;
    for(unsigned char c:utf8(query)){
        bool unreserved=(c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='-'||c=='.'||c=='_'||c=='~';
        if(unreserved)encoded+=(char)c;
        else{encoded+='%';encoded+=hex[c>>4];encoded+=hex[c&15];}
    }
    return wide("winshun://search?q="+encoded);
}
inline bool winShunUriInstalled(){
    HKEY key=nullptr;if(RegOpenKeyExW(HKEY_CLASSES_ROOT,L"winshun\\shell\\open\\command",0,KEY_READ,&key)!=ERROR_SUCCESS)return false;
    wchar_t command[32768]={};DWORD size=sizeof(command),type=0;
    LONG result=RegQueryValueExW(key,nullptr,nullptr,&type,(BYTE*)command,&size);RegCloseKey(key);
    return result==ERROR_SUCCESS&&(type==REG_SZ||type==REG_EXPAND_SZ)&&command[0]!=0;
}
inline std::wstring lower(std::wstring s){std::transform(s.begin(),s.end(),s.begin(),towlower);return s;}
inline std::wstring pathKey(const fs::path&p){auto s=lower(p.wstring());if(s.rfind(L"shell:",0)==0)return s;return lower(fs::absolute(p).lexically_normal().wstring());}
inline std::wstring quote(const std::wstring&s){std::wstring o=L"\"";unsigned sl=0;for(wchar_t c:s){if(c=='\\'){++sl;continue;}if(c=='"')o.append(sl*2+1,L'\\');else o.append(sl,L'\\');sl=0;o+=c;}o.append(sl*2,L'\\');return o+L'"';}
inline uint64_t now(){return GetTickCount64();}
inline long long timestamp(){return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();}
inline std::string readFile(const fs::path&p){std::ifstream f(p,std::ios::binary);if(!f)throw std::runtime_error("Cannot read "+utf8(p.wstring()));return std::string(std::istreambuf_iterator<char>(f),{});}
inline void atomicWrite(const fs::path&p,const std::string&s){fs::create_directories(p.parent_path());fs::path t=p;t+=L".native-tmp";HANDLE h=CreateFileW(t.c_str(),GENERIC_WRITE,0,nullptr,CREATE_ALWAYS,FILE_ATTRIBUTE_NORMAL,nullptr);if(h==INVALID_HANDLE_VALUE)throw std::runtime_error("Cannot create settings temporary file");DWORD n=0;bool ok=WriteFile(h,s.data(),(DWORD)s.size(),&n,nullptr)&&n==s.size()&&FlushFileBuffers(h);CloseHandle(h);if(!ok){DeleteFileW(t.c_str());throw std::runtime_error("Cannot save settings");}for(int i=0;i<3;++i){if(MoveFileExW(t.c_str(),p.c_str(),MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH))return;Sleep(20);}DeleteFileW(t.c_str());throw std::runtime_error("Cannot replace settings");}
inline Json parseOr(const std::string&s,Json d=Json::Object{}){try{return Json::parse(s);}catch(...){return d;}}
inline std::wstring known(REFKNOWNFOLDERID id){PWSTR p=nullptr;std::wstring r;if(SUCCEEDED(SHGetKnownFolderPath(id,0,nullptr,&p))){r=p;CoTaskMemFree(p);}return r;}
inline std::wstring titleOf(HWND h){wchar_t t[1024]={};GetWindowTextW(h,t,1024);return t;}
inline std::wstring exeOf(HWND h){DWORD pid=0;GetWindowThreadProcessId(h,&pid);HANDLE p=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);wchar_t b[32768]={};DWORD n=32768;if(p){QueryFullProcessImageNameW(p,0,b,&n);CloseHandle(p);}return b;}
struct Target {std::wstring exe,args,appId;bool folder=false;std::wstring iconPath;int iconIndex=0;};
inline Target resolve(const fs::path&p){Target r;r.exe=p.wstring();auto value=lower(p.wstring());const std::wstring apps=L"shell:appsfolder\\";if(value.rfind(apps,0)==0){r.exe.clear();r.appId=p.wstring().substr(apps.size());ComPtr<IShellItem2> item;if(SUCCEEDED(SHCreateItemFromParsingName(p.c_str(),nullptr,IID_PPV_ARGS(&item)))){PWSTR target=nullptr,args=nullptr;if(SUCCEEDED(item->GetString(PKEY_Link_TargetParsingPath,&target))&&target){r.exe=target;CoTaskMemFree(target);}if(SUCCEEDED(item->GetString(PKEY_Link_Arguments,&args))&&args){r.args=args;CoTaskMemFree(args);}}return r;}if(lower(p.extension().wstring())==L".lnk"){ComPtr<IShellLinkW> link;if(SUCCEEDED(CoCreateInstance(CLSID_ShellLink,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&link)))){ComPtr<IPersistFile> f;link.As(&f);if(SUCCEEDED(f->Load(p.c_str(),STGM_READ))){wchar_t b[32768]={};link->GetPath(b,32768,nullptr,SLGP_RAWPATH);r.exe=b;link->GetArguments(b,32768);r.args=b;
            if(SUCCEEDED(link->GetIconLocation(b,32768,&r.iconIndex))&&b[0])r.iconPath=b;
            ComPtr<IPropertyStore> props;if(SUCCEEDED(link.As(&props))){PROPERTYKEY k={{0x9f4c2855,0x9f79,0x4B39,{0xA8,0xD0,0xE1,0xD4,0x2D,0xE1,0xD5,0xF3}},5};PROPVARIANT v;PropVariantInit(&v);if(SUCCEEDED(props->GetValue(k,&v))&&v.vt==VT_LPWSTR)r.appId=v.pwszVal;PropVariantClear(&v);}}}}if(r.appId.empty()&&lower(p.extension().wstring())==L".lnk"){ComPtr<IShellItem2> item;if(SUCCEEDED(SHCreateItemFromParsingName(p.c_str(),nullptr,IID_PPV_ARGS(&item)))){PWSTR parsing=nullptr;if(SUCCEEDED(item->GetString(PKEY_Link_TargetParsingPath,&parsing))&&parsing){std::wstring identity=parsing;CoTaskMemFree(parsing);auto bang=identity.find(L'!');if(bang!=std::wstring::npos){auto slash=identity.find_last_of(L"\\/");r.appId=identity.substr(slash==std::wstring::npos?0:slash+1);}}}}std::error_code ec;r.folder=fs::is_directory(r.exe,ec);return r;}
inline std::wstring finalPath(const fs::path&p){HANDLE h=CreateFileW(p.c_str(),0,FILE_SHARE_READ|FILE_SHARE_WRITE|FILE_SHARE_DELETE,nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS,nullptr);if(h==INVALID_HANDLE_VALUE)return {};wchar_t b[32768]={};DWORD n=GetFinalPathNameByHandleW(h,b,32768,FILE_NAME_NORMALIZED);CloseHandle(h);return n&&n<32768?lower(b):L"";}
inline bool within(const fs::path&root,const fs::path&p){auto a=finalPath(root),b=finalPath(p);return !a.empty()&&!b.empty()&&(a==b||(b.size()>a.size()&&b.compare(0,a.size(),a)==0&&b[a.size()]=='\\'));}
struct Entry{std::wstring path,name,category;bool folder=false;uint64_t size=0,modified=0;};
inline std::wstring category(const fs::path&p,bool dir){if(dir)return L"文件夹";auto x=lower(p.extension().wstring());if(x==L".lnk"||x==L".url"||x==L".exe")return L"应用";if(std::wstring(L".png .jpg .jpeg .webp .gif .bmp .svg .ico .heic").find(x+L" ")!=std::wstring::npos&&!x.empty())return L"图片";if(x==L".mp4"||x==L".mkv"||x==L".avi"||x==L".mov"||x==L".mp3"||x==L".wav"||x==L".flac")return L"影音";if(x==L".zip"||x==L".rar"||x==L".7z"||x==L".tar"||x==L".gz")return L"压缩包";if(x==L".pdf"||x==L".docx"||x==L".doc"||x==L".xlsx"||x==L".pptx"||x==L".txt"||x==L".md")return L"文档";return L"其他";}
inline std::vector<Entry> scanFolder(const fs::path&root,bool hidden=false,size_t cap=2048){std::vector<Entry> out;std::error_code ec;for(fs::directory_iterator it(root,fs::directory_options::skip_permission_denied,ec),end;it!=end&&out.size()<cap;it.increment(ec)){if(ec){ec.clear();continue;}auto p=it->path();auto name=p.filename().wstring();DWORD a=GetFileAttributesW(p.c_str());if(lower(name)==L"desktop.ini"||(!hidden&&((a&FILE_ATTRIBUTE_HIDDEN)||(!name.empty()&&name[0]==L'.'))))continue;Entry e;e.path=p.wstring();e.folder=it->is_directory(ec);e.name=lower(p.extension().wstring())==L".lnk"?p.stem().wstring():name;e.category=category(p,e.folder);if(!e.folder)e.size=it->file_size(ec);e.modified=it->last_write_time(ec).time_since_epoch().count();out.push_back(std::move(e));}std::sort(out.begin(),out.end(),[](const Entry&a,const Entry&b){if(a.folder!=b.folder)return a.folder;return StrCmpLogicalW(a.name.c_str(),b.name.c_str())<0;});return out;}
struct Child {
    HANDLE process=nullptr,input=nullptr,output=nullptr;DWORD pid=0;
    bool start(const fs::path&exe,const std::wstring&args,bool pipes=false){SECURITY_ATTRIBUTES sa={sizeof(sa),nullptr,TRUE};HANDLE inR=nullptr,outW=nullptr;if(pipes){if(!CreatePipe(&inR,&input,&sa,0)||!CreatePipe(&output,&outW,&sa,0))return false;SetHandleInformation(input,HANDLE_FLAG_INHERIT,0);SetHandleInformation(output,HANDLE_FLAG_INHERIT,0);}STARTUPINFOW si={sizeof(si)};si.dwFlags=STARTF_USESHOWWINDOW;si.wShowWindow=SW_HIDE;if(pipes){si.dwFlags|=STARTF_USESTDHANDLES;si.hStdInput=inR;si.hStdOutput=outW;si.hStdError=outW;}PROCESS_INFORMATION pi={};std::wstring cmd=quote(exe.wstring())+L" "+args;bool ok=CreateProcessW(exe.c_str(),&cmd[0],nullptr,nullptr,pipes,CREATE_NO_WINDOW,nullptr,exe.parent_path().c_str(),&si,&pi)!=FALSE;if(inR)CloseHandle(inR);if(outW)CloseHandle(outW);if(ok){process=pi.hProcess;pid=pi.dwProcessId;CloseHandle(pi.hThread);}return ok;}
    void stop(){if(input){CloseHandle(input);input=nullptr;}if(process){if(WaitForSingleObject(process,1500)==WAIT_TIMEOUT)TerminateProcess(process,0);CloseHandle(process);process=nullptr;}if(output){CloseHandle(output);output=nullptr;}}
    ~Child(){stop();}
    std::string request(const std::wstring&cmd){std::string s=utf8(cmd)+"\n",result,line;DWORD n=0;if(!input||!WriteFile(input,s.data(),(DWORD)s.size(),&n,nullptr))return {};uint64_t end=now()+12000;char b[4096];while(now()<end){DWORD available=0;if(!PeekNamedPipe(output,nullptr,0,nullptr,&available,nullptr))break;if(!available){if(WaitForSingleObject(process,0)==WAIT_OBJECT_0)break;Sleep(2);continue;}if(!ReadFile(output,b,std::min<DWORD>(available,sizeof(b)),&n,nullptr)||!n)break;result.append(b,n);auto pos=result.find("__DSH_END__");if(pos!=std::string::npos){result.resize(pos);while(!result.empty()&&(result.back()=='\r'||result.back()=='\n'))result.pop_back();return result;}}return {};}
};
// All helper calls and filesystem scans run on one worker; UI never waits for UIA.
struct Worker {
    std::thread t;std::mutex m;std::condition_variable cv;std::deque<std::pair<bool,std::function<void()>>> q;bool stopping=false;
    explicit Worker(DWORD apartment=COINIT_APARTMENTTHREADED){t=std::thread([this,apartment]{CoInitializeEx(nullptr,apartment);for(;;){std::function<void()> f;{std::unique_lock<std::mutex> l(m);cv.wait(l,[this]{return stopping||!q.empty();});if(stopping&&q.empty())break;f=std::move(q.front().second);q.pop_front();}try{f();}catch(...){} }CoUninitialize();});}
    void add(std::function<void()>f,bool urgent=false){{std::lock_guard<std::mutex>l(m);if(stopping)return;auto at=urgent?std::find_if(q.begin(),q.end(),[](auto&item){return !item.first;}):q.end();q.emplace(at,urgent,std::move(f));}cv.notify_one();}
    ~Worker(){{std::lock_guard<std::mutex>l(m);stopping=true;}cv.notify_one();t.join();}
};
