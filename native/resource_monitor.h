// Pure helpers for the top-bar resource capsule and its detail panel.
// No state, no threads, no I/O: sampling stays in resource_monitor.inc on the
// existing main-thread timer; these helpers only clamp, format and test.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cwchar>
#include <string>

namespace vaultres {

inline constexpr int HistorySize=32;
inline constexpr int WarnCpuPercent=85;
inline constexpr int WarnMemoryPercent=85;
inline constexpr int WarnDiskPercent=90;
inline constexpr int WarnDiskWarmPercent=75;
inline constexpr int MaxDiskDrives=8;

inline int clampPercent(int value){
    return std::clamp(value,0,100);
}

// 0..100 for a ratio with a safe zero denominator. Used by the usage bar and
// selftest so an unavailable disk (total 0) never prints NaN%.
inline int usedPercent(uint64_t total,uint64_t freeBytes){
    if(total==0||freeBytes>total)return -1;
    double p=100.0*(double)(total-freeBytes)/(double)total;
    if(!std::isfinite(p))return -1;
    return clampPercent((int)std::lround(p));
}

template<class T,int N>
inline void pushHistory(T (&values)[N],int& count,T value){
    if(count<N){values[count++]=value;return;}
    std::move(values+1,values+N,values);
    values[N-1]=value;
}

struct NetCounters {
    uint64_t in=0,out=0;
    bool valid=false;
};
struct NetRates {
    double rx=0,tx=0;
    bool valid=false;
};
// Rates from two absolute interface counter snapshots. Negative deltas (NIC
// reset, adapter switched) produce 0, never a huge spike.
inline NetRates netRates(const NetCounters& before,const NetCounters& after,double elapsedSeconds){
    NetRates r;
    if(!before.valid||!after.valid||elapsedSeconds<=0.0001||after.in<before.in||after.out<before.out)return r;
    r.rx=(double)(after.in-before.in)/elapsedSeconds;
    r.tx=(double)(after.out-before.out)/elapsedSeconds;
    r.valid=std::isfinite(r.rx)&&std::isfinite(r.tx)&&r.rx>=0&&r.tx>=0;
    if(!r.valid){r.rx=r.tx=0;return r;}
    // A suspended/resumed clock can make the delta span hours: clamp absurd
    // interface counter rates to zero rather than showing petabytes/s.
    if(r.rx>1e12||r.tx>1e12){r.rx=r.tx=0;r.valid=false;}
    return r;
}

// Compact rate for the 30px top bar capsule: "0B", "820B", "12.3K", "1.2M".
inline std::wstring formatRateShort(double bytesPerSecond){
    if(!std::isfinite(bytesPerSecond)||bytesPerSecond<0)bytesPerSecond=0;
    wchar_t b[48];
    if(bytesPerSecond<1024)swprintf_s(b,L"%.0fB",bytesPerSecond);
    else if(bytesPerSecond<1024.0*1024){double v=bytesPerSecond/1024;if(v<10)swprintf_s(b,L"%.1fK",v);else swprintf_s(b,L"%.0fK",v);}
    else if(bytesPerSecond<1024.0*1024*1024){double v=bytesPerSecond/(1024.0*1024);if(v<10)swprintf_s(b,L"%.1fM",v);else swprintf_s(b,L"%.0fM",v);}
    else{double v=bytesPerSecond/(1024.0*1024*1024);swprintf_s(b,L"%.1fG",v);}
    return b;
}
inline std::wstring formatRate(double bytesPerSecond){
    if(!std::isfinite(bytesPerSecond)||bytesPerSecond<0)bytesPerSecond=0;
    wchar_t b[56];
    if(bytesPerSecond<1024)swprintf_s(b,L"%.0f B/s",bytesPerSecond);
    else if(bytesPerSecond<1024.0*1024){double v=bytesPerSecond/1024;if(v<10)swprintf_s(b,L"%.1f KB/s",v);else swprintf_s(b,L"%.0f KB/s",v);}
    else if(bytesPerSecond<1024.0*1024*1024){double v=bytesPerSecond/(1024.0*1024);if(v<10)swprintf_s(b,L"%.2f MB/s",v);else swprintf_s(b,L"%.1f MB/s",v);}
    else{double v=bytesPerSecond/(1024.0*1024*1024);swprintf_s(b,L"%.2f GB/s",v);}
    return b;
}
// Human-readable persistent sizes ("19.8 GB", "953 GB").
inline std::wstring formatBytes(uint64_t bytes){
    wchar_t b[48];
    double gb=(double)bytes/(1024.0*1024*1024);
    if(gb>=1000||bytes==0)swprintf_s(b,L"%.0f GB",gb);
    else if(gb>=10)swprintf_s(b,L"%.1f GB",gb);
    else swprintf_s(b,L"%.2f GB",gb);
    return b;
}
inline std::wstring percentText(int value){
    if(value<0)return L"–";
    return std::to_wstring(value)+L"%";
}
inline bool alarm(int value,int threshold){
    return value>=threshold;
}

// Shared runtime state for the top-bar capsule. Fixed-size arrays only; one
// instance lives in App so no heap bookkeeping is needed per sample.
struct ResourceState {
    int cpuPercent=-1,memPercent=-1,diskPercent=-1;
    double rxPerSec=0,txPerSec=0;
    uint64_t memTotal=0,memAvail=0,diskTotal=0,diskFree=0;
    struct DiskInfo {wchar_t letter=0;wchar_t label[32]={};uint64_t total=0,available=0;int percent=-1;};
    DiskInfo drives[MaxDiskDrives];int driveCount=0;
    bool netValid=false;
    uint64_t lastSampleAt=0,lastDiskSampleAt=0,sampleCount=0,diskSampleCount=0;
    int rxHistory[HistorySize]={}; // KiB/s, oldest first
    int txHistory[HistorySize]={};
    int rxCount=0,txCount=0;
    NetCounters prevNet;
    double prevNetAtSeconds=0;
};
// Detail panel height: baseline layout plus one 54px Disk Meter row per drive.
inline int resourceDetailHeight(int drives){return 414+std::max(1,drives)*54;}

} // namespace vaultres
