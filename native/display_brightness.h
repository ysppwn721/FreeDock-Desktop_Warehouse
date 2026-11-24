#pragma once
#include <physicalmonitorenumerationapi.h>
#include <highlevelmonitorconfigurationapi.h>
#pragma comment(lib,"dxva2.lib")

inline std::wstring displayName(HMONITOR monitor){
    MONITORINFOEXW info={};info.cbSize=sizeof(info);
    return GetMonitorInfoW(monitor,&info)?info.szDevice:L"";
}
inline bool internalDisplay(const std::wstring& name){
    UINT32 paths=0,modes=0;const UINT32 flags=QDC_ONLY_ACTIVE_PATHS;
    if(GetDisplayConfigBufferSizes(flags,&paths,&modes)!=ERROR_SUCCESS)return false;
    std::vector<DISPLAYCONFIG_PATH_INFO> route(paths);std::vector<DISPLAYCONFIG_MODE_INFO> mode(modes);
    if(QueryDisplayConfig(flags,&paths,route.data(),&modes,mode.data(),nullptr)!=ERROR_SUCCESS)return false;
    for(UINT32 i=0;i<paths;++i){
        auto& source=route[i].sourceInfo;DISPLAYCONFIG_SOURCE_DEVICE_NAME device={};
        device.header={DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,sizeof(device),source.adapterId,source.id};
        if(DisplayConfigGetDeviceInfo(&device.header)!=ERROR_SUCCESS||name!=device.viewGdiDeviceName)continue;
        auto tech=route[i].targetInfo.outputTechnology;
        return tech==DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INTERNAL||tech==DISPLAYCONFIG_OUTPUT_TECHNOLOGY_DISPLAYPORT_EMBEDDED||tech==DISPLAYCONFIG_OUTPUT_TECHNOLOGY_LVDS||tech==DISPLAYCONFIG_OUTPUT_TECHNOLOGY_UDI_EMBEDDED;
    }
    return false;
}
struct MonitorBrightnessHandle{
    PHYSICAL_MONITOR physical={};
    explicit MonitorBrightnessHandle(const std::wstring& name){
        struct Search{const std::wstring& name;HMONITOR found=nullptr;}search{name};
        EnumDisplayMonitors(nullptr,nullptr,[](HMONITOR m,HDC,LPRECT,LPARAM p)->BOOL{
            auto& search=*reinterpret_cast<Search*>(p);if(displayName(m)!=search.name)return TRUE;
            search.found=m;return FALSE;
        },(LPARAM)&search);
        DWORD count=0;if(search.found&&GetNumberOfPhysicalMonitorsFromHMONITOR(search.found,&count)&&count==1)
            GetPhysicalMonitorsFromHMONITOR(search.found,1,&physical);
    }
    ~MonitorBrightnessHandle(){if(physical.hPhysicalMonitor)DestroyPhysicalMonitor(physical.hPhysicalMonitor);}
};
inline Json displayBrightness(const std::wstring& name){
    Json state=Json::Object{};state["available"]=false;
    if(name.empty())return state;
    if(internalDisplay(name)){state=brightnessState();state["driver"]="wmi";}
    else{
        MonitorBrightnessHandle monitor(name);DWORD lo=0,level=0,hi=0;
        if(monitor.physical.hPhysicalMonitor&&GetMonitorBrightness(monitor.physical.hPhysicalMonitor,&lo,&level,&hi)&&hi>lo){
            state["available"]=true;state["driver"]="ddc";state["level"]=(int)std::lround(100.0*(std::clamp(level,lo,hi)-lo)/(hi-lo));
        }
    }
    state["display"]=utf8(name);return state;
}
inline bool setDisplayBrightness(const Json& target,int value){
    auto name=wide(target["display"].str());
    if(name.empty())return false;
    if(target["driver"].str()=="wmi")return internalDisplay(name)&&brightnessSet(value);
    if(target["driver"].str()!="ddc")return false;
    MonitorBrightnessHandle monitor(name);DWORD lo=0,level=0,hi=0;auto h=monitor.physical.hPhysicalMonitor;
    return h&&GetMonitorBrightness(h,&lo,&level,&hi)&&hi>lo&&SetMonitorBrightness(h,lo+(DWORD)std::lround((hi-lo)*std::clamp(value,0,100)/100.0));
}
