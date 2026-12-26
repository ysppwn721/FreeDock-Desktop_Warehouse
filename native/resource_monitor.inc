// Top-bar resource capsule + detail popover: CPU, memory, system-disk and network.
// Runs on the existing main-thread tick; fixed 32-slot history per metric,
// no background threads and no unbounded containers.

// Sum octets of active non-loopback interfaces. The API allocates the table and
// frees it through FreeMibTable; called once per sample on the UI thread.
static vaultres::NetCounters readNetCounters(){
    vaultres::NetCounters sum;
    MIB_IF_TABLE2*table=nullptr;
    if(GetIfTable2(&table)!=NO_ERROR||!table)return sum;
    for(ULONG i=0;i<table->NumEntries;++i){
        const auto&row=table->Table[i];
        if(row.Type==IF_TYPE_SOFTWARE_LOOPBACK||row.Type==IF_TYPE_TUNNEL)continue;
        if(row.OperStatus!=IfOperStatusUp)continue;
        if(!row.InterfaceAndOperStatusFlags.HardwareInterface&&row.Type!=IF_TYPE_PPP&&row.Type!=IF_TYPE_PROP_VIRTUAL&&row.Type!=IF_TYPE_IEEE80211&&row.Type!=IF_TYPE_ETHERNET_CSMACD)continue;
        sum.in+=row.InOctets;sum.out+=row.OutOctets;sum.valid=true;
    }
    FreeMibTable(table);
    return sum;
}

static void drawSparkline(Surface&s,D2D1_RECT_F area,const int*values,int count,int peak,D2D1_COLOR_F c){
    if(count<=0)return;
    float step=(area.right-area.left-2)/(float)(vaultres::HistorySize-1);
    float x=area.right-1-(count-1)*step;
    float yScale=(area.bottom-area.top-4)/(float)std::max(1,peak);
    for(int i=1;i<count;++i){
        float y0=area.bottom-2-values[i-1]*yScale,y1=area.bottom-2-values[i]*yScale;
        s.line(x,y0,x+step,y1,c,1.4f);
        x+=step;
    }
}

void drawResourcePanel(Surface&s){
    float w=s.width(),h=s.height();auto&r=resourceState;
    panelHits[12].clear();
    s.glass(box(1,1,w-2,h-2),20,.93f);
    float cardW=(w-54)/2,cardH=86,gapY=10;
    auto card=[&](float x,float y,const std::wstring&label,const std::wstring&value,const std::wstring&sub,int percent,bool warn,int valueSize=21){
        auto rect=D2D1::RectF(x,y,x+cardW,y+cardH);
        s.fill(rect,color(1,1,1,.42f),12);s.stroke(rect,color(1,1,1,.55f),12);
        s.text(label,D2D1::RectF(x+12,y+7,x+cardW-12,y+27),11,color(.34f,.5f,.63f),true);
        s.text(value,D2D1::RectF(x+12,y+26,x+cardW-12,y+56),valueSize,color(.1f,.25f,.38f),true);
        if(!sub.empty())s.text(sub,D2D1::RectF(x+12,y+58,x+cardW-12,y+78),10,color(.38f,.53f,.66f));
        if(percent>=0){
            float trackW=cardW-24;auto track=D2D1::RectF(x+12,y+cardH-13,x+12+trackW,y+cardH-7);
            s.fill(track,color(.75f,.84f,.9f,.55f),3);
            float fill=std::clamp(percent,0,100)/100.f*trackW;
            if(fill>0.5f)s.fill(D2D1::RectF(track.left,track.top,track.left+fill,track.bottom),warn?color(.9f,.33f,.29f):accent(),3);
        }
    };
    float x0=20,y0=58,x1=x0+cardW+14;
    int cpu=r.cpuPercent;
    card(x0,y0,L"CPU",cpu>=0?vaultres::percentText(cpu):L"–",L"最近 32 秒",cpu,vaultres::alarm(cpu,vaultres::WarnCpuPercent));
    if(cpuCount>1){
        auto a=D2D1::RectF(x0+cardW-102,y0+10,x0+cardW-12,y0+44);
        s.fill(a,accent(.08f),4);
        drawSparkline(s,a,cpuSamples,cpuCount,100,accent());
    }
    card(x1,y0,L"内存",vaultres::percentText(r.memPercent),
        r.memTotal?vaultres::formatBytes(r.memTotal-r.memAvail)+L" / "+vaultres::formatBytes(r.memTotal):L"",r.memPercent,vaultres::alarm(r.memPercent,vaultres::WarnMemoryPercent));
    float dy=y0+cardH+gapY;
    card(x0,dy,L"系统盘",vaultres::percentText(r.diskPercent),
        r.diskTotal?vaultres::formatBytes(r.diskTotal-r.diskFree)+L" / "+vaultres::formatBytes(r.diskTotal):L"",r.diskPercent,vaultres::alarm(r.diskPercent,vaultres::WarnDiskPercent));
    card(x1,dy,L"网络",
        r.netValid?L"↓"+vaultres::formatRateShort(r.rxPerSec)+L"  ↑"+vaultres::formatRateShort(r.txPerSec):L"采样中…",
        r.netValid?L"实时速率 · 下载 / 上传":L"",-1,false,17);
    float graphY=dy+cardH+gapY+6;
    auto rxArea=D2D1::RectF(x0,graphY,x1-10,graphY+78);
    auto txArea=D2D1::RectF(x1,graphY,w-20,graphY+78);
    s.fill(rxArea,color(1,1,1,.30f),10);s.fill(txArea,color(1,1,1,.30f),10);
    s.text(L"下载",D2D1::RectF(rxArea.left+8,rxArea.top+4,rxArea.right-8,rxArea.top+22),10,color(.34f,.5f,.63f));
    s.text(L"上传",D2D1::RectF(txArea.left+8,txArea.top+4,txArea.right-8,txArea.top+22),10,color(.34f,.5f,.63f));
    int rxMax=1,txMax=1;for(int i=0;i<r.rxCount;++i){rxMax=std::max(rxMax,r.rxHistory[i]);txMax=std::max(txMax,r.txHistory[i]);}
    drawSparkline(s,D2D1::RectF(rxArea.left+8,rxArea.top+22,rxArea.right-8,rxArea.bottom-4),r.rxHistory,r.rxCount,rxMax,color(.15f,.48f,.78f));
    drawSparkline(s,D2D1::RectF(txArea.left+8,txArea.top+22,txArea.right-8,txArea.bottom-4),r.txHistory,r.txCount,txMax,color(.72f,.42f,.18f));
    // Disk Meter: every mounted local fixed drive with used/free meter.
    s.text(L"Disk Meter · 本地磁盘",box(x0,338,w-40,22),11,color(.34f,.5f,.63f),true);
    float diskY=360;
    for(int i=0;i<r.driveCount;++i){
        const auto&d=r.drives[i];auto row=box(x0,diskY,w-40,48);
        s.fill(row,color(1,1,1,.34f),10);s.stroke(row,color(1,1,1,.52f),10);
        wchar_t letter[8];swprintf_s(letter,8,L"%c:",d.letter);
        s.fill(box(row.left+10,row.top+8,36,24),accent(.18f),6);
        s.text(letter,box(row.left+10,row.top+8,36,24),11,accent(),true,DWRITE_TEXT_ALIGNMENT_CENTER);
        s.text(d.label,box(row.left+54,row.top+5,row.right-row.left-132,20),11,color(.18f,.32f,.45f),true);
        std::wstring sizeText=L"可用 "+vaultres::formatBytes(d.available)+L" / "+vaultres::formatBytes(d.total)+L"  ·  已用 "+vaultres::formatBytes(d.total>d.available?d.total-d.available:0);
        s.text(sizeText,box(row.left+54,row.top+24,row.right-row.left-130,18),9,color(.38f,.53f,.66f));
        bool hot=d.percent>=vaultres::WarnDiskPercent,warm=d.percent>=vaultres::WarnDiskWarmPercent;
        auto meterColor=hot?color(.86f,.30f,.27f):warm?color(.82f,.52f,.17f):accent();
        s.text(vaultres::percentText(d.percent),box(row.right-60,row.top+6,48,22),12,meterColor,true,DWRITE_TEXT_ALIGNMENT_TRAILING);
        float trackX=row.left+54,trackW=row.right-row.left-68;
        s.fill(box(trackX,row.top+41,trackW,5),color(.75f,.84f,.9f,.55f),3);
        float fillW=std::clamp(d.percent,0,100)/100.f*trackW;if(fillW>0.5f)s.fill(box(trackX,row.top+41,fillW,5),meterColor,3);
        std::wstring root(1,d.letter);root+=L":\\";
        panelHits[12].emplace_back(row,[this,root]{launch(L"explorer.exe",quote(root));});
        diskY+=54;
    }
    float fy=h-44;
    auto btn=[&](float bx,float bw,const std::wstring&label,std::function<void()>fn){
        auto b=D2D1::RectF(bx,fy,bx+bw,fy+32);
        s.fill(b,color(1,1,1,.42f),9);s.stroke(b,color(1,1,1,.6f),9);
        s.text(label,b,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        panelHits[12].emplace_back(b,std::move(fn));
    };
    btn(x0,cardW,L"任务管理器",[this]{launch(L"taskmgr.exe");});
    btn(x1,cardW,L"关闭",[this]{ShowWindow(resourcesWindow.h,SW_HIDE);});
}

void resourcePopover(){
    if(resourcesWindow.h&&IsWindowVisible(resourcesWindow.h)&&displayForHwnd(resourcesWindow.h)==&screen()){ShowWindow(resourcesWindow.h,SW_HIDE);return;}
    closePopovers();
    if(!resourcesWindow.h)create(resourcesWindow,ResourcePanelWidth,vaultres::resourceDetailHeight(resourceState.driveCount),WS_EX_TOOLWINDOW|WS_EX_TOPMOST|WS_EX_NOACTIVATE|WS_EX_NOREDIRECTIONBITMAP);
    sampleResources(now(),true);
    MONITORINFO mi={sizeof(mi)};if(!screen().fixture)GetMonitorInfoW(screen().handle,&mi);
    float scale=screen().top.scale;
    int panelHeight=vaultres::resourceDetailHeight(resourceState.driveCount);
    int pw=(int)(ResourcePanelWidth*scale),ph=(int)(panelHeight*scale);
    int x=mi.rcMonitor.right-pw-(int)(12*scale),y=mi.rcMonitor.top+(int)(34*scale);
    x=std::clamp(x,(int)mi.rcMonitor.left+8,std::max((int)mi.rcMonitor.left+8,(int)mi.rcMonitor.right-pw-8));
    y=std::clamp(y,(int)mi.rcMonitor.top+8,std::max((int)mi.rcMonitor.top+8,(int)mi.rcMonitor.bottom-ph-8));
    SetWindowPos(resourcesWindow.h,HWND_TOPMOST,x,y,pw,ph,SWP_NOACTIVATE|SWP_SHOWWINDOW);
    resourcesWindow.scale=GetDpiForWindow(resourcesWindow.h)/96.f;resourcesWindow.surface->scale=resourcesWindow.scale;resourcesWindow.surface->pw=resourcesWindow.surface->ph=0;
    paint(resourcesWindow);
}

static void sampleDiskDrives(vaultres::ResourceState&r){
    r.driveCount=0;
    wchar_t roots[512]={};DWORD len=GetLogicalDriveStringsW(512,roots);
    if(!len)return;
    for(wchar_t*p=roots;*p&&r.driveCount<vaultres::MaxDiskDrives;p+=wcslen(p)+1){
        if(GetDriveTypeW(p)!=DRIVE_FIXED)continue;
        ULARGE_INTEGER avail={},total={},freeBytes={};
        if(!GetDiskFreeSpaceExW(p,&avail,&total,&freeBytes)||total.QuadPart==0)continue;
        auto&d=r.drives[r.driveCount];
        d.letter=p[0];d.total=total.QuadPart;d.available=avail.QuadPart;d.percent=vaultres::usedPercent(d.total,d.available);
        wchar_t label[64]={};if(!GetVolumeInformationW(p,label,64,nullptr,nullptr,nullptr,nullptr,0)||!label[0])wcscpy_s(label,L"本地磁盘");
        wcsncpy_s(d.label,label,31);
        ++r.driveCount;
    }
}

void sampleResources(uint64_t n,bool force=false){
    if(!flag("topbarResources"))return;
    if(!force&&n-resourceState.lastSampleAt<1000)return;
    if(safe&&!force)return;
    resourceState.cpuPercent=cpuCount>0?cpuSamples[cpuCount-1]:-1;
    MEMORYSTATUSEX mem={sizeof(mem)};mem.dwLength=sizeof(mem);
    if(GlobalMemoryStatusEx(&mem)&&mem.ullTotalPhys>0){
        resourceState.memTotal=mem.ullTotalPhys;resourceState.memAvail=mem.ullAvailPhys;
        // Use the physical ratio rather than dwMemoryLoad (which includes the pagefile).
        int used=(int)std::lround(100.0*(double)(mem.ullTotalPhys-mem.ullAvailPhys)/(double)mem.ullTotalPhys);
        resourceState.memPercent=vaultres::clampPercent(used);
    }
    // Disk enumeration only updates data that is visible in the resource
    // detail popover (the top-bar capsule shows CPU/memory). Refresh it every
    // second while that popover is open (preserving its live meter), and on a
    // light 15-second cadence otherwise so opening the popover starts warm.
    bool detailVisible=resourcesWindow.h&&IsWindowVisible(resourcesWindow.h);
    if(force||detailVisible||!resourceState.lastDiskSampleAt||n<resourceState.lastDiskSampleAt||n-resourceState.lastDiskSampleAt>=15000){
        ++resourceState.diskSampleCount;
        sampleDiskDrives(resourceState);
        wchar_t sys[MAX_PATH]={};GetSystemDirectoryW(sys,MAX_PATH);
        resourceState.diskTotal=resourceState.diskFree=0;resourceState.diskPercent=-1;
        for(int i=0;i<resourceState.driveCount;++i){
            const auto&d=resourceState.drives[i];
            if(sys[0]&&towlower(d.letter)==towlower(sys[0])){resourceState.diskTotal=d.total;resourceState.diskFree=d.available;resourceState.diskPercent=d.percent;break;}
        }
        if(resourceState.diskPercent<0){
            ULARGE_INTEGER avail={},total={},freeBytes={};
            if(GetDiskFreeSpaceExW(sys,&avail,&total,&freeBytes)&&total.QuadPart>0){
                resourceState.diskTotal=total.QuadPart;resourceState.diskFree=avail.QuadPart;
                resourceState.diskPercent=vaultres::usedPercent(resourceState.diskTotal,resourceState.diskFree);
            }
        }
        resourceState.lastDiskSampleAt=n;
    }
    double nowSec=(double)GetTickCount64()/1000.0;
    auto net=readNetCounters();
    if(net.valid&&!resourceState.prevNet.valid){resourceState.prevNet=net;resourceState.prevNetAtSeconds=nowSec;}
    else if(resourceState.prevNet.valid){
        auto rate=vaultres::netRates(resourceState.prevNet,net,nowSec-resourceState.prevNetAtSeconds);
        if(rate.valid){
            resourceState.rxPerSec=rate.rx;resourceState.txPerSec=rate.tx;resourceState.netValid=true;
            int rxKb=(int)std::clamp<double>(rate.rx/1024.0,0.0,1e8);
            int txKb=(int)std::clamp<double>(rate.tx/1024.0,0.0,1e8);
            vaultres::pushHistory(resourceState.rxHistory,resourceState.rxCount,rxKb);
            vaultres::pushHistory(resourceState.txHistory,resourceState.txCount,txKb);
        }
        resourceState.prevNet=net;resourceState.prevNetAtSeconds=nowSec;
    }
    resourceState.lastSampleAt=n;++resourceState.sampleCount;
    // The top bar is painted once by sampleCpu() in the same tick; painting it
    // here as well duplicated a full Direct2D frame every second.
    if(detailVisible)paint(resourcesWindow);
}

void drawResourceCapsule(Surface&s,D2D1_RECT_F area){
    if(!flag("topbarResources")||area.right-area.left<40)return;
    int cpu=resourceState.cpuPercent,mem=resourceState.memPercent;
    wchar_t buf[72];
    if(area.right-area.left<104)swprintf_s(buf,72,L"C%02d  M%02d",cpu>=0?cpu:0,mem>=0?mem:0);
    else swprintf_s(buf,72,L"CPU %s  内存 %s",cpu>=0?vaultres::percentText(cpu).c_str():L"–",mem>=0?vaultres::percentText(mem).c_str():L"–");
    bool warn=(cpu>=0&&cpu>=vaultres::WarnCpuPercent)||(mem>=0&&mem>=vaultres::WarnMemoryPercent);
    s.text(buf,area,10,warn?color(.8f,.25f,.22f):color(.17f,.31f,.44f),warn,DWRITE_TEXT_ALIGNMENT_CENTER);
}
