#include "../native/core.h"
#include <set>
#include "../native/system_controls.h"
#include <iostream>

// Reads device capabilities and writes the current slider values back unchanged.
int wmain(int argc,wchar_t**argv){
    if(argc!=2)return 2;CoInitializeEx(nullptr,COINIT_MULTITHREADED);Json result=Json::Object{};int exitCode=0;
    auto wifi=wifiState();result["wifiAvailable"]=wifi["available"].boolean();result["wifiNetworkCount"]=(int)wifi["networks"].items().size();
    auto brightness=brightnessState();result["brightnessAvailable"]=brightness["available"].boolean();
    if(brightness["available"].boolean()){int level=(int)brightness["level"].num();bool ok=brightnessSet(level);auto after=brightnessState();bool equal=after["available"].boolean()&&(int)after["level"].num()==level;result["brightnessWriteAccepted"]=ok;result["brightnessPreserved"]=equal;if(!ok||!equal)exitCode=1;}
    Child bridge;if(!bridge.start(argv[1],L"serve",true))return 3;auto audio=bridge.request(L"volume-get");int level=0,muted=0;if(sscanf_s(audio.c_str(),"OK,%d,%d",&level,&muted)==2){bool ok=bridge.request(L"volume-set "+std::to_wstring(level))=="OK";bool equal=bridge.request(L"volume-get")==audio;result["volumeWriteAccepted"]=ok;result["volumeAndMutePreserved"]=equal;if(!ok||!equal)exitCode=1;}else result["audioAvailable"]=false;
    bridge.stop();std::cout<<result.dump()<<std::endl;CoUninitialize();return exitCode;
}
