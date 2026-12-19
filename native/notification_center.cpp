#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include "notification_center.h"

#include <winrt/base.h>
#include <winrt/Windows.ApplicationModel.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.UI.Notifications.h>
#include <winrt/Windows.UI.Notifications.Management.h>
#include <cwctype>

namespace {
using namespace winrt::Windows::UI::Notifications::Management;
using namespace winrt::Windows::UI::Notifications;
using namespace winrt::Windows::Foundation;

bool ensureApartment(){
    static thread_local bool tried=false,ready=false;
    if(tried)return ready;
    tried=true;
    try{
        // C++/WinRT's base.h initializes the apartment automatically on first use.
        winrt::init_apartment(winrt::apartment_type::multi_threaded);
        ready=true;
    }catch(...){ready=false;}
    return ready;
}
}

SystemToastRead readSystemToasts(){
    SystemToastRead out;
    try{
        if(!ensureApartment()){out.error=L"WinRT apartment unavailable";return out;}
        auto listener=UserNotificationListener::Current();
        auto status=listener.GetAccessStatus();
        out.access=(int)status;
        if(status==UserNotificationListenerAccessStatus::Unspecified){
            // First use on this machine: let Windows decide (usually no prompt
            // for unpackaged desktop apps; it simply reports Allowed/Denied).
            out.accessRequested=true;
            status=listener.RequestAccessAsync().get();
            out.access=(int)status;
        }
        if(status!=UserNotificationListenerAccessStatus::Allowed){
            out.error=L"notification center access status "+std::to_wstring((int)status);
            return out;
        }
        auto list=listener.GetNotificationsAsync(NotificationKinds::Toast).get();
        out.items.reserve(list.Size());
        for(auto const&item:list){
            try{
                SystemToast t;
                t.id=(uint32_t)item.Id();
                t.created=(int64_t)item.CreationTime().time_since_epoch().count();
                auto app=item.AppInfo();
                auto id=app.AppUserModelId();if(!id.empty())t.appId=id.c_str();
                auto display=app.DisplayInfo().DisplayName();if(!display.empty())t.display=display.c_str();
                try{
                    auto binding=item.Notification().Visual().GetBinding(KnownNotificationBindings::ToastGeneric());
                    if(binding){
                        for(auto const&element:binding.GetTextElements()){
                            auto text=element.Text();if(!text.empty()){
                                auto value=toastTrim(text.c_str());
                                if(!value.empty())t.texts.push_back(std::move(value));
                            }
                        }
                    }
                }catch(...){ /* malformed/third-party toast XML: keep app identity */ }
                if(notificationTexts(t.display,t.appId,t.display,t.texts,t.title,t.body))t.hasText=true;
                out.items.push_back(std::move(t));
            }catch(...){ /* skip one unreadable toast */ }
        }
        out.ok=true;
    }catch(winrt::hresult_error const&e){
        out.error=e.message().c_str();
    }catch(...){
        out.error=L"WinRT notification listener failed";
    }
    return out;
}

bool removeSystemToast(uint32_t id){
    try{
        if(!ensureApartment())return false;
        winrt::Windows::UI::Notifications::Management::UserNotificationListener::Current().RemoveNotification((uint32_t)id);
        return true;
    }catch(...){return false;}
}

namespace {
struct Watcher {
    HWND hwnd=nullptr;UINT message=0;HANDLE stop=nullptr;HANDLE ready=nullptr;
    std::thread thread;bool running=false;
} g_watcher;
}

bool startSystemToastWatcher(HWND hwnd, UINT message){
    if(g_watcher.running)return true;
    try{
        g_watcher.hwnd=hwnd;g_watcher.message=message;
        g_watcher.stop=CreateEventW(nullptr,TRUE,FALSE,nullptr);
        g_watcher.ready=CreateEventW(nullptr,TRUE,FALSE,nullptr);
        g_watcher.running=true;
        g_watcher.thread=std::thread([]{
            try{
                winrt::init_apartment(winrt::apartment_type::multi_threaded);
                using winrt::Windows::UI::Notifications::Management::UserNotificationListener;
                using winrt::Windows::UI::Notifications::Management::UserNotificationListenerAccessStatus;
                auto listener=UserNotificationListener::Current();
                if(listener.GetAccessStatus()!=UserNotificationListenerAccessStatus::Allowed){
                    try{listener.RequestAccessAsync().get();}catch(...){}
                }
                auto token=listener.NotificationChanged([](auto const&,auto const&){
                    if(g_watcher.hwnd&&g_watcher.message)PostMessageW(g_watcher.hwnd,g_watcher.message,0,0);
                });
                SetEvent(g_watcher.ready);
                WaitForSingleObject(g_watcher.stop,INFINITE);
                try{listener.NotificationChanged(token);}catch(...){}
            }catch(...){SetEvent(g_watcher.ready);}
        });
        WaitForSingleObject(g_watcher.ready,3000);
        return true;
    }catch(...){g_watcher.running=false;return false;}
}

void stopSystemToastWatcher(){
    if(!g_watcher.running)return;
    g_watcher.running=false;
    if(g_watcher.stop)SetEvent(g_watcher.stop);
    if(g_watcher.thread.joinable())g_watcher.thread.join();
    if(g_watcher.stop)CloseHandle(g_watcher.stop);
    if(g_watcher.ready)CloseHandle(g_watcher.ready);
    g_watcher.stop=nullptr;g_watcher.ready=nullptr;g_watcher.hwnd=nullptr;
}
