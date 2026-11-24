    Worker& controlTasks(std::unique_ptr<Worker>& worker){if(!worker)worker=std::make_unique<Worker>(COINIT_MULTITHREADED);return *worker;}
    std::string controlViewName()const{return controlWifi?"wifi":controlPage;}
    static std::wstring weatherUrlEncode(const std::string&value){
        static const wchar_t hex[]=L"0123456789ABCDEF";std::wstring out;
        for(unsigned char c:value){if((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='-'||c=='_'||c=='.'||c=='~')out.push_back((wchar_t)c);else{out.push_back(L'%');out.push_back(hex[c>>4]);out.push_back(hex[c&15]);}}
        return out;
    }
    static std::wstring weatherDescription(int code){
        if(code==0)return L"晴朗";if(code==1)return L"基本晴朗";if(code==2)return L"局部多云";if(code==3)return L"阴天";
        if(code==45||code==48)return L"雾";if(code>=51&&code<=57)return L"毛毛雨";if(code>=61&&code<=67)return L"降雨";
        if(code>=71&&code<=77)return L"降雪";if(code>=80&&code<=82)return L"阵雨";if(code>=85&&code<=86)return L"阵雪";
        if(code==95)return L"雷雨";if(code==96||code==99)return L"雷雨伴冰雹";return L"天气变化";
    }
    std::string weatherHttpGet(const std::wstring&url){
        struct Handle{HINTERNET value=nullptr;~Handle(){if(value)WinHttpCloseHandle(value);}};
        URL_COMPONENTS parts={sizeof(parts)};parts.dwSchemeLength=(DWORD)-1;parts.dwHostNameLength=(DWORD)-1;parts.dwUrlPathLength=(DWORD)-1;parts.dwExtraInfoLength=(DWORD)-1;
        if(!WinHttpCrackUrl(url.c_str(),0,0,&parts))throw std::runtime_error("天气地址无效");
        std::wstring host(parts.lpszHostName,parts.dwHostNameLength),path(parts.lpszUrlPath,parts.dwUrlPathLength);if(parts.dwExtraInfoLength)path.append(parts.lpszExtraInfo,parts.dwExtraInfoLength);
        bool secure=parts.nScheme==INTERNET_SCHEME_HTTPS;Handle session{WinHttpOpen(L"DesktopVault Weather/1.0",WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,WINHTTP_NO_PROXY_NAME,WINHTTP_NO_PROXY_BYPASS,0)};if(!session.value)throw std::runtime_error("天气服务不可用");
        WinHttpSetTimeouts(session.value,5000,5000,5000,10000);Handle connection{WinHttpConnect(session.value,host.c_str(),parts.nPort,0)};if(!connection.value)throw std::runtime_error("天气服务不可用");
        Handle request{WinHttpOpenRequest(connection.value,L"GET",path.c_str(),nullptr,WINHTTP_NO_REFERER,WINHTTP_DEFAULT_ACCEPT_TYPES,secure?WINHTTP_FLAG_SECURE:0)};if(!request.value)throw std::runtime_error("天气请求失败");
        if(!WinHttpSendRequest(request.value,L"Accept: application/json\r\n",(DWORD)-1,WINHTTP_NO_REQUEST_DATA,0,0,0)||!WinHttpReceiveResponse(request.value,nullptr)){auto error=GetLastError();log("weather request failed host="+utf8(host)+" error="+std::to_string(error));throw std::runtime_error(error==ERROR_WINHTTP_TIMEOUT?"天气服务响应超时，请点击刷新重试":"天气服务连接失败，请检查网络后重试");}
        DWORD status=0,statusSize=sizeof(status);if(!WinHttpQueryHeaders(request.value,WINHTTP_QUERY_STATUS_CODE|WINHTTP_QUERY_FLAG_NUMBER,WINHTTP_HEADER_NAME_BY_INDEX,&status,&statusSize,WINHTTP_NO_HEADER_INDEX)||status<200||status>=300)throw std::runtime_error("天气服务暂时不可用");
        std::string body;for(;;){DWORD available=0;if(!WinHttpQueryDataAvailable(request.value,&available))throw std::runtime_error("天气数据读取失败");if(!available)break;std::string chunk(available,'\0');DWORD read=0;if(!WinHttpReadData(request.value,chunk.data(),available,&read))throw std::runtime_error("天气数据读取失败");chunk.resize(read);body+=chunk;if(body.size()>1024*1024)throw std::runtime_error("天气数据过大");}return body;
    }
    Json fetchWeather(const std::string&location){
        std::wstring selected=wide(location),city;double latitude=0,longitude=0;std::string country;
        if(weatherCoordinates(selected,latitude,longitude)){city=selected;}
        else{
            if(selected.empty())throw std::runtime_error("请先在设置中填写天气城市");
            auto search=weatherSearch(selected);Json found;
            for(auto&term:search.terms){
                auto geo=parseOr(weatherHttpGet(L"https://geocoding-api.open-meteo.com/v1/search?name="+weatherUrlEncode(utf8(term))+L"&count=10&language=zh&format=json"));
                for(auto&row:geo["results"].items())if(weatherRegionMatches(search,row)){found=row;break;}
                if(found.object())break;
            }
            if(!found.object())throw std::runtime_error("找不到这个城市，请填写城市名（例如 太原）或纬度,经度");
            latitude=found["latitude"].num();longitude=found["longitude"].num();city=wide(found["name"].str(location));country=found["country"].str();
        }
        auto number=[](double value){std::ostringstream out;out.setf(std::ios::fixed);out<<std::setprecision(6)<<value;return wide(out.str());};
        Json result=Json::Object{};
        try{
            auto raw=parseOr(weatherHttpGet(L"https://api.open-meteo.com/v1/forecast?latitude="+number(latitude)+L"&longitude="+number(longitude)+L"&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto"));
            if(!raw["current"].object())throw std::runtime_error("天气数据不完整");auto current=raw["current"];auto daily=raw["daily"];
            result["temperature"]=current["temperature_2m"].num();result["feelsLike"]=current["apparent_temperature"].num();result["humidity"]=current["relative_humidity_2m"].num();result["wind"]=current["wind_speed_10m"].num();int code=(int)current["weather_code"].num(-1);result["code"]=code;result["description"]=utf8(weatherDescription(code));if(!daily["temperature_2m_max"].items().empty())result["high"]=daily["temperature_2m_max"].items().front().num();if(!daily["temperature_2m_min"].items().empty())result["low"]=daily["temperature_2m_min"].items().front().num();result["provider"]="Open-Meteo";
        }catch(const std::exception&e){
            log(std::string("weather switching to fallback: ")+e.what());
            result=weatherFallbackData(parseOr(weatherHttpGet(L"https://wttr.in/"+number(latitude)+L","+number(longitude)+L"?format=j1&lang=zh")));
        }
        result["ok"]=true;result["configured"]=true;result["location"]=location;result["city"]=utf8(city);result["country"]=country;result["latitude"]=latitude;result["longitude"]=longitude;result["fetchedAt"]=(long long)timestamp();return result;
    }
    void refreshWeather(){
        if(weatherBusy)return;if(!safe){try{auto disk=Json::parse(readFile(data/L"settings.json"));if(disk.object()&&disk.has("weatherLocation"))settings["weatherLocation"]=disk["weatherLocation"];}catch(...){} }auto location=settings["weatherLocation"].str();if(weather["ok"].boolean()&&weather["location"].str()==location&&weather["fetchedAt"].num()>timestamp()-600000){paint(controlWindow);return;}
        if(safe){weather=Json::Object{};weather["configured"]=!location.empty();weather["ok"]=false;weather["error"]=location.empty()?"点击下方「设置城市」添加城市":"安全测试模式不访问网络";paint(controlWindow);return;}
        if(location.empty()){weather=Json::Object{};weather["configured"]=false;weather["ok"]=false;weather["error"]="点击下方「设置城市」添加城市";paint(controlWindow);return;}
        weatherBusy=true;weatherUpdatedAt=now()+600000;auto epoch=++weatherEpoch;paint(controlWindow);controlTasks(weatherWorker).add([this,location,epoch]{Json result=Json::Object{};try{result=fetchWeather(location);}catch(const std::exception&e){result["ok"]=false;result["configured"]=true;result["error"]=e.what();}post([this,result=std::move(result),epoch]()mutable{if(epoch!=weatherEpoch)return;weatherBusy=false;if(result["ok"].boolean()){weather=result;if(!safe){settings["weatherCache"]=weather;save();}}else if(weather["ok"].boolean())weather["error"]=result["error"].str("天气暂时不可用");else weather=result;paint(controlWindow);for(auto*d:shellDisplays())paint(d->top);});});
    }
    void configureWeather(){
        if(safe)controlLastRequest["action"]="weather-settings";
        bool oldMenu=menu;menu=true;
        auto city=ask(L"天气城市（城市名或纬度,经度）",wide(settings["weatherLocation"].str()),controlWindow.h);
        menu=oldMenu;auto first=city.find_first_not_of(L" \t\r\n"),last=city.find_last_not_of(L" \t\r\n");
        if(first==std::wstring::npos)return;city=city.substr(first,last-first+1);
        if(city.size()>100){message(L"城市名称过长");return;}
        ++weatherEpoch;weatherBusy=false;settings["weatherLocation"]=utf8(city);weather=Json::Object{};settings["weatherCache"]=weather;save();
        ShowWindow(controlWindow.h,SW_SHOW);SetForegroundWindow(controlWindow.h);refreshWeather();
    }
    std::wstring weatherSummary()const{if(weatherBusy)return L"正在获取天气…";if(!weather["configured"].boolean())return L"点击设置城市";if(!weather["ok"].boolean())return L"天气暂时不可用";return wide(weather["city"].str("天气"))+L"  "+std::to_wstring((int)std::lround(weather["temperature"].num()))+L"° · "+wide(weather["description"].str());}
    void controls(bool fromDock=false){controlPage="home";controlWifi=false;controlError.clear();if(togglePopover(controlWindow,ControlWidth,ControlHeight,fromDock)){refreshQuick();refreshWeather();}}
    void controlView(const std::string&page){++quickEpoch;sliderDrag=0;sliderValue=-1;controlPage=page;controlWifi=page=="wifi";controlScroll=wifiScroll=0;controlError.clear();paint(controlWindow);if(page=="weather")refreshWeather();else refreshQuick(page=="wifi");}
    std::string wifiRequestInterface,wifiRequestSsid;
    uint64_t wifiRequestDeadline=0;
    bool wifiRequestConnecting=false;
    std::wstring wifiFeedback;
    void updateWifiFeedback(const Json& networks){
        if(!wifiRequestDeadline)return;
        bool connected=false;
        for(const auto& row:networks["networks"].items()){
            if(row["interface"].str()==wifiRequestInterface&&row["ssidHex"].str()==wifiRequestSsid&&row["connected"].boolean()){
                connected=true;break;
            }
        }
        const bool disconnected=networks["disconnected"][wifiRequestInterface].boolean();
        if(wifiRequestConnecting?connected:disconnected){
            wifiFeedback.clear();
        }else if(now()>=wifiRequestDeadline){
            wifiFeedback=wifiRequestConnecting?L"连接未确认，可右键网络重新输入密码或打开网络设置":L"断开未确认，请刷新网络状态";
        }else{
            if(controlViewName()=="wifi")wifiScanRefreshAt=now()+1250;
            return;
        }
        wifiRequestDeadline=0;
    }
    void refreshQuick(bool scan=false){
        if(controlFixture)return;if(quickBusy||quickWrite){quickRefreshPending=true;quickScanPending=quickScanPending||scan;return;}quickRefreshPending=false;scan=scan||quickScanPending;quickScanPending=false;quickBusy=true;lastQuick=now();auto epoch=quickEpoch;auto page=controlViewName();if(scan)wifiScanRefreshAt=now()+2200;
        auto monitorName=displayName(MonitorFromWindow(controlWindow.h,MONITOR_DEFAULTTOPRIMARY));
        controlTasks(controlWorker).add([this,scan,page,epoch,monitorName]{Json state=Json::Object{},networks;
            try{state["output"]=audioState();state["brightness"]=displayBrightness(monitorName);post([this,epoch,output=state["output"],brightness=state["brightness"]]{
                if(epoch!=quickEpoch||controlFixture)return;
                quick["output"]=output;quick["brightness"]=brightness;
                quick["audio"]=output["available"];quick["volume"]=output["level"];quick["muted"]=output["muted"];
                paint(controlWindow);
            });
            if(page=="mixer")state["mixer"]=audioMixer();
            state["power"]=powerState();networks=wifiState(scan);state["bluetooth"]=bluetoothState(page=="bluetooth");if(page=="home")state["media"]=mediaState();}
            catch(...){state["error"]="暂时无法读取设备状态，请重试";}
            post([this,state=std::move(state),networks=std::move(networks),epoch]()mutable{quickBusy=false;if(epoch!=quickEpoch){if(!quickWrite)refreshQuick();return;}updateWifiFeedback(networks);wifi=std::move(networks);if(!state.has("media")&&quick.has("media"))state["media"]=quick["media"];quick=state;quick["audio"]=quick["output"]["available"];quick["volume"]=quick["output"]["level"];quick["muted"]=quick["output"]["muted"];if(state.has("error"))controlError=wide(state["error"].str());controlClampScroll();paint(controlWindow);if(quickRefreshPending)refreshQuick();});
        });
    }
    void controlWrite(std::string action,int value=0,Json target=Json::Object{},std::wstring passphrase={}){
        if(safe){controlLastRequest=Json::Object{};controlLastRequest["action"]=action;controlLastRequest["value"]=value;controlLastRequest["target"]=target;controlError=L"安全测试模式不修改系统设置";paint(controlWindow);return;}
        ++quickEpoch;
        if(action=="brightness"||action=="volume"||action=="app-volume"){
            if(action=="brightness")quick["brightness"]["level"]=value;
            else if(action=="volume")quick["volume"]=value;
            else for(auto& row:quick["mixer"].items())if(row["id"].str()==target["id"].str()&&row["endpoint"].str()==target["endpoint"].str())row["level"]=value;
            auto pending=std::find_if(pendingControlWrites.begin(),pendingControlWrites.end(),
                [&](const ControlRequest& item){return item.action==action&&item.target["id"].str()==target["id"].str()&&item.target["endpoint"].str()==target["endpoint"].str()&&item.target["display"].str()==target["display"].str();});
            if(pending!=pendingControlWrites.end())pendingControlWrites.erase(pending);
        }
        pendingControlWrites.push_back({std::move(action),value,std::move(target),std::move(passphrase)});
        if(!quickWrite){controlError.clear();startControlWrite();}
        paint(controlWindow);
    }
    void startControlWrite(){
        quickWrite=true;
        auto request=std::move(pendingControlWrites.front());pendingControlWrites.pop_front();
        controlTasks(controlWriteWorker).add([this,action=std::move(request.action),value=request.value,target=std::move(request.target),passphrase=std::move(request.passphrase)]()mutable{
            bool ok=false;std::wstring error;
            try{
                if(action=="brightness")ok=setDisplayBrightness(target,value);
                else if(action=="volume")ok=audioSetSystemVolume(value);
                else if(action=="mute")ok=audioSetMute(value!=0,wide(target["id"].str()));
                else if(action=="app-volume"||action=="app-mute")audioMixer(&target,value,action=="app-mute",&ok);
                else if(action=="output")ok=audioSelect(wide(target["id"].str()));
                else if(action=="bluetooth"){ok=bluetoothSet(value!=0);if(!ok)error=L"Windows 未允许切换蓝牙，请使用蓝牙设置";}
                else if(action=="wifi"){auto e=wifiSet(value!=0);ok=e==ERROR_SUCCESS;if(!ok)error=wide(wifiError(e));}
                else if(action=="join"){auto e=wifiJoin(target,passphrase);ok=e==ERROR_SUCCESS;if(!ok)error=e==ERROR_INVALID_PASSWORD?L"Wi-Fi 密码长度或格式不正确":wide(wifiError(e));}
                else if(action=="connect"||action=="disconnect"){auto e=action=="connect"?wifiConnect(target):wifiDisconnect(target);ok=e==ERROR_SUCCESS;if(!ok)error=wide(wifiError(e));}
                else if(action=="play"||action=="prev"||action=="next")ok=mediaCommand(action,target["app"].str());
            }catch(...){error=L"设备状态已变化，请刷新后重试";}
            SecureZeroMemory(passphrase.data(),passphrase.size()*sizeof(wchar_t));
            post([this,ok,error,action,target=std::move(target)]{
                if(action=="wifi"||action=="join"||action=="connect"||action=="disconnect"){
                    wifiRequestDeadline=0;wifiFeedback.clear();
                }
                if(!ok)controlError=error.empty()?(action=="brightness"?L"显示器未接受亮度设置":action=="volume"?L"声音输出设备暂时不可用":L"操作未完成，请重试"):error;
                else if(action=="join"||action=="connect"||action=="disconnect"){
                    wifiRequestInterface=target["interface"].str();wifiRequestSsid=target["ssidHex"].str();
                    wifiRequestConnecting=action!="disconnect";wifiRequestDeadline=now()+20000;
                    wifiFeedback=(wifiRequestConnecting?L"正在连接 ":L"正在断开 ")+wide(target["name"].str());
                }
                if(!pendingControlWrites.empty()){startControlWrite();return;}
                quickWrite=false;lastQuick=0;refreshQuick();paint(controlWindow);
            });
        });
    }
    void quickChange(std::string kind,int value){if(kind=="mute"){value=!quick["muted"].boolean();}controlWrite(kind,value,quick["output"]);}
    void wifiContext(float x,float y){
        if(controlViewName()!="wifi")return;
        for(auto& hit:controlUi){
            if(!contains(hit.first,x,y)||hit.second.rfind("network:",0)!=0)continue;
            size_t index=std::stoul(hit.second.substr(8));const auto& networks=wifi["networks"].items();if(index>=networks.size())return;
            auto row=networks[index];
            int choice=popup(controlWindow,{{row["connected"].boolean()?L"断开连接":L"连接",1},
                {L"重新输入密码",row["setup"].str()=="wpa2"?2:0},{L"管理已知网络",3},{L"网络属性",4}});
            if(choice==1)connectNetwork(row);
            if(choice==2){row["profile"]="";row["connected"]=false;connectNetwork(row);}
            if(choice==3)controlSettings(L"ms-settings:network-wifisettings");
            if(choice==4)controlSettings(L"ms-settings:network-status");return;
        }
    }
    void connectNetwork(Json network){
        if(network["connected"].boolean()){controlWrite("disconnect",0,network);return;}
        if(!network["connectable"].boolean(true)){controlError=L"此网络当前无法连接，请使用网络设置";paint(controlWindow);return;}
        if(network["profile"].str().empty()){
            auto setup=network["setup"].str();
            if(setup=="open"){controlWrite("join",0,network);return;}
            if(setup=="wpa2"){
                bool before=menu;menu=true;auto password=textPrompt(L"连接 "+wide(network["name"].str())+L" · 输入 Wi-Fi 密码",L"",controlWindow.h,true);menu=before;
                if(!password.empty())controlWrite("join",0,network,std::move(password));return;
            }
            if(safe){controlLastRequest["action"]="network-settings";paint(controlWindow);}else controlSettings(L"ms-availablenetworks:");return;}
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
    void controlClampScroll(){auto page=controlViewName();int count=page=="mixer"?(int)quick["mixer"].items().size():page=="wifi"?(int)wifi["networks"].items().size():page=="bluetooth"?(int)quick["bluetooth"]["devices"].items().size():(int)quick["output"]["devices"].items().size();if(page=="wifi")wifiScroll=std::clamp(wifiScroll,0,std::max(0,count-7));else controlScroll=std::clamp(controlScroll,0,std::max(0,count-(page=="mixer"?5:7)));}
    void controlScrollStep(int step){auto page=controlViewName();if(page=="home")return;if(page=="wifi")wifiScroll+=step;else controlScroll+=step;controlClampScroll();paint(controlWindow);}
    void controlKey(WPARAM key){
        if(key==VK_ESCAPE){if(sliderDrag){sliderDrag=0;sliderValue=-1;ReleaseCapture();paint(controlWindow);}else if(controlViewName()!="home")controlView("home");else ShowWindow(controlWindow.h,SW_HIDE);return;}
        if(key==VK_BACK&&controlViewName()!="home"){controlView("home");return;}if(key==VK_F5){if(controlViewName()=="weather")refreshWeather();else refreshQuick(controlViewName()=="wifi");return;}
        if(key==VK_PRIOR||key==VK_NEXT){controlScrollStep(key==VK_NEXT?7:-7);return;}
    }
    void drawSlider(Surface&s,std::wstring label,wchar_t symbol,D2D1_RECT_F area,int value,bool enabled,D2D1_RECT_F&track){s.fill(area,color(1,1,1,.31f),13);s.symbol(symbol,box(area.left+10,area.top+10,28,28),20,enabled?accent():color(.56f,.65f,.71f));s.text(label,box(area.left+46,area.top+8,area.right-area.left-140,28),12,color(.23f,.39f,.51f),true);s.text(enabled?std::to_wstring(value)+L"%":L"不可调节",box(area.right-95,area.top+8,77,28),11,color(.37f,.52f,.64f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);track=box(area.left+20,area.top+54,area.right-area.left-40,6);s.fill(track,color(.62f,.77f,.87f,.48f),3);if(enabled){float x=track.left+(track.right-track.left)*std::clamp(value,0,100)/100.f;s.fill(D2D1::RectF(track.left,track.top,x,track.bottom),accent(.84f),3);s.fill(box(x-7,track.top-4,14,14),color(1,1,1),7);s.stroke(box(x-7,track.top-4,14,14),accent(.4f),7);}}
    std::vector<std::pair<D2D1_RECT_F,Json>> mixerTracks;
    D2D1_RECT_F mixerDragTrack={};
    bool sliderBegin(float x,float y){
        if(controlViewName()=="mixer")for(auto& hit:mixerTracks){
            auto r=hit.first;r.left-=8;r.right+=8;r.top-=12;r.bottom+=12;
            if(contains(r,x,y)){sliderDrag=3;sliderTarget=hit.second;mixerDragTrack=hit.first;sliderMove(x);return true;}
        }
        if(controlViewName()!="home")return false;for(int i:{1,2}){auto r=i==1?brightnessTrack:volumeTrack;r.left-=8;r.right+=8;r.top-=14;r.bottom+=14;if(contains(r,x,y)&&(i==1?quick["brightness"]["available"].boolean():quick["audio"].boolean())){sliderDrag=i;sliderTarget=i==2?quick["output"]:quick["brightness"];sliderMove(x);return true;}}return false;}
    void sliderMove(float x){if(!sliderDrag)return;auto r=sliderDrag==3?mixerDragTrack:sliderDrag==1?brightnessTrack:volumeTrack;if(r.right<=r.left)return;sliderValue=std::clamp((int)std::lround((x-r.left)/(r.right-r.left)*100),0,100);paint(controlWindow);}
    void sliderEnd(){int kind=sliderDrag,value=sliderValue;sliderDrag=0;sliderValue=-1;if(kind)controlWrite(kind==3?"app-volume":kind==1?"brightness":"volume",value,sliderTarget);}
    void controlButton(Surface&s,D2D1_RECT_F r,const std::wstring&label,const std::string&id,std::function<void()>fn,bool active=false,bool enabled=true){
        s.fill(r,active?accent(.20f):color(1,1,1,.30f),9);s.stroke(r,color(1,1,1,.55f),9);s.text(label,r,11,enabled?(active?accent():color(.23f,.40f,.54f)):color(.48f,.59f,.67f),active,DWRITE_TEXT_ALIGNMENT_CENTER);if(enabled){panelHits[9].emplace_back(r,std::move(fn));controlUi.emplace_back(r,id);}}
    void drawControls(Surface&s){
        float w=s.width(),h=s.height();panelHits[9].clear();controlUi.clear();mixerTracks.clear();auto page=controlViewName();s.glass(box(1,1,w-2,h-2),20,.35f);s.text(page=="mixer"?L"应用音量混合器":page=="wifi"?L"网络与 Wi-Fi":page=="bluetooth"?L"蓝牙":page=="audio"?L"声音输出":page=="weather"?L"天气":L"控制中心",box(23,13,w-72,34),19,color(.14f,.28f,.41f),true);
        auto button=[&](D2D1_RECT_F r,const std::wstring&label,const std::string&id,std::function<void()>f,bool active=false,bool enabled=true){controlButton(s,r,label,id,std::move(f),active,enabled);};
        button(box(w-49,16,28,28),L"×","close",[this]{ShowWindow(controlWindow.h,SW_HIDE);});s.text(quickWrite?L"正在应用调节…":quickBusy?L"正在更新设备状态…":L"声音、显示、连接与天气",box(24,48,w-50,24),10,color(.39f,.54f,.65f));
        if(page!="home"){
            button(box(22,80,67,30),L"‹ 返回","back",[this]{controlView("home");});if(page!="weather")button(box(w-102,80,80,30),L"刷新","refresh",[this,page]{refreshQuick(page=="wifi");},false,!quickBusy&&!quickWrite);
            if(page=="weather"){
                button(box(w-102,80,80,30),L"刷新","refresh",[this]{refreshWeather();},false,!weatherBusy);
                auto card=box(22,125,w-44,265);s.fill(card,color(1,1,1,.30f),15);s.stroke(card,color(1,1,1,.45f),15);
                if(weatherBusy){s.symbol(0xE753,box(42,164,52,52),38,accent());s.text(L"正在获取天气…",box(110,174,w-150,34),16,color(.18f,.34f,.47f),true);s.text(L"网络请求在后台进行，不会阻塞控制中心",box(110,211,w-150,25),10,color(.38f,.53f,.64f));}
                else if(!weather["ok"].boolean()){
                    s.symbol(0xE753,box(42,164,52,52),38,color(.37f,.53f,.64f));s.text(weather["configured"].boolean()?L"暂时无法获取天气":L"还没有设置天气城市",box(110,157,w-150,34),16,color(.18f,.34f,.47f),true);
                    s.paragraph(wide(weather["error"].str("点击下方「设置城市」，输入城市名称即可，例如 上海")),box(110,201,w-150,70),11,color(.38f,.53f,.64f));
                }else{
                    s.symbol(0xE753,box(42,158,58,58),40,accent());s.text(wide(weather["city"].str("天气")),box(113,145,w-155,28),15,color(.18f,.34f,.47f),true);s.text(std::to_wstring((int)std::lround(weather["temperature"].num()))+L"°",box(110,174,120,58),34,accent(),true);s.text(wide(weather["description"].str("天气变化")),box(236,185,w-270,28),14,color(.22f,.38f,.50f),true);
                    s.text(L"体感 "+std::to_wstring((int)std::lround(weather["feelsLike"].num()))+L"°",box(35,273,120,25),11,color(.32f,.48f,.60f));s.text(L"湿度 "+std::to_wstring((int)std::lround(weather["humidity"].num()))+L"%",box(155,273,105,25),11,color(.32f,.48f,.60f));s.text(L"风速 "+std::to_wstring((int)std::lround(weather["wind"].num()))+L" km/h",box(260,273,125,25),11,color(.32f,.48f,.60f));s.text(L"今日 "+std::to_wstring((int)std::lround(weather["low"].num()))+L"° / "+std::to_wstring((int)std::lround(weather["high"].num()))+L"°",box(35,310,w-70,25),11,color(.32f,.48f,.60f));
                }
                button(box(22,h-44,w-44,29),L"设置城市","weather-settings",[this]{configureWeather();});return;
            }
            if(page=="mixer"){
                const auto& list=quick["mixer"].items();
                for(int i=controlScroll;i<(int)list.size()&&i<controlScroll+5;++i){
                    auto row=list[i];float y=122+(i-controlScroll)*84.f;bool muted=row["muted"].boolean();
                    int level=sliderDrag==3&&sliderTarget["id"].str()==row["id"].str()?sliderValue:(int)row["level"].num();
                    D2D1_RECT_F track;drawSlider(s,wide(row["name"].str()),muted?0xE74F:0xE767,box(22,y,w-44,74),level,true,track);
                    mixerTracks.emplace_back(track,row);auto mute=box(25,y+5,38,36);
                    panelHits[9].emplace_back(mute,[this,row,muted]{controlWrite("app-mute",!muted,row);});
                    controlUi.emplace_back(mute,"app-mute:"+std::to_string(i));
                }
                if(list.empty())s.text(quickBusy?L"正在读取音频会话…":L"当前没有应用音频会话",box(24,154,w-48,32),12);
                if(list.size()>5){button(box(22,h-110,70,28),L"上一页","list-prev",[this]{controlScrollStep(-5);});button(box(98,h-110,70,28),L"下一页","list-next",[this]{controlScrollStep(5);});}
                s.text(controlError,box(24,h-80,w-48,29),10,accent());
                button(box(22,h-44,w-44,29),L"Windows 音量混合器","system-mixer",[this]{controlSettings(L"ms-settings:apps-volume");});return;
            }
            if(page=="audio")button(box(100,80,136,30),L"应用音量混合器","mixer",[this]{controlView("mixer");});
            bool isWifi=page=="wifi",isBluetooth=page=="bluetooth";auto state=isWifi?wifi:quick[isBluetooth?"bluetooth":"output"];
            if(isWifi||isBluetooth){bool can=state["available"].boolean()&&state["controllable"].boolean();button(box(100,80,95,30),state["on"].boolean()?L"已开启":L"已关闭",isWifi?"wifi-toggle":"bluetooth-toggle",[this,isWifi,state]{controlWrite(isWifi?"wifi":"bluetooth",!state["on"].boolean());},state["on"].boolean(),can&&!quickWrite);}
            if(isBluetooth)button(box(203,80,91,30),L"添加设备","pair-device",[this]{
                if(safe){controlLastRequest["action"]="pair-device";return;}
                wchar_t sys[MAX_PATH];GetSystemDirectoryW(sys,MAX_PATH);
                try{launch((fs::path(sys)/L"DevicePairingWizard.exe").wstring());}catch(...){controlSettings(L"ms-settings:bluetooth");}
            },false,state["on"].boolean());
            if(isWifi)button(box(203,80,91,30),L"网络设置","network-settings",[this]{controlSettings(L"ms-settings:network-status");});
            auto&list=state[page=="audio"?"devices":isWifi?"networks":"devices"].items();int offset=isWifi?wifiScroll:controlScroll;int visible=0;
            for(int i=offset;i<(int)list.size()&&visible<7;++i,++visible){auto row=list[i];float y=124+visible*57.f;auto r=box(22,y,w-44,51);bool selected=isWifi?row["connected"].boolean():page=="audio"&&row["selected"].boolean();s.fill(r,selected?accent(.18f):color(1,1,1,.28f),10);s.symbol(isWifi?0xE701:isBluetooth?0xE702:0xE767,box(29,y+9,29,30),19,accent());s.text(wide(row["name"].str()),box(68,y+3,w-140,25),12,color(.19f,.35f,.48f),selected);
                std::wstring desc=isWifi?(selected?L"已连接 · 点击断开":!row["connectable"].boolean(true)?L"当前不可连接":row["profile"].str().empty()?(row["setup"].str()=="wpa2"?L"点击输入密码并连接":row["setup"].str()=="open"?L"开放网络 · 点击连接":L"在 Windows 中连接"):L"已保存 · 点击连接"):isBluetooth?(row["connected"].boolean()?L"已连接 · 管理设备":L"已配对 · 管理设备"):selected?L"当前默认输出":L"点击设为默认输出";
                if(isWifi&&row["secure"].boolean())desc+=L" · 安全";s.text(desc,box(68,y+28,w-112,18),9,color(.37f,.52f,.65f));if(isWifi)s.text(std::to_wstring((int)row["signal"].num())+L"%",box(w-77,y+4,40,23),10,accent(),false,DWRITE_TEXT_ALIGNMENT_TRAILING);
                if(!quickWrite){panelHits[9].emplace_back(r,[this,row,isWifi,isBluetooth]{if(isWifi)connectNetwork(row);else if(isBluetooth)controlSettings(L"ms-settings:bluetooth");else if(!row["selected"].boolean())controlWrite("output",0,row);});controlUi.emplace_back(r,(isWifi?"network:":isBluetooth?"bluetooth-device:":"output:")+std::to_string(i));}
            }
            if(list.empty()){auto text=quickBusy?L"正在读取设备…":!state["available"].boolean()?wide(state["error"].str("没有可用设备")):(isWifi||isBluetooth)&&!state["on"].boolean()?L"开关已关闭":isBluetooth?L"没有已配对设备，可在蓝牙设置中添加":L"没有找到可用项目";s.paragraph(text,box(29,143,w-58,100),12,color(.34f,.50f,.63f));}
            if((int)list.size()>7){button(box(22,h-114,68,27),L"上一页","list-prev",[this]{controlScrollStep(-7);});button(box(98,h-114,68,27),L"下一页","list-next",[this]{controlScrollStep(7);});s.text(std::to_wstring(offset+1)+L"–"+std::to_wstring(std::min(offset+7,(int)list.size()))+L" / "+std::to_wstring(list.size()),box(181,h-114,w-203,27),10,color(.35f,.51f,.64f),false,DWRITE_TEXT_ALIGNMENT_TRAILING);}
            auto error=!controlError.empty()?controlError:isWifi&&!wifiFeedback.empty()?wifiFeedback:wide(state["error"].str());s.paragraph(error,box(24,h-81,w-48,31),10,accent());button(box(22,h-44,w-44,29),isWifi?L"网络与 Internet 设置":isBluetooth?L"蓝牙与设备设置":L"声音设置","system-settings",[this,page]{controlSettings(page=="wifi"?L"ms-settings:network-wifi":page=="bluetooth"?L"ms-settings:bluetooth":L"ms-settings:sound");});return;
        }
        auto currentTime=now();auto awakeMinutes=awakeUntil>currentTime?(awakeUntil-currentTime+59999)/60000:0;float half=(w-54)/2;auto tile=[&](float x,float y,const std::wstring&name,const std::wstring&status,wchar_t glyph,bool on,const std::string&id,std::function<void()>fn){auto r=box(x,y,half,70);s.fill(r,on?accent(.18f):color(1,1,1,.30f),13);s.symbol(glyph,box(x+11,y+9,26,28),21,on?accent():color(.34f,.51f,.64f));s.text(name,box(x+46,y+8,half-55,25),12,color(.19f,.34f,.47f),true);s.text(status,box(x+13,y+42,half-26,22),10,color(.34f,.50f,.63f));panelHits[9].emplace_back(r,std::move(fn));controlUi.emplace_back(r,id);};
        auto bt=quick["bluetooth"];tile(22,83,L"Wi-Fi",!wifi["available"].boolean()?L"不可用":!wifi["name"].str().empty()?wide(wifi["name"].str()):wifi["on"].boolean()?L"未连接":L"已关闭",0xE701,wifi["on"].boolean(),"wifi",[this]{controlView("wifi");});tile((w+10)/2,83,L"蓝牙",!bt["available"].boolean()?L"不可用":bt["on"].boolean()?L"已开启":L"已关闭",0xE702,bt["on"].boolean(),"bluetooth",[this]{controlView("bluetooth");});
        tile(22,162,L"消息提醒",flag("notificationsEnabled")?L"右上角通知已开启":L"暂停本应用的新提醒",0xE7F4,flag("notificationsEnabled"),"notices",[this]{toggleControlNotices();});tile((w+10)/2,162,L"保持唤醒",awakeUntil?L"剩余 "+std::to_wstring(awakeMinutes)+L" 分钟":L"15 / 30 / 60 分钟",0xE708,awakeUntil!=0,"awake",[this]{controlAwake();});
        int bright=sliderDrag==1?sliderValue:(int)quick["brightness"]["level"].num(),audio=sliderDrag==2?sliderValue:(int)quick["volume"].num();drawSlider(s,L"亮度",0xE706,box(22,244,w-44,78),bright,quick["brightness"]["available"].boolean(),brightnessTrack);drawSlider(s,quick["muted"].boolean()?L"声音 · 已静音":L"声音",quick["muted"].boolean()?0xE74F:0xE767,box(22,332,w-44,78),audio,quick["audio"].boolean(),volumeTrack);
        if(quick["audio"].boolean()&&!quickWrite){auto mute=box(27,340,36,35);panelHits[9].emplace_back(mute,[this]{quickChange("mute",0);});controlUi.emplace_back(mute,"mute");}button(box(22,418,w-44,29),wide(quick["output"]["name"].str("选择声音输出设备"))+L"  ›","audio",[this]{controlView("audio");});
        auto media=quick["media"];s.fill(box(22,458,w-44,92),color(1,1,1,.30f),13);s.text(wide(media["title"].str(media["available"].boolean()?"正在播放":"暂无正在播放的媒体")),box(36,466,w-72,25),12,color(.20f,.35f,.49f),true);s.text(wide(media["artist"].str()),box(36,490,w-72,19),10,color(.36f,.52f,.65f));
        for(int i=0;i<3;++i){const char*ids[]={"prev","play","next"};const wchar_t*labels[]={L"上一首",media["playing"].boolean()?L"暂停":L"播放",L"下一首"};std::string command=ids[i];button(box(36+i*(w-68)/3,514,(w-84)/3,27),labels[i],"media-"+command,[this,command,media]{controlWrite(command,0,media);},false,media["available"].boolean()&&media[command].boolean()&&!quickWrite);}
        auto power=quick["power"];std::wstring status=!power["available"].boolean()?L"电源状态不可用":power["battery"].boolean()?(power["percent"].num(-1)>=0?std::to_wstring((int)power["percent"].num())+L"%  ":L"")+(power["charging"].boolean()?L"正在充电":power["ac"].boolean()?L"已接通电源":L"使用电池"):L"已接通电源";s.text(status,box(24,559,w-140,25),10,color(.33f,.49f,.61f));button(box(w-115,557,93,27),L"电源设置","power",[this]{controlSettings(L"ms-settings:powersleep");});
        button(box(22,588,w-44,24),L"天气 · "+weatherSummary()+L"  ›","weather",[this]{controlView("weather");});button(box(22,h-34,(w-54)/2,24),L"显示设置","display",[this]{controlSettings(L"ms-settings:display");});button(box((w+10)/2,h-34,(w-54)/2,24),L"声音设置","sound",[this]{controlSettings(L"ms-settings:sound");});
    }
    void loadControlFixture(){if(!safe)return;auto f=Json::parse(readFile(data/L"tmp"/L"native-controls-fixture.json"));controlFixture=true;++quickEpoch;quick=f["quick"];wifi=f["wifi"];quick["audio"]=quick["output"]["available"];quick["volume"]=quick["output"]["level"];quick["muted"]=quick["output"]["muted"];quickRefreshPending=quickScanPending=false;controlError.clear();controlPage="home";controlWifi=false;controlClampScroll();paint(controlWindow);}
    void dumpControls(Json&j){j["controlPage"]=controlViewName();j["quickWrite"]=quickWrite;j["controlWorker"]=controlWorker!=nullptr;j["controlError"]=utf8(controlError);j["wifiScroll"]=wifiScroll;j["controlScroll"]=controlScroll;j["awakeUntil"]=(long long)awakeUntil;j["weather"]=weather;j["weatherBusy"]=weatherBusy;j["weatherLocation"]=settings["weatherLocation"];if(!safe)return;j["controlRequest"]=controlLastRequest;Json list=Json::Array{};for(auto&hit:controlUi){Json v=Json::Object{};v["id"]=hit.second;v["x"]=(int)((hit.first.left+hit.first.right)/2*controlWindow.scale);v["y"]=(int)((hit.first.top+hit.first.bottom)/2*controlWindow.scale);list.items().push_back(v);}j["controlUi"]=std::move(list);Json sliders=Json::Object{};for(int i=1;i<=2;++i){auto r=i==1?brightnessTrack:volumeTrack;Json v=Json::Object{};v["left"]=(int)(r.left*controlWindow.scale);v["right"]=(int)(r.right*controlWindow.scale);v["y"]=(int)((r.top+r.bottom)/2*controlWindow.scale);sliders[i==1?"brightness":"volume"]=v;}j["controlSliders"]=sliders;}
