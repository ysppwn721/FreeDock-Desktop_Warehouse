    Worker& controlTasks(){if(!controlWorker)controlWorker=std::make_unique<Worker>(COINIT_MULTITHREADED);return *controlWorker;}
    std::string controlViewName()const{return controlWifi?"wifi":controlPage;}
    void controls(bool fromDock=false){controlPage="home";controlWifi=false;controlError.clear();if(togglePopover(controlWindow,404,650,fromDock))refreshQuick();}
    void controlView(const std::string&page){sliderDrag=0;sliderValue=-1;controlPage=page;controlWifi=page=="wifi";controlScroll=wifiScroll=0;controlError.clear();paint(controlWindow);refreshQuick(page=="wifi");}
    void refreshQuick(bool scan=false){
        if(controlFixture)return;if(quickBusy||quickWrite){quickRefreshPending=true;quickScanPending=quickScanPending||scan;return;}quickRefreshPending=false;scan=scan||quickScanPending;quickScanPending=false;quickBusy=true;lastQuick=now();auto epoch=quickEpoch;auto page=controlViewName();if(scan)wifiScanRefreshAt=now()+2200;
        controlTasks().add([this,scan,page,epoch]{Json state=Json::Object{},networks;
            try{state["output"]=audioState();state["brightness"]=brightnessState();state["power"]=powerState();networks=wifiState(scan);state["bluetooth"]=bluetoothState(page=="bluetooth");if(page=="home")state["media"]=mediaState();}
            catch(...){state["error"]="暂时无法读取设备状态，请重试";}
            post([this,state=std::move(state),networks=std::move(networks),epoch]()mutable{quickBusy=false;if(epoch!=quickEpoch){if(!quickWrite)refreshQuick();return;}wifi=networks;if(!state.has("media")&&quick.has("media"))state["media"]=quick["media"];quick=state;quick["audio"]=quick["output"]["available"];quick["volume"]=quick["output"]["level"];quick["muted"]=quick["output"]["muted"];if(state.has("error"))controlError=wide(state["error"].str());controlClampScroll();paint(controlWindow);if(quickRefreshPending)refreshQuick();});
        });
    }
    void controlWrite(std::string action,int value=0,Json target=Json::Object{}){
        if(quickWrite)return;if(safe){controlLastRequest=Json::Object{};controlLastRequest["action"]=action;controlLastRequest["value"]=value;controlLastRequest["target"]=target;controlError=L"安全测试模式不修改系统设置";paint(controlWindow);return;}
        quickWrite=true;++quickEpoch;controlError=L"正在应用…";paint(controlWindow);
        controlTasks().add([this,action,value,target]{bool ok=false;std::wstring error;
            try{
                if(action=="brightness")ok=brightnessSet(value);
                else if(action=="volume")ok=audioSetVolume(value,wide(target["id"].str()));
                else if(action=="mute")ok=audioSetMute(value!=0,wide(target["id"].str()));
                else if(action=="output")ok=audioSelect(wide(target["id"].str()));
                else if(action=="bluetooth"){ok=bluetoothSet(value!=0);if(!ok)error=L"Windows 未允许切换蓝牙，请使用蓝牙设置";}
                else if(action=="wifi"){auto e=wifiSet(value!=0);ok=e==ERROR_SUCCESS;if(!ok)error=wide(wifiError(e));}
                else if(action=="connect"||action=="disconnect"){auto e=action=="connect"?wifiConnect(target):wifiDisconnect(target);ok=e==ERROR_SUCCESS;if(!ok)error=wide(wifiError(e));}
                else if(action=="play"||action=="prev"||action=="next")ok=mediaCommand(action,target["app"].str());
            }catch(...){error=L"设备状态已变化，请刷新后重试";}
            post([this,ok,error,action]{quickWrite=false;controlError=ok?(action=="connect"||action=="disconnect"?L"请求已提交，正在更新连接状态…":L""):error.empty()?L"操作未完成，请重试或使用系统设置":error;lastQuick=0;refreshQuick();paint(controlWindow);});
        });
    }
    void quickChange(std::string kind,int value){if(kind=="mute"){value=!quick["muted"].boolean();}controlWrite(kind,value,quick["output"]);}
    void connectNetwork(Json network){
        if(network["connected"].boolean()){controlWrite("disconnect",0,network);return;}
        if(!network["connectable"].boolean(true)){controlError=L"此网络当前无法连接，请使用网络设置";paint(controlWindow);return;}
        if(network["profile"].str().empty()){if(safe){controlLastRequest["action"]="network-settings";paint(controlWindow);}else launch(L"ms-settings:network-wifi");return;}
        controlWrite("connect",0,network);
    }
    void controlSettings(const std::wstring&uri){if(safe){controlLastRequest["action"]="settings";controlLastRequest["uri"]=utf8(uri);paint(controlWindow);return;}launch(uri);}
    void toggleControlNotices(){if(!safe){settings["notificationsEnabled"]=!flag("notificationsEnabled");save();helper(flag("notificationsEnabled")?L"notification-monitor start":L"notification-monitor stop");}else{controlLastRequest["action"]="notices";settings["notificationsEnabled"]=!flag("notificationsEnabled");}paint(controlWindow);}
    void setControlAwake(int minutes){
        if(minutes!=0&&minutes!=15&&minutes!=30&&minutes!=60)return;
        if(safe){controlLastRequest["action"]="awake";controlLastRequest["value"]=minutes;}
        else if(!SetThreadExecutionState(minutes==0?ES_CONTINUOUS:ES_CONTINUOUS|ES_SYSTEM_REQUIRED|ES_DISPLAY_REQUIRED)){controlError=L"无法更改屏幕唤醒状态";paint(controlWindow);return;}
        awakeUntil=minutes==0?0:now()+(uint64_t)minutes*60000;paint(controlWindow);
    }
    void controlAwake(){int id=popup(controlWindow,{{L"保持屏幕唤醒 15 分钟",15},{L"保持屏幕唤醒 30 分钟",30},{L"保持屏幕唤醒 60 分钟",60},{L"关闭保持唤醒",1}});if(id)setControlAwake(id==1?0:id);}
    void controlClampScroll(){auto page=controlViewName();int count=page=="wifi"?(int)wifi["networks"].items().size():page=="bluetooth"?(int)quick["bluetooth"]["devices"].items().size():(int)quick["output"]["devices"].items().size();if(page=="wifi")wifiScroll=std::clamp(wifiScroll,0,std::max(0,count-7));else controlScroll=std::clamp(controlScroll,0,std::max(0,count-7));}
    void controlScrollStep(int step){auto page=controlViewName();if(page=="home")return;if(page=="wifi")wifiScroll+=step;else controlScroll+=step;controlClampScroll();paint(controlWindow);}
    void controlKey(WPARAM key){
        if(key==VK_ESCAPE){if(sliderDrag){sliderDrag=0;sliderValue=-1;ReleaseCapture();paint(controlWindow);}else if(controlViewName()!="home")controlView("home");else ShowWindow(controlWindow.h,SW_HIDE);return;}
        if(key==VK_BACK&&controlViewName()!="home"){controlView("home");return;}if(key==VK_F5){refreshQuick(controlViewName()=="wifi");return;}
        if(key==VK_PRIOR||key==VK_NEXT){controlScrollStep(key==VK_NEXT?7:-7);return;}
    }
    void drawSlider(Surface&s,std::wstring label,wchar_t symbol,D2D1_RECT_F area,int value,bool enabled,D2D1_RECT_F&track){s.fill(area,color(1,1,1,.31f),13);s.symbol(symbol,box(area.left+10,area.top+10,28,28),20,enabled?accent():color(.56f,.65f,.71f));s.text(label,box(area.left+46,area.top+8,area.right-area.left-140,28),12,color(.23f,.39f,.51f),true);s.text(enabled?std::to_wstring(value)+L"%":L"不可调节",box(area.right-95,area.top+8,77,28),11,color(.37f,.52f,.64f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);track=box(area.left+20,area.top+54,area.right-area.left-40,6);s.fill(track,color(.62f,.77f,.87f,.48f),3);if(enabled){float x=track.left+(track.right-track.left)*std::clamp(value,0,100)/100.f;s.fill(D2D1::RectF(track.left,track.top,x,track.bottom),accent(.84f),3);s.fill(box(x-7,track.top-4,14,14),color(1,1,1),7);s.stroke(box(x-7,track.top-4,14,14),accent(.4f),7);}}
    bool sliderBegin(float x,float y){if(controlViewName()!="home"||quickWrite)return false;for(int i:{1,2}){auto r=i==1?brightnessTrack:volumeTrack;r.top-=14;r.bottom+=14;if(contains(r,x,y)&&(i==1?quick["brightness"]["available"].boolean():quick["audio"].boolean())){sliderDrag=i;sliderTarget=quick["output"];sliderMove(x);return true;}}return false;}
    void sliderMove(float x){if(!sliderDrag)return;auto r=sliderDrag==1?brightnessTrack:volumeTrack;if(r.right<=r.left)return;sliderValue=std::clamp((int)std::lround((x-r.left)/(r.right-r.left)*100),0,100);paint(controlWindow);}
    void sliderEnd(){int kind=sliderDrag,value=sliderValue;sliderDrag=0;sliderValue=-1;if(kind)controlWrite(kind==1?"brightness":"volume",value,sliderTarget);}
    void controlButton(Surface&s,D2D1_RECT_F r,const std::wstring&label,const std::string&id,std::function<void()>fn,bool active=false,bool enabled=true){
        s.fill(r,active?accent(.20f):color(1,1,1,.30f),9);s.stroke(r,color(1,1,1,.55f),9);s.text(label,r,11,enabled?(active?accent():color(.23f,.40f,.54f)):color(.48f,.59f,.67f),active,DWRITE_TEXT_ALIGNMENT_CENTER);if(enabled){panelHits[9].emplace_back(r,std::move(fn));controlUi.emplace_back(r,id);}}
    void drawControls(Surface&s){
        float w=s.width(),h=s.height();panelHits[9].clear();controlUi.clear();auto page=controlViewName();s.glass(box(1,1,w-2,h-2),20,.35f);s.text(page=="wifi"?L"无线网络":page=="bluetooth"?L"蓝牙":page=="audio"?L"声音输出":L"控制中心",box(23,13,w-72,34),19,color(.14f,.28f,.41f),true);
        auto button=[&](D2D1_RECT_F r,const std::wstring&label,const std::string&id,std::function<void()>f,bool active=false,bool enabled=true){controlButton(s,r,label,id,std::move(f),active,enabled);};
        button(box(w-49,16,28,28),L"×","close",[this]{ShowWindow(controlWindow.h,SW_HIDE);});s.text(quickWrite?L"正在应用调节…":quickBusy?L"正在更新设备状态…":L"声音、显示与连接",box(24,48,w-50,24),10,color(.39f,.54f,.65f));
        if(page!="home"){
            button(box(22,80,67,30),L"‹ 返回","back",[this]{controlView("home");});button(box(w-102,80,80,30),L"刷新","refresh",[this,page]{refreshQuick(page=="wifi");},false,!quickBusy&&!quickWrite);
            bool isWifi=page=="wifi",isBluetooth=page=="bluetooth";auto state=isWifi?wifi:quick[isBluetooth?"bluetooth":"output"];
            if(isWifi||isBluetooth){bool can=state["available"].boolean()&&state["controllable"].boolean();button(box(100,80,95,30),state["on"].boolean()?L"已开启":L"已关闭",isWifi?"wifi-toggle":"bluetooth-toggle",[this,isWifi,state]{controlWrite(isWifi?"wifi":"bluetooth",!state["on"].boolean());},state["on"].boolean(),can&&!quickWrite);}
            auto&list=state[page=="audio"?"devices":isWifi?"networks":"devices"].items();int offset=isWifi?wifiScroll:controlScroll;int visible=0;
            for(int i=offset;i<(int)list.size()&&visible<7;++i,++visible){auto row=list[i];float y=124+visible*57.f;auto r=box(22,y,w-44,51);bool selected=isWifi?row["connected"].boolean():page=="audio"&&row["selected"].boolean();s.fill(r,selected?accent(.18f):color(1,1,1,.28f),10);s.symbol(isWifi?0xE701:isBluetooth?0xE702:0xE767,box(29,y+9,29,30),19,accent());s.text(wide(row["name"].str()),box(68,y+3,w-140,25),12,color(.19f,.35f,.48f),selected);
                std::wstring desc=isWifi?(selected?L"已连接 · 点击断开":!row["connectable"].boolean(true)?L"当前不可连接":row["profile"].str().empty()?L"在系统设置中连接":L"已保存 · 点击连接"):isBluetooth?(row["paired"].boolean()?L"已配对 · 在系统设置中管理":L"在系统设置中管理"):selected?L"当前默认输出":L"点击设为默认输出";
                if(isWifi&&row["secure"].boolean())desc+=L" · 安全";s.text(desc,box(68,y+28,w-112,18),9,color(.37f,.52f,.65f));if(isWifi)s.text(std::to_wstring((int)row["signal"].num())+L"%",box(w-77,y+4,40,23),10,accent(),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
                if(!quickWrite){panelHits[9].emplace_back(r,[this,row,isWifi,isBluetooth]{if(isWifi)connectNetwork(row);else if(isBluetooth)controlSettings(L"ms-settings:bluetooth");else if(!row["selected"].boolean())controlWrite("output",0,row);});controlUi.emplace_back(r,(isWifi?"network:":isBluetooth?"bluetooth-device:":"output:")+std::to_string(i));}
            }
            if(list.empty()){auto text=quickBusy?L"正在读取设备…":!state["available"].boolean()?wide(state["error"].str("没有可用设备")):(isWifi||isBluetooth)&&!state["on"].boolean()?L"开关已关闭":isBluetooth?L"没有已配对设备，可在蓝牙设置中添加":L"没有找到可用项目";s.paragraph(text,box(29,143,w-58,100),12,color(.34f,.50f,.63f));}
            if((int)list.size()>7){button(box(22,h-114,68,27),L"上一页","list-prev",[this]{controlScrollStep(-7);});button(box(98,h-114,68,27),L"下一页","list-next",[this]{controlScrollStep(7);});s.text(std::to_wstring(offset+1)+L"–"+std::to_wstring(std::min(offset+7,(int)list.size()))+L" / "+std::to_wstring(list.size()),box(181,h-114,w-203,27),10,color(.35f,.51f,.64f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);}
            auto error=controlError.empty()?wide(state["error"].str()):controlError;s.paragraph(error,box(24,h-81,w-48,31),10,accent());button(box(22,h-44,w-44,29),isWifi?L"网络与 Internet 设置":isBluetooth?L"蓝牙与设备设置":L"声音设置","system-settings",[this,page]{controlSettings(page=="wifi"?L"ms-settings:network-wifi":page=="bluetooth"?L"ms-settings:bluetooth":L"ms-settings:sound");});return;
        }
        auto currentTime=now();auto awakeMinutes=awakeUntil>currentTime?(awakeUntil-currentTime+59999)/60000:0;float half=(w-54)/2;auto tile=[&](float x,float y,const std::wstring&name,const std::wstring&status,wchar_t glyph,bool on,const std::string&id,std::function<void()>fn){auto r=box(x,y,half,70);s.fill(r,on?accent(.18f):color(1,1,1,.30f),13);s.symbol(glyph,box(x+11,y+9,26,28),21,on?accent():color(.34f,.51f,.64f));s.text(name,box(x+46,y+8,half-55,25),12,color(.19f,.34f,.47f),true);s.text(status,box(x+13,y+42,half-26,22),10,color(.34f,.50f,.63f));panelHits[9].emplace_back(r,std::move(fn));controlUi.emplace_back(r,id);};
        auto bt=quick["bluetooth"];tile(22,83,L"Wi-Fi",!wifi["available"].boolean()?L"不可用":!wifi["name"].str().empty()?wide(wifi["name"].str()):wifi["on"].boolean()?L"未连接":L"已关闭",0xE701,wifi["on"].boolean(),"wifi",[this]{controlView("wifi");});tile((w+10)/2,83,L"蓝牙",!bt["available"].boolean()?L"不可用":bt["on"].boolean()?L"已开启":L"已关闭",0xE702,bt["on"].boolean(),"bluetooth",[this]{controlView("bluetooth");});
        tile(22,162,L"消息提醒",flag("notificationsEnabled")?L"右上角通知已开启":L"暂停本应用的新提醒",0xE7F4,flag("notificationsEnabled"),"notices",[this]{toggleControlNotices();});tile((w+10)/2,162,L"保持唤醒",awakeUntil?L"剩余 "+std::to_wstring(awakeMinutes)+L" 分钟":L"15 / 30 / 60 分钟",0xE708,awakeUntil!=0,"awake",[this]{controlAwake();});
        int bright=sliderDrag==1?sliderValue:(int)quick["brightness"]["level"].num(),audio=sliderDrag==2?sliderValue:(int)quick["volume"].num();drawSlider(s,L"亮度",0xE706,box(22,244,w-44,78),bright,quick["brightness"]["available"].boolean(),brightnessTrack);drawSlider(s,quick["muted"].boolean()?L"声音 · 已静音":L"声音",quick["muted"].boolean()?0xE74F:0xE767,box(22,332,w-44,78),audio,quick["audio"].boolean(),volumeTrack);
        if(quick["audio"].boolean()&&!quickWrite){auto mute=box(27,340,36,35);panelHits[9].emplace_back(mute,[this]{quickChange("mute",0);});controlUi.emplace_back(mute,"mute");}button(box(22,418,w-44,29),wide(quick["output"]["name"].str("选择声音输出设备"))+L"  ›","audio",[this]{controlView("audio");});
        auto media=quick["media"];s.fill(box(22,458,w-44,92),color(1,1,1,.30f),13);s.text(wide(media["title"].str(media["available"].boolean()?"正在播放":"暂无正在播放的媒体")),box(36,466,w-72,25),12,color(.20f,.35f,.49f),true);s.text(wide(media["artist"].str()),box(36,490,w-72,19),10,color(.36f,.52f,.65f));
        for(int i=0;i<3;++i){const char*ids[]={"prev","play","next"};const wchar_t*labels[]={L"上一首",media["playing"].boolean()?L"暂停":L"播放",L"下一首"};std::string command=ids[i];button(box(36+i*(w-68)/3,514,(w-84)/3,27),labels[i],"media-"+command,[this,command,media]{controlWrite(command,0,media);},false,media["available"].boolean()&&media[command].boolean()&&!quickWrite);}
        auto power=quick["power"];std::wstring status=!power["available"].boolean()?L"电源状态不可用":power["battery"].boolean()?(power["percent"].num(-1)>=0?std::to_wstring((int)power["percent"].num())+L"%  ":L"")+(power["charging"].boolean()?L"正在充电":power["ac"].boolean()?L"已接通电源":L"使用电池"):L"已接通电源";s.text(status,box(24,559,w-140,25),10,color(.33f,.49f,.61f));button(box(w-115,557,93,27),L"电源设置","power",[this]{controlSettings(L"ms-settings:powersleep");});
        auto note=!controlError.empty()?controlError:!quick["brightness"]["available"].boolean()?L"此屏幕不可调亮度，可使用显示设置":L"";s.text(note,box(24,588,w-48,22),10,accent());button(box(22,h-34,(w-54)/2,24),L"显示设置","display",[this]{controlSettings(L"ms-settings:display");});button(box((w+10)/2,h-34,(w-54)/2,24),L"声音设置","sound",[this]{controlSettings(L"ms-settings:sound");});
    }
    void loadControlFixture(){if(!safe)return;auto f=Json::parse(readFile(data/L"tmp"/L"native-controls-fixture.json"));controlFixture=true;++quickEpoch;quick=f["quick"];wifi=f["wifi"];quick["audio"]=quick["output"]["available"];quick["volume"]=quick["output"]["level"];quick["muted"]=quick["output"]["muted"];quickRefreshPending=quickScanPending=false;controlError.clear();controlPage="home";controlWifi=false;controlClampScroll();paint(controlWindow);}
    void dumpControls(Json&j){j["controlPage"]=controlViewName();j["quickWrite"]=quickWrite;j["controlWorker"]=controlWorker!=nullptr;j["controlError"]=utf8(controlError);j["wifiScroll"]=wifiScroll;j["controlScroll"]=controlScroll;j["awakeUntil"]=(long long)awakeUntil;if(!safe)return;j["controlRequest"]=controlLastRequest;Json list=Json::Array{};for(auto&hit:controlUi){Json v=Json::Object{};v["id"]=hit.second;v["x"]=(int)((hit.first.left+hit.first.right)/2*controlWindow.scale);v["y"]=(int)((hit.first.top+hit.first.bottom)/2*controlWindow.scale);list.items().push_back(v);}j["controlUi"]=std::move(list);Json sliders=Json::Object{};for(int i=1;i<=2;++i){auto r=i==1?brightnessTrack:volumeTrack;Json v=Json::Object{};v["left"]=(int)(r.left*controlWindow.scale);v["right"]=(int)(r.right*controlWindow.scale);v["y"]=(int)((r.top+r.bottom)/2*controlWindow.scale);sliders[i==1?"brightness":"volume"]=v;}j["controlSliders"]=sliders;}
