#pragma once
#include <windows.h>
#include <string>
#include <vector>

struct WorldCityInfo {const wchar_t* id;const wchar_t* city;const wchar_t* winZone;};

inline const std::vector<WorldCityInfo>& worldCityCatalog(){
    static const std::vector<WorldCityInfo> cities={
        {L"Asia/Tokyo",L"东京",L"Tokyo Standard Time"},
        {L"Europe/London",L"伦敦",L"GMT Standard Time"},
        {L"America/New_York",L"纽约",L"Eastern Standard Time"},
        {L"America/Los_Angeles",L"洛杉矶",L"Pacific Standard Time"},
        {L"Europe/Paris",L"巴黎",L"Romance Standard Time"},
        {L"Australia/Sydney",L"悉尼",L"AUS Eastern Standard Time"},
        {L"Asia/Singapore",L"新加坡",L"Singapore Standard Time"},
        {L"Asia/Dubai",L"迪拜",L"Arabian Standard Time"},
        {L"UTC",L"UTC 协调世界时",L"UTC"},
        {L"Asia/Shanghai",L"上海",L"China Standard Time"}
    };
    return cities;
}
inline const WorldCityInfo* findWorldCity(const std::wstring& id){
    for(auto&c:worldCityCatalog())if(id==c.id)return &c;
    return nullptr;
}
// Convert current UTC to the given Windows time-zone key using the registry
// TZI definition + SystemTimeToTzSpecificLocalTime (DST handled by Windows).
inline bool currentTimeInZone(const wchar_t* winZone,SYSTEMTIME& localOut){
    if(!winZone||!*winZone)return false;
    std::wstring keyPath=std::wstring(L"SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Time Zones\\")+winZone;
    HKEY key=nullptr;if(RegOpenKeyExW(HKEY_LOCAL_MACHINE,keyPath.c_str(),0,KEY_READ,&key)!=ERROR_SUCCESS)return false;
    struct RegTzi{LONG bias,standardBias,daylightBias;SYSTEMTIME standardDate,daylightDate;};
    RegTzi raw={};DWORD size=sizeof(raw),type=0;
    LONG status=RegQueryValueExW(key,L"TZI",nullptr,&type,(LPBYTE)&raw,&size);
    RegCloseKey(key);
    if(status!=ERROR_SUCCESS||type!=REG_BINARY||size<sizeof(raw))return false;
    TIME_ZONE_INFORMATION tz={};
    tz.Bias=raw.bias;tz.StandardBias=raw.standardBias;tz.DaylightBias=raw.daylightBias;tz.StandardDate=raw.standardDate;tz.DaylightDate=raw.daylightDate;
    SYSTEMTIME utc={};GetSystemTime(&utc);
    if(!SystemTimeToTzSpecificLocalTime(&tz,&utc,&localOut))return false;
    return true;
}
inline long long worldDateSerial(const SYSTEMTIME&s){return (long long)s.wYear*372+(long long)s.wMonth*31+s.wDay;}
inline std::wstring worldDayLabel(const SYSTEMTIME&zone,const SYSTEMTIME&local){
    long long diff=worldDateSerial(zone)-worldDateSerial(local);
    if(diff==0)return L"今天";
    if(diff==1)return L"明天";
    if(diff==-1)return L"昨天";
    return (diff>0?L"+":L"")+std::to_wstring(diff)+L"天";
}
