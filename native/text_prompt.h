#pragma once
#include <commctrl.h>

struct TextPromptState { bool done=false,accepted=false; };
inline LRESULT CALLBACK textPromptProcedure(HWND h,UINT m,WPARAM w,LPARAM l,UINT_PTR id,DWORD_PTR data){
    auto&state=*reinterpret_cast<TextPromptState*>(data);
    if(m==WM_COMMAND&&HIWORD(w)==BN_CLICKED&&(LOWORD(w)==IDOK||LOWORD(w)==IDCANCEL)){
        state.accepted=LOWORD(w)==IDOK;state.done=true;PostMessageW(h,WM_NULL,0,0);return 0;
    }
    if(m==WM_CLOSE){state.done=true;PostMessageW(h,WM_NULL,0,0);return 0;}
    if(m==WM_NCDESTROY){state.done=true;RemoveWindowSubclass(h,textPromptProcedure,id);}
    return DefSubclassProc(h,m,w,l);
}
inline std::wstring textPrompt(const std::wstring&caption,const std::wstring&value,HWND owner,bool secret=false){
    float scale=GetDpiForWindow(owner)/96.f;if(scale<=0)scale=1;
    auto px=[scale](int v){return (int)std::lround(v*scale);};
    DWORD style=WS_POPUP|WS_CAPTION|WS_SYSMENU|WS_CLIPCHILDREN,ex=WS_EX_TOPMOST|WS_EX_DLGMODALFRAME|WS_EX_CONTROLPARENT;
    RECT size={0,0,px(470),px(123)};AdjustWindowRectExForDpi(&size,style,FALSE,ex,(UINT)(96*scale));
    int width=size.right-size.left,height=size.bottom-size.top;
    HWND h=CreateWindowExW(ex,L"STATIC",caption.c_str(),style,0,0,width,height,owner,nullptr,GetModuleHandleW(nullptr),nullptr);
    if(!h)throw std::runtime_error("无法打开输入窗口");
    TextPromptState state;
    if(!SetWindowSubclass(h,textPromptProcedure,1,reinterpret_cast<DWORD_PTR>(&state))){DestroyWindow(h);throw std::runtime_error("无法初始化输入窗口");}
    HWND edit=CreateWindowExW(WS_EX_CLIENTEDGE,L"EDIT",value.c_str(),WS_CHILD|WS_VISIBLE|WS_TABSTOP|ES_AUTOHSCROLL|(secret?ES_PASSWORD:0),px(20),px(20),px(430),px(30),h,(HMENU)10,nullptr,nullptr);
    HWND ok=CreateWindowExW(0,L"BUTTON",L"确定",WS_CHILD|WS_VISIBLE|WS_TABSTOP|BS_DEFPUSHBUTTON,px(274),px(73),px(80),px(30),h,(HMENU)IDOK,nullptr,nullptr);
    HWND cancel=CreateWindowExW(0,L"BUTTON",L"取消",WS_CHILD|WS_VISIBLE|WS_TABSTOP,px(370),px(73),px(80),px(30),h,(HMENU)IDCANCEL,nullptr,nullptr);
    HFONT font=CreateFontW(-px(15),0,0,0,FW_NORMAL,FALSE,FALSE,FALSE,DEFAULT_CHARSET,0,0,0,0,L"Microsoft YaHei UI");
    for(HWND child:{edit,ok,cancel})SendMessageW(child,WM_SETFONT,(WPARAM)font,TRUE);
    RECT p={};GetWindowRect(owner,&p);MONITORINFO monitor={sizeof(monitor)};GetMonitorInfoW(MonitorFromWindow(owner,MONITOR_DEFAULTTONEAREST),&monitor);
    int x=std::clamp((int)(p.left+(p.right-p.left-width)/2),(int)monitor.rcWork.left,std::max((int)monitor.rcWork.left,(int)monitor.rcWork.right-width));
    int y=std::clamp((int)(p.top+(p.bottom-p.top-height)/2),(int)monitor.rcWork.top,std::max((int)monitor.rcWork.top,(int)monitor.rcWork.bottom-height));
    bool enabled=IsWindowEnabled(owner)!=FALSE;if(enabled)EnableWindow(owner,FALSE);
    SetWindowPos(h,HWND_TOPMOST,x,y,width,height,SWP_SHOWWINDOW);SetForegroundWindow(h);SetFocus(edit);SendMessageW(edit,EM_SETSEL,0,-1);
    MSG msg={};
    while(!state.done&&IsWindow(h)){
        int received=GetMessageW(&msg,nullptr,0,0);if(received<=0){if(received==0)PostQuitMessage((int)msg.wParam);break;}
        bool own=msg.hwnd==h||IsChild(h,msg.hwnd);
        if(own&&msg.message==WM_KEYDOWN&&(msg.wParam==VK_RETURN||msg.wParam==VK_ESCAPE)){
            SendMessageW(h,WM_COMMAND,MAKEWPARAM(msg.wParam==VK_RETURN?IDOK:IDCANCEL,BN_CLICKED),0);continue;
        }
        if(!own||!IsDialogMessageW(h,&msg)){TranslateMessage(&msg);DispatchMessageW(&msg);}
    }
    wchar_t text[500]={};if(state.accepted&&IsWindow(edit))GetWindowTextW(edit,text,500);
    if(enabled&&IsWindow(owner))EnableWindow(owner,TRUE);
    if(IsWindow(h))DestroyWindow(h);if(font)DeleteObject(font);
    if(IsWindow(owner)&&IsWindowVisible(owner))SetForegroundWindow(owner);
    return text;
}
