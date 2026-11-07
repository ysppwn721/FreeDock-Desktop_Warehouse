#include "../native/system_controls.h"
#include <iostream>

// Capability reads only: never switches radios, endpoints, tracks, or levels.
int wmain(int argc,wchar_t**argv){
    CoInitializeEx(nullptr,COINIT_MULTITHREADED);try{Json j=Json::Object{};auto at=now();j["audio"]=audioState();j["wifi"]=wifiState();j["brightness"]=brightnessState();j["bluetooth"]=bluetoothState(true);j["media"]=mediaState();j["power"]=powerState();j["elapsedMs"]=(long long)(now()-at);
        auto before=audioState();bool invalidRejected=!audioSelect(L"DesktopVault.Missing.Endpoint")&&!audioSetVolume(10,L"DesktopVault.Missing.Endpoint")&&!audioSetMute(true,L"DesktopVault.Missing.Endpoint");auto after=audioState();j["invalidEndpointRejected"]=invalidRejected;j["audioPreserved"]=before.dump()==after.dump();
        if(argc>1)atomicWrite(fs::path(argv[1]),j.dump()+"\n");std::cout<<j.dump()<<std::endl;CoUninitialize();return invalidRejected&&j["audioPreserved"].boolean()?0:1;
    }catch(const std::exception&e){std::cerr<<e.what()<<std::endl;CoUninitialize();return 1;}
}
