#pragma once
#include <imm.h>

struct InputStatus {
    HWND owner=nullptr;
    HKL layout=nullptr;
    std::wstring label=L"…";
    bool modeKnown=false;
};

// Query the focused application's IME on the worker. A hung application must
// never delay the Dock's drawing or steal the user's keyboard focus.
inline InputStatus readInputStatus(HWND owner){
    constexpr WPARAM getOpenStatus=0x0005,getConversionMode=0x0001;
    InputStatus status;status.owner=owner;
    DWORD thread=GetWindowThreadProcessId(owner,nullptr);
    if(!thread)return status;
    status.layout=GetKeyboardLayout(thread);
    LANGID language=LOWORD((ULONG_PTR)status.layout);
    WORD primary=PRIMARYLANGID(language);
    if(primary==LANG_CHINESE||primary==LANG_JAPANESE||primary==LANG_KOREAN){
        status.label=primary==LANG_CHINESE?(SUBLANGID(language)==SUBLANG_CHINESE_SIMPLIFIED?L"简":L"繁"):primary==LANG_JAPANESE?L"日":L"韩";
        GUITHREADINFO gui={sizeof(gui)};
        HWND focus=GetGUIThreadInfo(thread,&gui)&&gui.hwndFocus?gui.hwndFocus:owner;
        HWND ime=ImmGetDefaultIMEWnd(focus);
        if(!ime&&focus!=owner)ime=ImmGetDefaultIMEWnd(owner);
        DWORD_PTR open=0,conversion=0;
        if(ime&&SendMessageTimeoutW(ime,WM_IME_CONTROL,getOpenStatus,0,SMTO_ABORTIFHUNG|SMTO_BLOCK,25,&open)){
            if(!open){status.label=L"英";status.modeKnown=true;}
            else if(SendMessageTimeoutW(ime,WM_IME_CONTROL,getConversionMode,0,SMTO_ABORTIFHUNG|SMTO_BLOCK,25,&conversion)){
                status.label=(conversion&IME_CMODE_NATIVE)?(primary==LANG_CHINESE?L"中":primary==LANG_JAPANESE?L"あ":L"한"):L"英";
                status.modeKnown=true;
            }
        }
    }else if(primary==LANG_ENGLISH){status.label=L"英";status.modeKnown=true;}
    else{
        wchar_t abbreviation[16]={};
        if(GetLocaleInfoW(MAKELCID(language,SORT_DEFAULT),LOCALE_SISO639LANGNAME,abbreviation,16)){
            status.label=abbreviation;for(auto&c:status.label)c=towupper(c);
        }else status.label=L"键";
    }
    return status;
}
