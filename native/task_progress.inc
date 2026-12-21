    struct WindowProgress {DWORD pid=0;std::wstring exe;unsigned state=0,value=0;};
    struct DockProgress {unsigned state=0;float fraction=0;int windows=0;};
    std::map<HWND,WindowProgress> taskProgress;bool taskProgressBusy=false;uint64_t lastTaskProgress=0,progressFrameAt=0,taskProgressEpoch=0;long long taskProgressVersion=-1;
    void clearTaskProgress(){++taskProgressEpoch;taskProgressVersion=-1;lastTaskProgress=0;if(!taskProgress.empty()){taskProgress.clear();paintShells();}}
    void acceptTaskProgress(const Json&data){
        if(!data["ok"].boolean())return;
        if(!data["running"].boolean()){if(!taskProgress.empty()){taskProgress.clear();paintShells();}taskProgressVersion=-1;return;}
        if(!data["changed"].boolean())return;
        std::map<HWND,WindowProgress> next;
        for(auto&e:data["items"].items()){
            if(next.size()>=256)break;HWND h=(HWND)(intptr_t)e["hwnd"].num();DWORD pid=0;GetWindowThreadProcessId(h,&pid);
            unsigned state=(unsigned)e["state"].num();double value=e["value"].num();
            if(!h||!pid||pid!=(DWORD)e["pid"].num()||!IsWindow(h)||value<0||value>65534||(state!=1&&state!=2&&state!=4&&state!=8))continue;
            auto exe=wide(e["exe"].str());if(exe.empty())continue;next[h]=WindowProgress{pid,exe,state,(unsigned)value};
        }
        taskProgress=std::move(next);taskProgressVersion=(long long)data["version"].num();paintShells();
    }
    DockProgress dockProgress(const DockItem&item){
        DockProgress out;if(!flag("dockTaskProgress",true))return out;float total=0;int known=0;
        auto rank=[](unsigned state){return state==4?4:state==8?3:state==1?2:state==2?1:0;};
        for(auto&t:item.windows){auto it=taskProgress.find(t.h);if(it==taskProgress.end())continue;auto&p=it->second;DWORD pid=0;GetWindowThreadProcessId(t.h,&pid);if(pid!=p.pid||pathKey(t.exe)!=pathKey(p.exe))continue;
            ++out.windows;if(rank(p.state)>rank(out.state))out.state=p.state;
            if(p.state!=1){total+=p.value>=65534?1.f:p.value?std::clamp((p.value-1)/65532.f,0.f,1.f):0.f;++known;}
        }
        out.fraction=known?total/known:0;return out;
    }
    static const char* progressStateName(unsigned state){return state==4?"error":state==8?"paused":state==2?"normal":state==1?"indeterminate":"none";}
    void writeDockProgress(Json&j,const DockItem&item){auto p=dockProgress(item);j["progressState"]=progressStateName(p.state);j["progressValue"]=p.fraction;j["progressWindows"]=p.windows;}
    std::wstring progressLabel(const DockItem&item){auto p=dockProgress(item);if(!p.state)return {};std::wstring label=p.state==4?L" · 任务出错":p.state==8?L" · 已暂停":p.state==1?L" · 正在处理":L" · "+std::to_wstring((int)std::lround(p.fraction*100))+L"%";if(p.windows>1)label+=L"（"+std::to_wstring(p.windows)+L" 个窗口）";return label;}
    void drawDockProgress(Surface&s,const DockItem&item,D2D1_RECT_F iconRect){
        auto p=dockProgress(item);if(!p.state)return;
        float width=std::max(12.f,iconRect.right-iconRect.left-8),height=5;auto r=box((iconRect.left+iconRect.right-width)/2,iconRect.bottom-6,width,height);
        s.fill(box(r.left-1,r.top-1,width+2,height+2),color(1,1,1,.88f),4);s.fill(r,color(.16f,.32f,.43f,.24f),3);
        auto tint=p.state==4?color(.94f,.25f,.28f):p.state==8?color(.95f,.64f,.16f):accent();
        if(p.state==1){float segment=width*.28f,x=(width-segment)*(.5f+.5f*std::sin((float)(now()%1800)/1800.f*6.2831853f));s.fill(box(r.left+x,r.top,segment,height),tint,3);}
        else if(p.fraction>0)s.fill(box(r.left,r.top,width*p.fraction,height),tint,3);
    }
    bool taskProgressAnimating()const{for(auto&kv:taskProgress)if(kv.second.state==1)return true;return false;}
    void taskProgressTick(uint64_t n){
        if(!flag("dockTaskProgress",true)||settings["trayPanel"].str("host")!="host"||!flag("dockReplaceTaskbar")){if(!taskProgress.empty())clearTaskProgress();return;}
        if(!safe&&initialized&&!taskProgressBusy&&n-lastTaskProgress>=750){
            taskProgressBusy=true;lastTaskProgress=n;auto epoch=taskProgressEpoch;auto version=taskProgressVersion;
            helper(L"task-progress list "+std::to_wstring(version),[this,epoch](std::string raw){taskProgressBusy=false;if(epoch==taskProgressEpoch)acceptTaskProgress(parseOr(raw));});
        }
        if(n-progressFrameAt<90)return;progressFrameAt=n;
        for(auto*d:shellDisplays())if(d->reveal>.01f&&IsWindowVisible(d->dock.h)){DisplayScope scope(*this,d);if(std::any_of(d->items.begin(),d->items.end(),[this](const DockItem&i){return dockProgress(i).state==1;}))paint(d->dock);}
    }
