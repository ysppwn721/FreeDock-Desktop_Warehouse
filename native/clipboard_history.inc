// Clipboard history: listener, bounded persistence, thumbnails, searchable
// popover and write-back. Stored under data/clipboard/ (history.json plus one
// BMP per image entry). No permanent image/bitmap cache is kept while closed.

static std::wstring clipboardFormatTime(uint64_t unixMs){
    if(!unixMs)return L"";
    time_t sec=(time_t)(unixMs/1000);tm lt={};localtime_s(&lt,&sec);
    time_t nowSec=time(nullptr);tm nt={};localtime_s(&nt,&nowSec);
    wchar_t b[48];
    if(lt.tm_year==nt.tm_year&&lt.tm_yday==nt.tm_yday)swprintf_s(b,48,L"%02d:%02d",lt.tm_hour,lt.tm_min);
    else if(lt.tm_year==nt.tm_year)swprintf_s(b,48,L"%02d-%02d %02d:%02d",lt.tm_mon+1,lt.tm_mday,lt.tm_hour,lt.tm_min);
    else swprintf_s(b,48,L"%04d-%02d-%02d",lt.tm_year+1900,lt.tm_mon+1,lt.tm_mday);
    return b;
}

static std::string clipHex64(uint64_t v){char b[24];sprintf_s(b,"%016llx",(unsigned long long)v);return std::string(b);}

fs::path clipboardDataFile(const cliphist::Entry&e){return fs::path(data/fs::path(e.file));}

void loadClipboardHistory(){
    clipItems.clear();clipNextId=1;clipThumbs.clear();
    fs::path file=safe?data/L"tmp"/L"clipboard-fixture.json":data/L"clipboard"/L"history.json";
    try{
        auto j=Json::parse(readFile(file));
        clipNextId=std::max(1,(int)j["nextId"].num(1));
        for(auto&raw:j["items"].items()){
            cliphist::Entry e;
            e.id=(int)raw["id"].num();e.kind=(int)raw["kind"].num();
            e.text=wide(raw["text"].str());e.file=wide(raw["file"].str());
            e.width=(int)raw["w"].num();e.height=(int)raw["h"].num();e.bits=(int)raw["bits"].num();
            e.at=(uint64_t)raw["at"].num();e.pinned=raw["pinned"].boolean();
            e.dibBytes=(uint64_t)raw["dibBytes"].num();e.hash=std::strtoull(raw["hash"].str().c_str(),nullptr,16);
            if(e.id<=0)continue;if(e.id>=clipNextId)clipNextId=e.id+1;
            if(e.kind!=cliphist::Text&&e.kind!=cliphist::Image&&e.kind!=cliphist::Files)continue;
            if(e.kind==cliphist::Image&&(e.file.empty()||!fs::exists(fs::path(data/fs::path(e.file)))))continue;
            if(e.kind==cliphist::Text&&e.text.empty())continue;
            if(e.at==0)e.at=(uint64_t)timestamp();
            clipItems.push_back(std::move(e));
        }
        // Deduplicate existing entries (e.g. imported fixture).
        std::set<std::pair<int,std::wstring>> seenText;
        for(auto it=clipItems.begin();it!=clipItems.end();){
            bool dup=false;
            if(it->kind==cliphist::Image){for(auto prev=clipItems.begin();prev!=it;++prev)if(prev->kind==cliphist::Image&&prev->hash==it->hash&&prev->dibBytes==it->dibBytes){dup=true;break;}}
            else{auto key=std::make_pair(it->kind,it->text);if(!seenText.insert(key).second)dup=true;}
            if(dup)it=clipItems.erase(it);else ++it;
        }
    }catch(...){}
    size_t removed=cliphist::evictOverflow(clipItems);
    if(removed&&!safe)saveClipboardHistory();
    clipVisible=cliphist::buildVisible(clipItems,clipQuery);clipPage=cliphist::clampPage(clipPage,clipVisible.size());
}

void saveClipboardHistory(){
    if(safe)return;
    try{
        Json root=Json::Object{};root["nextId"]=clipNextId;Json items=Json::Array{};
        for(auto&e:clipItems){
            Json x=Json::Object{};x["id"]=e.id;x["kind"]=e.kind;x["text"]=utf8(e.text);x["file"]=utf8(e.file);
            x["w"]=e.width;x["h"]=e.height;x["bits"]=e.bits;x["at"]=(long long)e.at;x["pinned"]=e.pinned;
            x["dibBytes"]=(long long)e.dibBytes;x["hash"]=clipHex64(e.hash);items.items().push_back(std::move(x));
        }
        root["items"]=std::move(items);
        fs::create_directories(data/L"clipboard");atomicWrite(data/L"clipboard"/L"history.json",root.dump()+"\n");
    }catch(const std::exception&e){log(std::string("clipboard save: ")+e.what());}
}

void removeClipboardImageFile(const cliphist::Entry&e){
    if(safe||e.kind!=cliphist::Image||e.file.empty())return;
    std::error_code ec;fs::remove(fs::path(data/fs::path(e.file)),ec);
}

void syncClipboardListener(){
    if(safe)return;
    if(flag("clipboardHistoryEnabled")){
        if(!clipboardListener)clipboardListener=AddClipboardFormatListener(primary.dock.h)!=FALSE;
        if(!clipboardListener)log("clipboard listener unavailable");
    }else if(clipboardListener){
        RemoveClipboardFormatListener(primary.dock.h);clipboardListener=false;
    }
    registerHotkey();
}

bool clipboardSourceIgnored(){
    HWND fg=GetForegroundWindow();if(!fg)return false;DWORD pid=0;GetWindowThreadProcessId(fg,&pid);if(!pid)return false;
    HANDLE proc=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);if(!proc)return false;
    wchar_t image[32768]={};DWORD len=32768;bool ok=QueryFullProcessImageNameW(proc,0,image,&len)!=FALSE;CloseHandle(proc);if(!ok)return false;
    std::wstring name=lower(fs::path(image).filename().wstring());
    if(settings["clipboardSkipPasswordManagers"].boolean(true)){
        static const wchar_t* sensitive[]={L"keepass.exe",L"keepassxc.exe",L"1password.exe",L"bitwarden.exe",L"lastpass.exe",L"dashlane.exe",L"enpass.exe",L"protonpass.exe",L"roboform.exe",L"keeper.exe",L"keepassxc-proxy.exe"};
        for(auto s:sensitive)if(name==s)return true;
    }
    for(auto&item:settings["clipboardExcludedApps"].items())if(name==lower(wide(item.str())))return true;
    return false;
}
void onClipboardUpdate(){
    if(safe||quitting)return;
    if(!flag("clipboardHistoryEnabled"))return;
    if(clipboardSourceIgnored())return; // sensitive password manager or user-excluded source app
    if(!OpenClipboard(primary.dock.h))return;
    UINT seq=GetClipboardSequenceNumber();
    if(seq==0||seq==clipSuppressSeq||seq==clipLastSeq||clipboardBusy){CloseClipboard();return;}
    clipLastSeq=seq;
    clipboardBusy=true;
    clipError.clear();
    cliphist::Entry candidate;candidate.at=(uint64_t)timestamp();
    try{
        if(HANDLE h=GetClipboardData(CF_UNICODETEXT)){
            size_t chars=GlobalSize(h)/sizeof(wchar_t);const wchar_t*p=(const wchar_t*)GlobalLock(h);
            if(p&&chars>0){
                std::wstring text(p,chars);while(!text.empty()&&text.back()==L'\0')text.pop_back();
                if(!text.empty()){
                    if(text.size()>cliphist::MaxTextChars){text.resize(cliphist::MaxTextChars);clipError=L"文本过长，仅保留前 60000 字";}
                    bool blank=std::all_of(text.begin(),text.end(),[](wchar_t c){return c==L' '||c==L'\t'||c==L'\r'||c==L'\n';});
                    if(!blank){candidate.kind=cliphist::Text;candidate.text=std::move(text);}
                }
            }
            GlobalUnlock(h);
        }else if(HANDLE h=GetClipboardData(CF_DIB)){
            SIZE_T size=GlobalSize(h);const void*p=GlobalLock(h);
            if(p&&size>40&&size<=cliphist::MaxImageBytes){
                auto info=cliphist::parseDib(p,size);
                if(info.ok){
                    candidate.kind=cliphist::Image;candidate.width=info.width;candidate.height=info.height;candidate.bits=info.bits;
                    candidate.dibBytes=size;candidate.hash=cliphist::fnv1a64(p,size);
                    candidate.text.clear();
                    // Keep raw payload temporarily in this local buffer.
                    clipCaptureRaw.assign((const char*)p,size);
                }
            }
            if(p)GlobalUnlock(h);
        }else if(HANDLE h=GetClipboardData(CF_HDROP)){
            HDROP drop=(HDROP)h;UINT count=DragQueryFileW(drop,0xFFFFFFFF,nullptr,0);std::wstring paths;
            for(UINT i=0;i<count&&i<cliphist::MaxFileItems;++i){
                UINT len=DragQueryFileW(drop,i,nullptr,0);if(!len)continue;
                std::wstring path(len,L'\0');DragQueryFileW(drop,i,&path[0],len+1);path.resize(len);
                if(!paths.empty())paths+=L"\n";paths+=path;
            }
            if(!paths.empty()){candidate.kind=cliphist::Files;candidate.text=std::move(paths);}
        }
        CloseClipboard();
    }catch(...){CloseClipboard();clipboardBusy=false;return;}
    clipboardBusy=false;
    if(candidate.kind==cliphist::Text&&candidate.text.empty()&&candidate.width==0&&candidate.dibBytes==0){clipCaptureRaw.clear();return;}
    if(candidate.kind==cliphist::Image&&clipCaptureRaw.empty())return;
    if(candidate.kind!=cliphist::Image&&candidate.text.empty())return;
    // Deduplicate against existing history; identical entries move to front.
    int dup=cliphist::findDuplicate(clipItems,candidate);
    if(dup>=0){
        auto existing=std::move(clipItems[dup]);clipItems.erase(clipItems.begin()+dup);
        existing.at=candidate.at;clipItems.insert(clipItems.begin(),std::move(existing));
        ++clipboardReceived;saveClipboardHistory();clipVisible=cliphist::buildVisible(clipItems,clipQuery);clipPage=cliphist::clampPage(clipPage,clipVisible.size());
        if(clipboardWindow.h&&IsWindowVisible(clipboardWindow.h))paint(clipboardWindow);
        clipCaptureRaw.clear();return;
    }
    candidate.id=clipNextId++;
    if(candidate.kind==cliphist::Image){
        std::wstring rel=L"clipboard/"+std::to_wstring(candidate.id)+L".bmp";
        fs::path full=data/fs::path(rel);
        try{
            fs::create_directories(full.parent_path());
            std::vector<char> bmp(14+candidate.dibBytes);bmp[0]='B';bmp[1]='M';
            uint32_t total=(uint32_t)bmp.size(),off=cliphist::bmpPixelOffset(clipCaptureRaw.data(),clipCaptureRaw.size());
            std::memcpy(bmp.data()+2,&total,4);uint32_t reserved=0;std::memcpy(bmp.data()+6,&reserved,4);
            std::memcpy(bmp.data()+10,&off,4);std::memcpy(bmp.data()+14,clipCaptureRaw.data(),candidate.dibBytes);
            fs::path tmp=full;tmp+=L".tmp";atomicWrite(tmp,std::string(bmp.data(),bmp.size()));fs::rename(tmp,full);
            candidate.file=rel;
        }catch(const std::exception&e){
            clipError=L"保存图片失败";log(std::string("clipboard image save: ")+e.what());clipCaptureRaw.clear();return;
        }
    }
    clipCaptureRaw.clear();
    clipItems.insert(clipItems.begin(),std::move(candidate));
    size_t removed=cliphist::evictOverflow(clipItems);
    if(removed){
        // Evicted entries are no longer in clipItems; remove orphaned images by scanning the directory.
        clipboardEvicted+=removed;
        if(!safe){
            std::set<std::wstring> referenced;for(auto&e:clipItems)if(!e.file.empty())referenced.insert(e.file);
            std::error_code ec;fs::path dir=data/L"clipboard";
            for(auto&it:fs::directory_iterator(dir,ec)){
                std::error_code de;auto name=it.path().filename().wstring();
                if(name.size()<5||name.substr(name.size()-4)!=L".bmp")continue;
                std::wstring rel=L"clipboard/"+name;if(!referenced.count(rel))fs::remove(it.path(),de);
            }
        }
    }
    ++clipboardReceived;saveClipboardHistory();
    clipVisible=cliphist::buildVisible(clipItems,clipQuery);clipPage=cliphist::clampPage(clipPage,clipVisible.size());
    if(clipboardWindow.h&&IsWindowVisible(clipboardWindow.h))paint(clipboardWindow);
}

// Convert a stored BMP into a PNG data URI (max 200x104) for the popover rows.
std::string clipboardThumbUri(const cliphist::Entry&e){
    if(e.kind!=cliphist::Image)return {};
    auto cached=clipThumbs.find(e.id);if(cached!=clipThumbs.end())return cached->second;
    std::string uri;
    try{
        ComPtr<IWICImagingFactory> factory;check(CoCreateInstance(CLSID_WICImagingFactory,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&factory)));
        ComPtr<IWICBitmapDecoder> decoder;check(factory->CreateDecoderFromFilename((data/fs::path(e.file)).c_str(),nullptr,GENERIC_READ,WICDecodeMetadataCacheOnDemand,&decoder));
        ComPtr<IWICBitmapFrameDecode> frame;check(decoder->GetFrame(0,&frame));
        UINT w=0,h=0;check(frame->GetSize(&w,&h));if(!w||!h)return {};
        double ratio=std::min(200.0/w,104.0/h);if(ratio>1.0)ratio=1.0;
        UINT tw=std::max(1u,(UINT)std::lround(w*ratio)),th=std::max(1u,(UINT)std::lround(h*ratio));
        ComPtr<IWICBitmapScaler> scaler;check(factory->CreateBitmapScaler(&scaler));check(scaler->Initialize(frame.Get(),tw,th,WICBitmapInterpolationModeFant));
        ComPtr<IWICFormatConverter> converter;check(factory->CreateFormatConverter(&converter));
        check(converter->Initialize(scaler.Get(),GUID_WICPixelFormat32bppBGRA,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom));
        std::vector<BYTE> pixels((size_t)tw*th*4);check(converter->CopyPixels(nullptr,tw*4,(UINT)pixels.size(),pixels.data()));
        ComPtr<IWICBitmap> bitmap;check(factory->CreateBitmapFromMemory(tw,th,GUID_WICPixelFormat32bppBGRA,tw*4,(UINT)pixels.size(),pixels.data(),&bitmap));
        ComPtr<IStream> stream;check(CreateStreamOnHGlobal(nullptr,TRUE,&stream));
        ComPtr<IWICBitmapEncoder> encoder;check(factory->CreateEncoder(GUID_ContainerFormatPng,nullptr,&encoder));
        check(encoder->Initialize(stream.Get(),WICBitmapEncoderNoCache));
        ComPtr<IWICBitmapFrameEncode> outFrame;check(encoder->CreateNewFrame(&outFrame,nullptr));check(outFrame->Initialize(nullptr));
        check(outFrame->SetSize(tw,th));WICPixelFormatGUID fmt=GUID_WICPixelFormat32bppBGRA;check(outFrame->SetPixelFormat(&fmt));
        check(outFrame->WriteSource(bitmap.Get(),nullptr));check(outFrame->Commit());check(encoder->Commit());
        STATSTG stat={};check(stream->Stat(&stat,STATFLAG_NONAME));size_t size=(size_t)stat.cbSize.QuadPart;
        if(size<32||size>180000)return {};
        HGLOBAL mem=nullptr;if(FAILED(GetHGlobalFromStream(stream.Get(),&mem))||!mem)return {};
        void*raw=GlobalLock(mem);if(!raw)return {};
        DWORD chars=0;
        if(CryptBinaryToStringA((const BYTE*)raw,(DWORD)size,CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF,nullptr,&chars)&&chars>0){
            std::string b64(chars,'\0');DWORD used=0;
            if(CryptBinaryToStringA((const BYTE*)raw,(DWORD)size,CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF,&b64[0],&chars)){
                used=(DWORD)strlen(b64.c_str());b64.resize(used);
                uri="data:image/png;base64,"+b64;
            }
        }
        GlobalUnlock(mem);
    }catch(...){uri.clear();}
    if(!uri.empty()){
        if(clipThumbs.size()>=32)clipThumbs.clear();
        clipThumbs[e.id]=uri;
    }
    return uri;
}

// Write one stored entry back to the system clipboard. The caller suppresses
// the resulting WM_CLIPBOARDUPDATE via clipSuppressSeq.
bool clipboardWriteEntry(const cliphist::Entry&e){
    if(!OpenClipboard(primary.dock.h))return false;
    bool ok=false;
    if(EmptyClipboard()){
        if(e.kind==cliphist::Text){
            SIZE_T bytes=(e.text.size()+1)*sizeof(wchar_t);
            HGLOBAL g=GlobalAlloc(GMEM_MOVEABLE,bytes);
            if(g){void*p=GlobalLock(g);if(p){std::memcpy(p,e.text.c_str(),bytes);GlobalUnlock(g);ok=SetClipboardData(CF_UNICODETEXT,g)!=nullptr;}if(!ok)GlobalFree(g);}
        }else if(e.kind==cliphist::Image){
            try{
                auto bytes=readFile(clipboardDataFile(e));
                if(bytes.size()>40&&bytes[0]=='B'&&bytes[1]=='M'){
                    SIZE_T payload=bytes.size()-14;HGLOBAL g=GlobalAlloc(GMEM_MOVEABLE,payload);
                    if(g){void*p=GlobalLock(g);if(p){std::memcpy(p,bytes.data()+14,payload);GlobalUnlock(g);ok=SetClipboardData(CF_DIB,g)!=nullptr;}if(!ok)GlobalFree(g);}
                }
            }catch(...){}
        }else if(e.kind==cliphist::Files){
            std::vector<std::wstring> paths;std::wstring cur;
            for(wchar_t c:e.text){if(c==L'\n'){if(!cur.empty())paths.push_back(cur);cur.clear();}else cur+=c;}
            if(!cur.empty())paths.push_back(cur);
            if(!paths.empty()){
                SIZE_T chars=0;for(auto&p:paths)chars+=p.size()+1;++chars;
                SIZE_T bytes=sizeof(DROPFILES)+chars*sizeof(wchar_t);
                HGLOBAL g=GlobalAlloc(GMEM_MOVEABLE|GMEM_ZEROINIT,bytes);
                if(g){DROPFILES*df=(DROPFILES*)GlobalLock(g);if(df){df->pFiles=sizeof(DROPFILES);df->fWide=TRUE;wchar_t*dst=(wchar_t*)((BYTE*)df+sizeof(DROPFILES));
                        for(auto&p:paths){std::memcpy(dst,p.c_str(),(p.size()+1)*sizeof(wchar_t));dst+=p.size()+1;}
                        *dst=L'\0';GlobalUnlock(g);ok=SetClipboardData(CF_HDROP,g)!=nullptr;}
                    if(!ok)GlobalFree(g);}
            }
        }
    }
    CloseClipboard();
    clipSuppressSeq=GetClipboardSequenceNumber();
    return ok;
}

void hideClipboardPanel(){
    if(clipboardWindow.h)ShowWindow(clipboardWindow.h,SW_HIDE);
    clipThumbs.clear();
}

void clipboardCopyEntry(int id,bool paste){
    auto it=std::find_if(clipItems.begin(),clipItems.end(),[id](const cliphist::Entry&e){return e.id==id;});
    if(it==clipItems.end()){paint(clipboardWindow);return;}
    bool ok=clipboardWriteEntry(*it);
    if(!ok){clipError=L"写入剪贴板失败（可能被其它程序占用）";paint(clipboardWindow);return;}
    HWND target=clipPrevForeground;
    hideClipboardPanel();
    if(paste&&target&&IsWindow(target)&&!appWindow(target)){
        if(SetForegroundWindow(target)){Sleep(45);chord('V',true);}
    }
    clipPrevForeground=nullptr;
}

void clipboardTogglePin(int id){
    for(auto&e:clipItems)if(e.id==id){e.pinned=!e.pinned;break;}
    saveClipboardHistory();clipVisible=cliphist::buildVisible(clipItems,clipQuery);clipPage=cliphist::clampPage(clipPage,clipVisible.size());paint(clipboardWindow);
}

void clipboardDelete(int id){
    for(auto it=clipItems.begin();it!=clipItems.end();++it)if(it->id==id){removeClipboardImageFile(*it);clipItems.erase(it);break;}
    saveClipboardHistory();clipVisible=cliphist::buildVisible(clipItems,clipQuery);clipPage=cliphist::clampPage(clipPage,clipVisible.size());paint(clipboardWindow);
}

void clipboardClearUnpinned(){
    for(auto it=clipItems.begin();it!=clipItems.end();){if(it->pinned){++it;continue;}removeClipboardImageFile(*it);it=clipItems.erase(it);}
    saveClipboardHistory();clipVisible=cliphist::buildVisible(clipItems,clipQuery);clipPage=0;paint(clipboardWindow);
}

void toggleClipboardPanel(bool fromDock=false){
    bool recreating=clipboardWindow.h&&(clipboardWindow.glassBackend!=0);
    if(clipboardWindow.h&&IsWindowVisible(clipboardWindow.h)&&displayForHwnd(clipboardWindow.h)==&screen()){hideClipboardPanel();return;}
    closePopovers();
    if(recreating&&!clipboardWindow.glassBackend){recreating=false;}
    if(recreating){
        // A DWM glass backdrop adds an opaque system composition behind a
        // DComp swapchain window: child EDIT controls are then covered by that
        // backdrop (the popover looks "transparent" and typed characters are
        // invisible). Rebuild the window without any glass backend.
        if(clipEdit){DestroyWindow(clipEdit);clipEdit=nullptr;}
        clipboardWindow.surface.reset();DestroyWindow(clipboardWindow.h);clipboardWindow.h=nullptr;
    }
    if(!clipboardWindow.h){
        create(clipboardWindow,ClipboardPanelWidth,(int)ClipboardPanelHeight,WS_EX_TOOLWINDOW|WS_EX_TOPMOST);
        // The search field is drawn by the DirectComposition surface itself
        // (see drawClipboardPanel): no native EDIT child exists, so neither DWM
        // acrylic nor remote-session redirection can hide what is typed.
        clipEdit=nullptr;
    }
    clipQuery.clear();
    clipPage=0;clipVisible=cliphist::buildVisible(clipItems,clipQuery);clipError.clear();clipThumbs.clear();
    HWND fg=GetForegroundWindow();clipPrevForeground=(fg&&!appWindow(fg))?fg:nullptr;
    MONITORINFO mi={sizeof(mi)};if(!screen().fixture)GetMonitorInfoW(screen().handle,&mi);
    float scale=screen().top.scale;
    int pw=(int)(ClipboardPanelWidth*scale),ph=(int)(ClipboardPanelHeight*scale);
    int x=mi.rcMonitor.right-pw-(int)(12*scale),y=mi.rcMonitor.top+(int)(34*scale);
    x=std::clamp(x,(int)mi.rcMonitor.left+8,std::max((int)mi.rcMonitor.left+8,(int)mi.rcMonitor.right-pw-8));
    y=std::clamp(y,(int)mi.rcMonitor.top+8,std::max((int)mi.rcMonitor.top+8,(int)mi.rcMonitor.bottom-ph-8));
    SetWindowPos(clipboardWindow.h,HWND_TOPMOST,x,y,pw,ph,SWP_SHOWWINDOW);
    clipboardWindow.scale=GetDpiForWindow(clipboardWindow.h)/96.f;clipboardWindow.surface->scale=clipboardWindow.scale;clipboardWindow.surface->pw=clipboardWindow.surface->ph=0;
    paint(clipboardWindow);
    if(!safe){
        // Some hosts (remote sessions, no-activate top bar clicks) do not
        // grant foreground on the first call; retry once via AttachThreadInput.
        SetForegroundWindow(clipboardWindow.h);
        if(GetForegroundWindow()!=clipboardWindow.h){
            DWORD fgTid=GetWindowThreadProcessId(GetForegroundWindow(),nullptr),mine=GetCurrentThreadId();
            AttachThreadInput(mine,fgTid,TRUE);SetForegroundWindow(clipboardWindow.h);AttachThreadInput(mine,fgTid,FALSE);
        }
        SetFocus(clipboardWindow.h);
    }
}

void drawClipboardButton(Surface&s,D2D1_RECT_F area){
    if(!flag("clipboardHistoryEnabled")||area.right-area.left<20)return;
    bool open=clipboardWindow.h&&IsWindowVisible(clipboardWindow.h);
    auto r=D2D1::RectF(area.left+1,2,area.right-1,28);
    if(open){s.fill(r,accent(.22f),7);s.stroke(r,accent(.65f),7);}
    else{s.fill(r,color(1,1,1,.26f),7);s.stroke(r,color(1,1,1,.48f),7);}
    s.text(area.right-area.left<52?L"剪":L"剪贴板",r,10,open?accent():color(.17f,.31f,.44f),open,DWRITE_TEXT_ALIGNMENT_CENTER);
}

void drawClipboardPanel(Surface&s){
    float w=s.width(),h=s.height();
    panelHits[13].clear();
    s.glass(box(1,1,w-2,h-2),20,.93f);
    s.text(L"剪贴板历史",box(22,12,w-160,30),19,color(.14f,.28f,.41f),true);
    wchar_t summary[80];swprintf_s(summary,80,L"%d 条 · %llu KB",(int)clipItems.size(),(unsigned long long)((cliphist::totalBytes(clipItems)+1023)/1024));
    s.text(summary,box(w-176,16,120,24),10,color(.35f,.50f,.62f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
    auto close=box(w-44,13,28,28);s.text(L"×",close,19,color(.30f,.45f,.58f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    panelHits[13].emplace_back(close,[this]{hideClipboardPanel();});
    // Self-drawn search field on the DComp surface (no native child window):
    // solid light backing, typed text with a blinking caret, placeholder when
    // empty. This renders identically locally and in remote sessions.
    {
        auto field=box(20,45,w-40,35);
        auto focused=GetForegroundWindow()==clipboardWindow.h;
        s.fill(field,color(.985f,.995f,1,.985f),8);
        s.stroke(field,focused?accent(.85f):color(.58f,.74f,.88f,.75f),8,focused?1.8f:1.2f);
        auto textArea=box(field.left+11,field.top,field.right-field.left-22,field.bottom-field.top);
        if(clipQuery.empty()){
            s.text(L"搜索剪贴板历史…",textArea,13,color(.42f,.55f,.66f,.95f),false,DWRITE_TEXT_ALIGNMENT_LEADING);
        }else{
            // Keep the caret in view for long queries: show the tail.
            float fullW=s.measureText(clipQuery,13,false);
            float avail=textArea.right-textArea.left;
            std::wstring shown=clipQuery;float prefixOffset=0.f;
            if(fullW>avail-4){
                size_t cut=0;
                while(cut+1<shown.size()&&s.measureText(shown.substr(cut),13,false)>avail-4)++cut;
                prefixOffset=s.measureText(shown.substr(0,cut),13,false);
                shown=shown.substr(cut);
            }
            auto clipRect=box(textArea.left,field.top+4,avail-2,field.bottom-field.top-8);
            // Draw text through a clipped layout rectangle.
            s.text(shown,clipRect,13,color(.13f,.27f,.39f),false,DWRITE_TEXT_ALIGNMENT_LEADING);
            float tailW=s.measureText(shown,13,false);
            float caretX=textArea.left+std::max(0.f,std::min(avail-3,tailW));
            s.fill(box(caretX,field.top+7,2,field.bottom-field.top-14),color(.13f,.30f,.45f,.95f));
        }
    }

    auto&list=clipVisible;
    int pages=(int)cliphist::pageCount(list.size());
    clipPage=std::clamp(clipPage,0,pages-1);
    int first=clipPage*cliphist::PageSize;
    float rowH=68,rowGap=6,listTop=90;
    int selectedRowHeight=(int)cliphist::PageSize;
    for(int i=0;i<(int)cliphist::PageSize&&first+i<(int)list.size();++i){
        const auto&e=clipItems[list[first+i]];
        float y=listTop+i*(rowH+rowGap);
        auto row=box(14,y,w-28,rowH);
        s.fill(row,color(1,1,1,.44f),11);s.stroke(row,color(1,1,1,.55f),11);
        if(e.pinned){s.fill(box(row.left,row.top+12,3,rowH-24),accent(.9f),1.5f);}
        std::wstring timeText=clipboardFormatTime(e.at);
        bool hasThumb=false;D2D1_RECT_F thumb={};
        if(e.kind==cliphist::Image){
            auto uri=clipboardThumbUri(e);
            if(!uri.empty()){
                auto bmp=clipboardWindow.surface->dataImage(uri);
                if(bmp){
                    float bw=(float)bmp->GetPixelSize().width,bh=(float)bmp->GetPixelSize().height;
                    float maxW=104,maxH=54,scale=std::min({maxW/bw,maxH/bh,1.0f});
                    float tw=bw*scale,th=bh*scale;
                    thumb=D2D1::RectF(row.left+10+(maxW-tw)/2,row.top+7+(maxH-th)/2,row.left+10+(maxW-tw)/2+tw,row.top+7+(maxH-th)/2+th);
                    s.imageHighQuality(bmp.Get(),thumb);hasThumb=true;
                }
            }
            float tx=hasThumb?row.left+122:row.left+16;
            s.text(L"图片",box(tx,row.top+8,row.right-tx-70,24),12,color(.16f,.31f,.45f),true);
            s.text(std::to_wstring(e.width)+L" × "+std::to_wstring(e.height)+L" · "+std::to_wstring(e.bits)+L" 位",box(tx,row.top+31,row.right-tx-70,20),10,color(.40f,.55f,.67f));
            s.text(timeText,box(row.right-84,row.top+42,44,18),9,color(.45f,.59f,.70f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
            if(!hasThumb)s.text(L"缩略图不可用",box(row.left+12,row.top+30,100,20),9,color(.5f,.6f,.7f));
        }else if(e.kind==cliphist::Files){
            int count=1;for(wchar_t c:e.text)if(c==L'\n')++count;
            s.text(L"文件 · "+std::to_wstring(count)+L" 项",box(row.left+14,row.top+7,row.right-row.left-86,22),12,color(.16f,.31f,.45f),true);
            std::wstring preview;std::wstring firstLine=e.text;
            auto nl=firstLine.find(L'\n');if(nl!=std::wstring::npos)firstLine.resize(nl);
            preview=firstLine;if(preview.size()>70)preview=preview.substr(0,70)+L"…";
            s.text(preview,box(row.left+14,row.top+30,row.right-row.left-86,22),10,color(.36f,.50f,.62f));
            s.text(timeText,box(row.right-84,row.top+42,44,18),9,color(.45f,.59f,.70f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
        }else{
            auto preview=cliphist::singleLine(e.text,140);
            s.paragraph(preview,box(row.left+14,row.top+7,row.right-row.left-88,40),11,color(.15f,.28f,.40f));
            s.text(timeText,box(row.right-84,row.top+42,44,18),9,color(.45f,.59f,.70f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
        }
        // Per-entry pin and delete buttons.
        auto pinBox=box(row.right-58,row.top+5,24,24),delBox=box(row.right-30,row.top+5,24,24);
        s.fill(pinBox,e.pinned?accent(.18f):color(1,1,1,.3f),6);s.fill(delBox,color(1,1,1,.3f),6);
        s.text(e.pinned?L"★":L"☆",pinBox,13,e.pinned?accent():color(.42f,.56f,.68f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        s.text(L"×",delBox,15,color(.48f,.58f,.68f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        int id=e.id;
        panelHits[13].emplace_back(pinBox,[this,id]{clipboardTogglePin(id);});
        panelHits[13].emplace_back(delBox,[this,id]{clipboardDelete(id);});
        // Row body: copy back + paste into the previously active window.
        auto body=box(row.left,row.top,row.right-row.left-64,rowH);
        panelHits[13].emplace_back(body,[this,id]{clipboardCopyEntry(id,true);});
    }
    if(list.empty()){
        s.text(clipQuery.empty()?L"还没有复制过内容":L"没有匹配的剪贴板记录",box(24,190,w-48,60),13,color(.42f,.56f,.68f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        s.text(clipQuery.empty()?L"Ctrl+C 复制文本或图片后会自动保存在这里":L"换个关键词试试",box(24,240,w-48,30),10,color(.5f,.62f,.72f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    }
    if(!clipError.empty())s.text(clipError,box(24,listTop+cliphist::PageSize*(rowH+rowGap)-(int)rowGap-4,w-48,20),9,color(.78f,.28f,.24f));
    // Footer pagination and bulk clear.
    float fy=h-44;
    auto footerButton=[&](float x,float bw,const std::wstring&label,std::function<void()>fn,bool enabled=true){
        auto r=box(x,fy,bw,29);
        if(enabled){s.fill(r,color(1,1,1,.46f),8);s.stroke(r,color(1,1,1,.55f),8);s.text(label,r,10,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);panelHits[13].emplace_back(r,std::move(fn));}
        else{s.fill(r,color(1,1,1,.2f),8);s.text(label,r,10,color(.45f,.56f,.66f,.7f),false,DWRITE_TEXT_ALIGNMENT_CENTER);}
    };
    footerButton(22,62,L"‹ 上页",[this]{if(clipPage>0){--clipPage;paint(clipboardWindow);}},clipPage>0);
    wchar_t pageBuf[32];swprintf_s(pageBuf,32,L"%d / %d",clipPage+1,pages);
    s.text(pageBuf,box(88,fy,64,29),10,color(.32f,.48f,.61f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    footerButton(158,62,L"下页 ›",[this]{clipPage=std::min(clipPage+1,(int)cliphist::pageCount(clipVisible.size())-1);paint(clipboardWindow);},clipPage+1<pages);
    bool hasUnpinned=false;for(auto&e:clipItems)if(!e.pinned){hasUnpinned=true;break;}
    footerButton(w-138,116,L"清空未固定",[this]{clipboardClearUnpinned();},hasUnpinned);
}

void clipboardClick(float x,float y,bool dbl=false){
    auto hits=panelHits[13];
    for(auto&h:hits)if(contains(h.first,x,y)){h.second();return;}
    (void)dbl;
}

void clipboardContext(float x,float y){
    auto hits=panelHits[13];
    for(auto&hit:hits){
        if(!contains(hit.first,x,y))continue;
        // Footer/header buttons have their own behaviour; only rows get menus.
        const auto&list=clipVisible;int first=clipPage*cliphist::PageSize;
        float listTop=90,rowH=68,rowGap=6;
        for(int i=0;i<(int)cliphist::PageSize&&first+i<(int)list.size();++i){
            auto row=box(14,listTop+i*(rowH+rowGap),ClipboardPanelWidth-28,rowH);
            if(contains(row,x,y)&&x<row.right-64){
                const auto&e=clipItems[list[first+i]];int id=e.id;bool pinned=e.pinned;
                std::vector<std::pair<std::wstring,int>> rows={
                    {e.kind==cliphist::Text||e.kind==cliphist::Files?L"放入剪贴板并粘贴":L"复制图片并粘贴",1},
                    {L"仅放回剪贴板（不粘贴）",2},
                    {pinned?L"取消固定":L"固定到顶部",3},
                    {L"删除这一条",4}
                };
                int choice=popup(clipboardWindow,rows);
                if(choice==1)clipboardCopyEntry(id,true);
                else if(choice==2)clipboardCopyEntry(id,false);
                else if(choice==3)clipboardTogglePin(id);
                else if(choice==4)clipboardDelete(id);
                return;
            }
        }
    }
}

void clipboardChar(WPARAM ch){
    if(ch==8){if(!clipQuery.empty())clipQuery.pop_back();}
    else if(ch>=32&&ch!=127&&clipQuery.size()<120){clipQuery.push_back((wchar_t)ch);}
    else return;
    clipPage=0;clipVisible=cliphist::buildVisible(clipItems,clipQuery);paint(clipboardWindow);
}
void clipboardKey(WPARAM k){
    if(k==VK_ESCAPE){if(clipEdit&&GetFocus()==clipEdit){SetFocus(clipboardWindow.h);return;}hideClipboardPanel();return;}
    if(k==VK_F5){loadClipboardHistory();paint(clipboardWindow);return;}
    if(k==VK_PRIOR&&clipPage>0){--clipPage;paint(clipboardWindow);return;}
    if(k==VK_NEXT){clipPage=std::min(clipPage+1,(int)cliphist::pageCount(clipVisible.size())-1);paint(clipboardWindow);return;}
    if(k==VK_DELETE){if(!clipQuery.empty()){clipQuery.pop_back();clipPage=0;clipVisible=cliphist::buildVisible(clipItems,clipQuery);paint(clipboardWindow);return;}int first=clipPage*cliphist::PageSize;if(first<(int)clipVisible.size())clipboardDelete(clipItems[clipVisible[first]].id);return;}
    if(k==VK_RETURN){int first=clipPage*cliphist::PageSize;if(first<(int)clipVisible.size())clipboardCopyEntry(clipItems[clipVisible[first]].id,true);return;}
}
