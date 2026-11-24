#pragma once
#include "core.h"
#include <mmdeviceapi.h>
#include <endpointvolume.h>
#include <functiondiscoverykeys_devpkey.h>
#include <audioclient.h>
#include <audiopolicy.h>

// Windows has no public desktop setter for the default render endpoint.
// Isolate the system policy interface and verify/rollback the two render roles.
struct __declspec(uuid("f8679f50-850a-41cf-9c72-430f290290c8")) AudioPolicy: IUnknown {
    virtual HRESULT STDMETHODCALLTYPE GetMixFormat(PCWSTR,WAVEFORMATEX**)=0;
    virtual HRESULT STDMETHODCALLTYPE GetDeviceFormat(PCWSTR,INT,WAVEFORMATEX**)=0;
    virtual HRESULT STDMETHODCALLTYPE ResetDeviceFormat(PCWSTR)=0;
    virtual HRESULT STDMETHODCALLTYPE SetDeviceFormat(PCWSTR,WAVEFORMATEX*,WAVEFORMATEX*)=0;
    virtual HRESULT STDMETHODCALLTYPE GetProcessingPeriod(PCWSTR,INT,INT64*,INT64*)=0;
    virtual HRESULT STDMETHODCALLTYPE SetProcessingPeriod(PCWSTR,INT64*)=0;
    virtual HRESULT STDMETHODCALLTYPE GetShareMode(PCWSTR,void*)=0;
    virtual HRESULT STDMETHODCALLTYPE SetShareMode(PCWSTR,void*)=0;
    virtual HRESULT STDMETHODCALLTYPE GetPropertyValue(PCWSTR,const PROPERTYKEY&,PROPVARIANT*)=0;
    virtual HRESULT STDMETHODCALLTYPE SetPropertyValue(PCWSTR,const PROPERTYKEY&,PROPVARIANT*)=0;
    virtual HRESULT STDMETHODCALLTYPE SetDefaultEndpoint(PCWSTR,ERole)=0;
    virtual HRESULT STDMETHODCALLTYPE SetEndpointVisibility(PCWSTR,INT)=0;
};
inline ComPtr<IMMDeviceEnumerator> audioEnumerator(){ComPtr<IMMDeviceEnumerator> e;CoCreateInstance(__uuidof(MMDeviceEnumerator),nullptr,CLSCTX_ALL,IID_PPV_ARGS(&e));return e;}
inline std::wstring audioId(IMMDevice*d){LPWSTR id=nullptr;std::wstring out;if(d&&SUCCEEDED(d->GetId(&id))){out=id;CoTaskMemFree(id);}return out;}
inline ComPtr<IMMDevice> defaultAudio(IMMDeviceEnumerator*e,ERole role=eMultimedia){ComPtr<IMMDevice>d;if(e)e->GetDefaultAudioEndpoint(eRender,role,&d);return d;}
inline ComPtr<IAudioEndpointVolume> audioVolume(const std::wstring&id={}){
    auto e=audioEnumerator();ComPtr<IMMDevice>d;if(e){if(id.empty())d=defaultAudio(e.Get());else e->GetDevice(id.c_str(),&d);}ComPtr<IAudioEndpointVolume>v;
    if(d){DWORD state=0;if(SUCCEEDED(d->GetState(&state))&&state==DEVICE_STATE_ACTIVE)d->Activate(__uuidof(IAudioEndpointVolume),CLSCTX_ALL,nullptr,(void**)v.GetAddressOf());}return v;
}
inline Json audioState(){
    Json j=Json::Object{};j["available"]=false;j["devices"]=Json::Array{};auto e=audioEnumerator();if(!e){j["error"]="无法访问音频服务";return j;}auto current=defaultAudio(e.Get());auto id=audioId(current.Get());j["id"]=utf8(id);
    auto v=audioVolume(id);float level=0;BOOL muted=FALSE;if(v&&SUCCEEDED(v->GetMasterVolumeLevelScalar(&level))&&SUCCEEDED(v->GetMute(&muted))){j["available"]=true;j["level"]=(int)std::lround(level*100);j["muted"]=muted!=FALSE;}
    ComPtr<IMMDeviceCollection>devices;if(SUCCEEDED(e->EnumAudioEndpoints(eRender,DEVICE_STATE_ACTIVE,&devices))){UINT count=0;devices->GetCount(&count);
        for(UINT i=0;i<count&&i<64;++i){ComPtr<IMMDevice>d;if(FAILED(devices->Item(i,&d)))continue;auto key=audioId(d.Get());if(key.empty())continue;Json row=Json::Object{};row["id"]=utf8(key);row["selected"]=key==id;
            ComPtr<IPropertyStore>props;PROPVARIANT name;PropVariantInit(&name);if(SUCCEEDED(d->OpenPropertyStore(STGM_READ,&props))&&SUCCEEDED(props->GetValue(PKEY_Device_FriendlyName,&name))&&name.vt==VT_LPWSTR)row["name"]=utf8(name.pwszVal);PropVariantClear(&name);if(row["name"].str().empty())row["name"]="音频输出设备";
            if(key==id)j["name"]=row["name"];j["devices"].items().push_back(std::move(row));
        }}if(!j["available"].boolean())j["error"]="没有可用的声音输出设备";return j;
}
inline bool audioSetVolume(int value,const std::wstring&id={}){auto v=audioVolume(id);return v&&SUCCEEDED(v->SetMasterVolumeLevelScalar(std::clamp(value,0,100)/100.f,nullptr));}
inline bool audioSetSystemVolume(int value){
    // The home slider controls the current playback device, including after hot-plug.
    auto endpoint=audioVolume();
    if(!endpoint||FAILED(endpoint->SetMasterVolumeLevelScalar(std::clamp(value,0,100)/100.f,nullptr)))return false;
    BOOL muted=FALSE;
    return value<=0||(SUCCEEDED(endpoint->GetMute(&muted))&&(!muted||SUCCEEDED(endpoint->SetMute(FALSE,nullptr))));
}
inline bool audioSetMute(bool mute,const std::wstring&id={}){auto v=audioVolume(id);return v&&SUCCEEDED(v->SetMute(mute,nullptr));}
inline bool audioSelect(const std::wstring&id){
    if(id.empty())return false;auto e=audioEnumerator();ComPtr<IMMDevice>d;DWORD state=0;if(!e||FAILED(e->GetDevice(id.c_str(),&d))||FAILED(d->GetState(&state))||state!=DEVICE_STATE_ACTIVE)return false;
    auto oldConsole=audioId(defaultAudio(e.Get(),eConsole).Get()),oldMedia=audioId(defaultAudio(e.Get()).Get());if(oldConsole==id&&oldMedia==id)return true;
    const CLSID cls={0x870af99c,0x171d,0x4f9e,{0xaf,0x0d,0xe6,0x3d,0xf4,0x0c,0x2b,0xc9}};ComPtr<AudioPolicy>policy;if(FAILED(CoCreateInstance(cls,nullptr,CLSCTX_ALL,IID_PPV_ARGS(&policy))))return false;
    bool ok=SUCCEEDED(policy->SetDefaultEndpoint(id.c_str(),eConsole))&&SUCCEEDED(policy->SetDefaultEndpoint(id.c_str(),eMultimedia));
    ok=ok&&audioId(defaultAudio(e.Get()).Get())==id&&audioId(defaultAudio(e.Get(),eConsole).Get())==id;
    if(!ok){if(!oldConsole.empty())policy->SetDefaultEndpoint(oldConsole.c_str(),eConsole);if(!oldMedia.empty())policy->SetDefaultEndpoint(oldMedia.c_str(),eMultimedia);}return ok;
}

inline Json audioMixer(const Json* target=nullptr,int value=0,bool mute=false,bool* applied=nullptr){
    Json rows=Json::Array{};auto devices=audioEnumerator();auto endpoint=defaultAudio(devices.Get());
    auto endpointId=utf8(audioId(endpoint.Get()));ComPtr<IAudioSessionManager2> manager;
    ComPtr<IAudioSessionEnumerator> sessions;int count=0;
    if(!endpoint||(target&&(*target)["endpoint"].str()!=endpointId)||
       FAILED(endpoint->Activate(__uuidof(IAudioSessionManager2),CLSCTX_ALL,nullptr,(void**)manager.GetAddressOf()))||
       FAILED(manager->GetSessionEnumerator(&sessions))||FAILED(sessions->GetCount(&count)))return rows;
    std::map<std::string,size_t> groups;bool matched=false,success=true;
    for(int i=0;i<count;++i){
        ComPtr<IAudioSessionControl> base;ComPtr<IAudioSessionControl2> session;ComPtr<ISimpleAudioVolume> volume;
        AudioSessionState state;
        if(FAILED(sessions->GetSession(i,&base))||FAILED(base.As(&session))||FAILED(base.As(&volume))||
           FAILED(base->GetState(&state))||state==AudioSessionStateExpired)continue;
        DWORD pid=0;session->GetProcessId(&pid);std::wstring name,key;
        if(session->IsSystemSoundsSession()==S_OK){key=L"system-sounds";name=L"系统声音";}
        else{
            wchar_t path[32768];DWORD length=ARRAYSIZE(path);HANDLE process=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);
            if(process){if(QueryFullProcessImageNameW(process,0,path,&length)){key=lower(path);name=fs::path(path).stem().wstring();}CloseHandle(process);}
            if(key.empty()){LPWSTR instance=nullptr;if(FAILED(session->GetSessionInstanceIdentifier(&instance))||!instance)continue;key=instance;CoTaskMemFree(instance);name=L"音频会话 "+std::to_wstring(pid);}
        }
        auto id=utf8(key);
        if(target){
            if(id!=(*target)["id"].str())continue;
            matched=true;HRESULT hr=mute?volume->SetMute(value!=0,nullptr):volume->SetMasterVolume(std::clamp(value,0,100)/100.f,nullptr);
            if(!mute&&value>0&&SUCCEEDED(hr))hr=volume->SetMute(FALSE,nullptr);
            success=success&&SUCCEEDED(hr);continue;
        }
        float level=0;BOOL muted=FALSE;if(FAILED(volume->GetMasterVolume(&level))||FAILED(volume->GetMute(&muted)))continue;
        auto it=groups.find(id);
        if(it==groups.end()){
            Json row=Json::Object{};row["id"]=id;row["endpoint"]=endpointId;row["name"]=utf8(name);
            row["level"]=(int)std::lround(level*100);row["muted"]=muted!=FALSE;
            groups[id]=rows.items().size();rows.items().push_back(std::move(row));
        }else{
            auto& row=rows.items()[it->second];row["level"]=std::max((int)row["level"].num(),(int)std::lround(level*100));row["muted"]=row["muted"].boolean()&&muted;
        }
    }
    if(applied)*applied=matched&&success;
    return rows;
}
