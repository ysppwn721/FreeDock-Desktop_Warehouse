#pragma once
#include <windows.h>
#include <algorithm>
#include <cstdint>
#include <string>
#include <vector>

// Windows notification-center (WinRT UserNotificationListener) bridge.
// Apps such as Weixin 4.x and QQNT publish standard toasts there; reading them
// needs no injection, no UIA tree walking and no app-specific hooks.
struct SystemToast {
    uint32_t id=0;
    int64_t created=0;          // 100 ns ticks since 1601-01-01 (Windows FILETIME epoch)
    std::wstring appId,display; // AUMID and localized display name
    std::wstring title,body;    // derived by notificationTexts()
    std::vector<std::wstring> texts;
    bool hasText=false;
};
struct SystemToastRead {
    bool ok=false;
    int access=-1;              // UserNotificationListenerAccessStatus value
    bool accessRequested=false;
    std::wstring error;
    std::vector<SystemToast> items;
};

// Blocking read; call from an MTA thread with COM initialized. The WinRT
// apartment is initialized lazily on the calling thread by readSystemToasts.
SystemToastRead readSystemToasts();
// Remove one toast from Action Center after the Dock card is opened/dismissed.
bool removeSystemToast(uint32_t id);
// Optional event source: posts `message` to `hwnd` whenever Windows reports a
// notification-center change. Polling stays as the fallback.
bool startSystemToastWatcher(HWND hwnd, UINT message);
void stopSystemToastWatcher();

inline std::wstring toastTrim(std::wstring s){
    auto first=s.find_first_not_of(L" \t\r\n");
    if(first==std::wstring::npos)return {};
    auto last=s.find_last_not_of(L" \t\r\n");
    return s.substr(first,last-first+1);
}
inline std::wstring toastLower(std::wstring s){
    for(auto&c:s)if(c<128)c=(wchar_t)towlower(c);
    return s;
}
// Split an app's toast texts into title (sender/conversation) and body.
// Windows prepends the app name as text[0] for classic toasts; chat apps often
// omit it because the toast already carries the app identity. Both shapes work.
inline bool notificationTexts(const std::wstring&appId,const std::wstring&appName,const std::wstring&shownApp,const std::vector<std::wstring>&raw,std::wstring&title,std::wstring&body){
    std::vector<std::wstring> texts;
    for(auto&t:raw){auto v=toastTrim(t);if(!v.empty())texts.push_back(std::move(v));}
    if(texts.empty())return false;
    auto same=[&](const std::wstring&a,const std::wstring&b){return !a.empty()&&!b.empty()&&toastLower(a)==toastLower(b);};
    if(same(texts.front(),appId)||same(texts.front(),shownApp)||same(texts.front(),appName))texts.erase(texts.begin());
    if(texts.empty()){title=appName;body.clear();return true;}
    if(texts.size()>=2){title=texts[0];body.clear();for(size_t i=1;i<texts.size();++i){if(i>1)body+=L"\n";body+=texts[i];}}
    else{title=appName;body=texts[0];}
    return true;
}
