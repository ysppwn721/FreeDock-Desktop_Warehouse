#pragma once
#include "core.h"
#include <wlanapi.h>
#include <wbemidl.h>
#include <set>
#include "audio_controls.h"
#include "radio_media_controls.h"

// These calls run on the worker, never on the render thread.
struct WifiSession {
    HANDLE handle=nullptr;PWLAN_INTERFACE_INFO_LIST interfaces=nullptr;
    DWORD error=ERROR_SUCCESS;
    WifiSession(){DWORD version=0;error=WlanOpenHandle(2,nullptr,&version,&handle);if(!error)error=WlanEnumInterfaces(handle,nullptr,&interfaces);}
    ~WifiSession(){if(interfaces)WlanFreeMemory(interfaces);if(handle)WlanCloseHandle(handle,nullptr);}
};
inline std::string wifiError(DWORD code){return code==ERROR_ACCESS_DENIED?"Windows 限制了无线网络访问，可在系统网络设置中操作":code==ERROR_SERVICE_NOT_ACTIVE?"Windows WLAN 服务未运行":"无线操作失败（"+std::to_string(code)+"）";}
inline Json wifiState(bool scan=false){
    Json out=Json::Object{};out["available"]=false;out["on"]=false;out["networks"]=Json::Array{};
    WifiSession wlan;if(wlan.error){out["error"]=wifiError(wlan.error);return out;}
    std::map<std::string,size_t> seen;
    for(DWORD i=0;i<wlan.interfaces->dwNumberOfItems;++i){
        auto&id=wlan.interfaces->InterfaceInfo[i].InterfaceGuid;if(scan){DWORD e=WlanScan(wlan.handle,&id,nullptr,nullptr,nullptr);if(e)out["error"]=wifiError(e);}wchar_t guid[40];StringFromGUID2(id,guid,40);out["available"]=true;out["disconnected"][utf8(guid)]=wlan.interfaces->InterfaceInfo[i].isState==wlan_interface_state_disconnected;
        DWORD bytes=0;PWLAN_RADIO_STATE radio=nullptr;bool radioOn=false;DWORD err=WlanQueryInterface(wlan.handle,&id,wlan_intf_opcode_radio_state,nullptr,&bytes,(void**)&radio,nullptr);
        if(!err&&radio){out["controllable"]=true;for(DWORD j=0;j<radio->dwNumberOfPhys;++j)if(radio->PhyRadioState[j].dot11HardwareRadioState==dot11_radio_state_on&&radio->PhyRadioState[j].dot11SoftwareRadioState==dot11_radio_state_on){out["on"]=true;radioOn=true;}WlanFreeMemory(radio);}else out["error"]=wifiError(err);
        if(!radioOn&&!err)continue;PWLAN_AVAILABLE_NETWORK_LIST networks=nullptr;err=WlanGetAvailableNetworkList(wlan.handle,&id,0,nullptr,&networks);
        if(err){out["error"]=wifiError(err);continue;}
        for(DWORD j=0;j<networks->dwNumberOfItems;++j){auto&n=networks->Network[j];if(!n.dot11Ssid.uSSIDLength)continue;
            std::string ssid((char*)n.dot11Ssid.ucSSID,n.dot11Ssid.uSSIDLength);try{wide(ssid);}catch(...){ssid="Wi-Fi";}
            std::string identity=utf8(guid)+"|"+std::string((char*)n.dot11Ssid.ucSSID,n.dot11Ssid.uSSIDLength)+"|"+std::to_string(n.dot11DefaultAuthAlgorithm);Json row=Json::Object{};row["name"]=ssid;
            const char digits[]="0123456789ABCDEF";std::string hex;
            for(ULONG k=0;k<n.dot11Ssid.uSSIDLength;++k){auto byte=n.dot11Ssid.ucSSID[k];hex+=digits[byte>>4];hex+=digits[byte&15];}
            row["ssidHex"]=hex;
            if(n.dot11BssType==dot11_BSS_type_infrastructure&&n.dot11DefaultAuthAlgorithm==DOT11_AUTH_ALGO_RSNA_PSK&&n.dot11DefaultCipherAlgorithm==DOT11_CIPHER_ALGO_CCMP)row["setup"]="wpa2";
            if(n.dot11BssType==dot11_BSS_type_infrastructure&&!n.bSecurityEnabled&&n.dot11DefaultAuthAlgorithm==DOT11_AUTH_ALGO_80211_OPEN)row["setup"]="open";
            row["profile"]=utf8(n.strProfileName);row["interface"]=utf8(guid);row["signal"]=(int)n.wlanSignalQuality;row["connected"]=(n.dwFlags&WLAN_AVAILABLE_NETWORK_CONNECTED)!=0;row["secure"]=n.bSecurityEnabled!=FALSE;row["connectable"]=n.bNetworkConnectable!=FALSE;row["reasonCode"]=(long long)n.wlanNotConnectableReason;auto found=seen.find(identity);if(found==seen.end()){seen[identity]=out["networks"].items().size();out["networks"].items().push_back(row);}else{auto&prior=out["networks"].items()[found->second];if(row["connected"].boolean()||!prior["connected"].boolean()&&prior["profile"].str().empty())prior=row;}if(row["connected"].boolean())out["name"]=ssid;
        }WlanFreeMemory(networks);
    }
    std::stable_sort(out["networks"].items().begin(),out["networks"].items().end(),[](const Json&a,const Json&b){if(a["connected"].boolean()!=b["connected"].boolean())return a["connected"].boolean();return a["signal"].num()>b["signal"].num();});return out;
}
inline DWORD wifiSet(bool on){WifiSession w;if(w.error)return w.error;if(!w.interfaces->dwNumberOfItems)return ERROR_NOT_FOUND;DWORD result=ERROR_SUCCESS;for(DWORD i=0;i<w.interfaces->dwNumberOfItems;++i){auto&id=w.interfaces->InterfaceInfo[i].InterfaceGuid;DWORD bytes=0;PWLAN_RADIO_STATE current=nullptr;DWORD e=WlanQueryInterface(w.handle,&id,wlan_intf_opcode_radio_state,nullptr,&bytes,(void**)&current,nullptr);if(e){result=e;continue;}for(DWORD j=0;j<current->dwNumberOfPhys;++j){WLAN_PHY_RADIO_STATE state=current->PhyRadioState[j];state.dot11SoftwareRadioState=on?dot11_radio_state_on:dot11_radio_state_off;e=WlanSetInterface(w.handle,&id,wlan_intf_opcode_radio_state,sizeof(state),&state,nullptr);if(e)result=e;}WlanFreeMemory(current);}return result;}
inline DWORD wifiConnect(const Json&network){WifiSession w;if(w.error)return w.error;GUID id={};if(FAILED(CLSIDFromString(wide(network["interface"].str()).c_str(),&id)))return ERROR_INVALID_PARAMETER;auto profile=wide(network["profile"].str());if(profile.empty())return ERROR_NOT_FOUND;WLAN_CONNECTION_PARAMETERS p={};p.wlanConnectionMode=wlan_connection_mode_profile;p.strProfile=profile.c_str();p.dot11BssType=dot11_BSS_type_infrastructure;return WlanConnect(w.handle,&id,&p,nullptr);}
inline DWORD wifiJoin(const Json& row,const std::wstring& key){
    std::string hex=row["ssidHex"].str();bool psk=row["setup"].str()=="wpa2";
    if(hex.empty()||hex.size()>64||hex.size()%2||hex.find_first_not_of("0123456789ABCDEF")!=std::string::npos||
       (!psk&&row["setup"].str()!="open"))return ERROR_INVALID_DATA;
    bool rawKey=key.size()==64&&key.find_first_not_of(L"0123456789abcdefABCDEF")==std::wstring::npos;
    if(psk&&!rawKey&&(key.size()<8||key.size()>63))return ERROR_INVALID_PASSWORD;
    std::wstring escaped;
    for(auto c:key){if(c==L'&')escaped+=L"&amp;";else if(c==L'<')escaped+=L"&lt;";else if(c==L'>')escaped+=L"&gt;";else escaped+=c;}
    auto ssid=wide(hex),name=L"FreeDock-"+ssid;
    std::wstring xml=L"<WLANProfile xmlns=\"http://www.microsoft.com/networking/WLAN/profile/v1\"><name>"+name+
        L"</name><SSIDConfig><SSID><hex>"+ssid+L"</hex></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>manual</connectionMode><MSM><security><authEncryption>";
    xml+=psk?L"<authentication>WPA2PSK</authentication><encryption>AES</encryption>":L"<authentication>open</authentication><encryption>none</encryption>";
    xml+=L"<useOneX>false</useOneX></authEncryption>";
    if(psk)xml+=L"<sharedKey><keyType>"+std::wstring(rawKey?L"networkKey":L"passPhrase")+L"</keyType><protected>false</protected><keyMaterial>"+escaped+L"</keyMaterial></sharedKey>";
    xml+=L"</security></MSM></WLANProfile>";
    WifiSession wlan;GUID id={};DWORD reason=0;
    DWORD result=wlan.error?wlan.error:FAILED(CLSIDFromString(wide(row["interface"].str()).c_str(),&id))?ERROR_INVALID_PARAMETER:
        WlanSetProfile(wlan.handle,&id,WLAN_PROFILE_USER,xml.c_str(),nullptr,TRUE,nullptr,&reason);
    SecureZeroMemory(xml.data(),xml.size()*sizeof(wchar_t));SecureZeroMemory(escaped.data(),escaped.size()*sizeof(wchar_t));
    if(result)return result;Json network=row;network["profile"]=utf8(name);return wifiConnect(network);
}
inline DWORD wifiDisconnect(const Json&network){WifiSession w;if(w.error)return w.error;GUID id={};if(FAILED(CLSIDFromString(wide(network["interface"].str()).c_str(),&id)))return ERROR_INVALID_PARAMETER;return WlanDisconnect(w.handle,&id,nullptr);}

struct BrightnessSession {
    ComPtr<IWbemServices> service;
    BrightnessSession(){ComPtr<IWbemLocator> locator;if(FAILED(CoCreateInstance(CLSID_WbemLocator,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&locator))))return;BSTR ns=SysAllocString(L"ROOT\\WMI");HRESULT hr=locator->ConnectServer(ns,nullptr,nullptr,nullptr,0,nullptr,nullptr,&service);SysFreeString(ns);if(SUCCEEDED(hr))CoSetProxyBlanket(service.Get(),RPC_C_AUTHN_WINNT,RPC_C_AUTHZ_NONE,nullptr,RPC_C_AUTHN_LEVEL_CALL,RPC_C_IMP_LEVEL_IMPERSONATE,nullptr,EOAC_NONE);}
    ComPtr<IWbemClassObject> first(const wchar_t*query){ComPtr<IEnumWbemClassObject> list;if(!service)return {};BSTR lang=SysAllocString(L"WQL"),q=SysAllocString(query);HRESULT hr=service->ExecQuery(lang,q,WBEM_FLAG_FORWARD_ONLY|WBEM_FLAG_RETURN_IMMEDIATELY,nullptr,&list);SysFreeString(lang);SysFreeString(q);if(FAILED(hr))return {};ComPtr<IWbemClassObject> obj;ULONG count=0;list->Next(1200,1,&obj,&count);return count?obj:ComPtr<IWbemClassObject>{};}
};
inline Json brightnessState(){Json j=Json::Object{};j["available"]=false;BrightnessSession w;auto obj=w.first(L"SELECT CurrentBrightness FROM WmiMonitorBrightness WHERE Active=TRUE");if(!obj)return j;VARIANT v;VariantInit(&v);if(SUCCEEDED(obj->Get(L"CurrentBrightness",0,&v,nullptr,nullptr))){if(v.vt==VT_UI1||v.vt==VT_I4||v.vt==VT_UI4){j["available"]=true;j["level"]=v.vt==VT_UI1?(int)v.bVal:(int)v.lVal;}}VariantClear(&v);return j;}
inline bool brightnessSet(int value){
    BrightnessSession w;auto monitor=w.first(L"SELECT __PATH FROM WmiMonitorBrightnessMethods WHERE Active=TRUE");if(!monitor)return false;
    VARIANT path;VariantInit(&path);monitor->Get(L"__PATH",0,&path,nullptr,nullptr);ComPtr<IWbemClassObject> cls,definition,input,result;BSTR name=SysAllocString(L"WmiMonitorBrightnessMethods");HRESULT hr=w.service->GetObject(name,0,nullptr,&cls,nullptr);SysFreeString(name);
    if(SUCCEEDED(hr))hr=cls->GetMethod(L"WmiSetBrightness",0,&definition,nullptr);if(SUCCEEDED(hr))hr=definition->SpawnInstance(0,&input);
    if(SUCCEEDED(hr)&&path.vt==VT_BSTR){
        VARIANT level,timeout;VariantInit(&level);VariantInit(&timeout);
        level.vt=VT_UI1;level.bVal=(BYTE)std::clamp(value,0,100);
        timeout.vt=VT_I4;timeout.lVal=0; // CIM_UINT32 uses VT_I4 in IWbemClassObject.
        hr=input->Put(L"Brightness",0,&level,0);
        if(SUCCEEDED(hr))hr=input->Put(L"Timeout",0,&timeout,0);
        if(SUCCEEDED(hr)){
            BSTR method=SysAllocString(L"WmiSetBrightness");
            hr=w.service->ExecMethod(path.bstrVal,method,0,nullptr,input.Get(),&result,nullptr);
            SysFreeString(method);
        }
        if(SUCCEEDED(hr)&&result){
            VARIANT code;VariantInit(&code);
            HRESULT read=result->Get(L"ReturnValue",0,&code,nullptr,nullptr);
            // Some monitor drivers expose a void method with no ReturnValue.
            if(read!=WBEM_E_NOT_FOUND){
                if(FAILED(read))hr=read;
                else if(code.vt==VT_BOOL){if(code.boolVal==VARIANT_FALSE)hr=E_FAIL;}
                else if(FAILED(VariantChangeType(&code,&code,0,VT_UI4))||code.ulVal!=0)hr=E_FAIL;
            }
            VariantClear(&code);
        }
    }
    else hr=E_FAIL;VariantClear(&path);return SUCCEEDED(hr);
}
