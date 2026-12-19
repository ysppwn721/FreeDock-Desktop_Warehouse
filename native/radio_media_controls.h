#pragma once
#include "core.h"
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Devices.Radios.h>
#include <winrt/Windows.Devices.Enumeration.h>
#include <winrt/Windows.Devices.Bluetooth.h>
#include <winrt/Windows.Media.Control.h>
#include <winrt/Windows.Storage.Streams.h>
#include "media_cover.h"

// Only called by the lazily created MTA control worker. Async requests have a
// deadline; no system permission request or device discovery/pairing is started.
template<class T> inline auto controlAwait(T op,int milliseconds=1600){
    if(op.wait_for(std::chrono::milliseconds(milliseconds))!=winrt::Windows::Foundation::AsyncStatus::Completed){op.Cancel();throw std::runtime_error("系统响应超时，请重试");}return op.GetResults();
}
inline Json bluetoothState(bool devices=false){
    using namespace winrt::Windows::Devices;Json j=Json::Object{};j["available"]=false;j["on"]=false;j["devices"]=Json::Array{};
    try{auto radios=controlAwait(Radios::Radio::GetRadiosAsync());for(auto radio:radios)if(radio.Kind()==Radios::RadioKind::Bluetooth){j["available"]=true;auto state=radio.State();j["on"]=state==Radios::RadioState::On;j["controllable"]=state!=Radios::RadioState::Disabled&&state!=Radios::RadioState::Unknown;j["name"]=utf8(std::wstring(radio.Name()));}
        if(devices&&j["available"].boolean()&&j["on"].boolean()){
            auto properties=winrt::single_threaded_vector<winrt::hstring>({L"System.Devices.Aep.IsConnected",L"System.Devices.ContainerId"});
            std::set<std::wstring> seen;
            for(auto selector:{Bluetooth::BluetoothDevice::GetDeviceSelectorFromPairingState(true),Bluetooth::BluetoothLEDevice::GetDeviceSelectorFromPairingState(true)}){
                auto list=controlAwait(Enumeration::DeviceInformation::FindAllAsync(selector,properties,Enumeration::DeviceInformationKind::AssociationEndpoint),2500);
                for(auto d:list){
                    if(j["devices"].items().size()>=64)break;
                    auto props=d.Properties();auto name=std::wstring(d.Name());if(name.empty())continue;
                    auto id=std::wstring(d.Id());if(auto container=props.TryLookup(L"System.Devices.ContainerId")){auto guid=winrt::unbox_value_or<winrt::guid>(container,{});if(guid!=winrt::guid{})id=winrt::to_hstring(guid).c_str();}
                    bool connected=winrt::unbox_value_or<bool>(props.TryLookup(L"System.Devices.Aep.IsConnected"),false);
                    if(!seen.insert(id).second){if(connected)for(auto& row:j["devices"].items())if(row["id"].str()==utf8(id))row["connected"]=true;continue;}
                    Json row=Json::Object{};row["id"]=utf8(id);row["name"]=utf8(name);row["paired"]=d.Pairing().IsPaired();row["connected"]=connected;j["devices"].items().push_back(std::move(row));
                }
            }
            std::stable_sort(j["devices"].items().begin(),j["devices"].items().end(),[](const Json& a,const Json& b){return a["connected"].boolean()>b["connected"].boolean();});
        }if(!j["available"].boolean())j["error"]="未找到可用蓝牙适配器";
    }catch(...){j["error"]="Windows 未提供蓝牙状态，可在系统设备设置中查看";}return j;
}
inline bool bluetoothSet(bool on){using namespace winrt::Windows::Devices::Radios;try{auto radios=controlAwait(Radio::GetRadiosAsync());bool found=false,ok=true;for(auto radio:radios)if(radio.Kind()==RadioKind::Bluetooth){found=true;ok=controlAwait(radio.SetStateAsync(on?RadioState::On:RadioState::Off))==RadioAccessStatus::Allowed&&ok;}return found&&ok;}catch(...){return false;}}
inline Json mediaState(){
    using namespace winrt::Windows::Media::Control;Json j=Json::Object{};j["available"]=false;
    try{auto manager=controlAwait(GlobalSystemMediaTransportControlsSessionManager::RequestAsync());auto session=manager.GetCurrentSession();if(!session)return j;auto info=session.GetPlaybackInfo();auto controls=info.Controls();auto properties=controlAwait(session.TryGetMediaPropertiesAsync());
        j["available"]=true;j["app"]=utf8(std::wstring(session.SourceAppUserModelId()));j["title"]=utf8(std::wstring(properties.Title()));j["artist"]=utf8(std::wstring(properties.Artist()));j["album"]=utf8(std::wstring(properties.AlbumTitle()));j["playing"]=info.PlaybackStatus()==GlobalSystemMediaTransportControlsSessionPlaybackStatus::Playing;
        j["play"]=controls.IsPlayPauseToggleEnabled();j["prev"]=controls.IsPreviousEnabled();j["next"]=controls.IsNextEnabled();
        // Album artwork from the same SMTC media properties; re-encoded to a small PNG data URI for D2D.
        try{
            auto reference=properties.Thumbnail();
            if(reference){
                auto stream=controlAwait(reference.OpenReadAsync(),1200);
                if(stream){
                    uint64_t total=stream.Size();
                    if(total>0&&total<=2u*1024*1024){
                        using winrt::Windows::Storage::Streams::DataReader;
                        DataReader reader(stream.GetInputStreamAt(0));
                        uint32_t loaded=controlAwait(reader.LoadAsync((uint32_t)total),1200);
                        if(loaded>0&&loaded<=2u*1024*1024){
                            std::vector<BYTE> bytes(loaded);
                            reader.ReadBytes(winrt::array_view<BYTE>(bytes));
                            std::string cover=makeCoverDataUri(bytes,128,220000);
                            if(!cover.empty())j["cover"]=std::move(cover);
                        }
                    }
                }
            }
        }catch(...){}
    }catch(...){j["error"]="暂时无法读取播放信息";}return j;
}
inline bool mediaCommand(const std::string&command,const std::string&expected){
    using namespace winrt::Windows::Media::Control;try{auto manager=controlAwait(GlobalSystemMediaTransportControlsSessionManager::RequestAsync());auto session=manager.GetCurrentSession();if(!session||utf8(std::wstring(session.SourceAppUserModelId()))!=expected)return false;
        auto c=session.GetPlaybackInfo().Controls();if(command=="play"&&c.IsPlayPauseToggleEnabled())return controlAwait(session.TryTogglePlayPauseAsync());if(command=="prev"&&c.IsPreviousEnabled())return controlAwait(session.TrySkipPreviousAsync());if(command=="next"&&c.IsNextEnabled())return controlAwait(session.TrySkipNextAsync());
    }catch(...){}return false;
}
inline Json powerState(){SYSTEM_POWER_STATUS p={};Json j=Json::Object{};j["available"]=GetSystemPowerStatus(&p)!=FALSE;if(!j["available"].boolean())return j;j["battery"]=p.BatteryFlag!=128&&p.BatteryFlag!=255;j["charging"]=(p.BatteryFlag&8)!=0;j["ac"]=p.ACLineStatus==1;j["percent"]=p.BatteryLifePercent<=100?(int)p.BatteryLifePercent:-1;j["minutes"]=p.BatteryLifeTime!=DWORD(-1)?(int)(p.BatteryLifeTime/60):-1;return j;}
