// Topbar corner actions (clickable top-left / top-right corners).
// Right-click a corner to choose its action; choices persist in settings.

void runCornerAction(const std::string& action){
    if(action=="launcher")showPanel();
    else if(action=="desktop")showDesktop();
    else if(action=="overview")showOverview();
    else if(action=="controls")controls();
    else if(action=="wifi")controlPageFromBar("wifi");
    else if(action=="bluetooth")controlPageFromBar("bluetooth");
    else if(action=="settings")showOptions();
}
void cornerMenu(bool left){
    std::string key=left?"cornerLeftAction":"cornerRightAction";
    std::string current=settings[key].str(left?"launcher":"desktop");
    std::vector<std::pair<std::wstring,int>> rows={
        {L"打开桌面仓库 / 搜索",1},{L"显示桌面",2},{L"窗口总览",3},{L"控制中心",4},
        {L"Wi-Fi 浮层",5},{L"蓝牙浮层",6},{L"设置",7},{L"无动作",8}
    };
    int id=popup(screen().top,rows);if(!id)return;
    const char* values[]={"none","launcher","desktop","overview","controls","wifi","bluetooth","settings"};
    // id 1..8 maps to launcher,desktop,overview,controls,wifi,bluetooth,settings,none
    static const char* map[]={"","launcher","desktop","overview","controls","wifi","bluetooth","settings","none"};
    settings[key]=map[id];save();log(std::string("corner action ")+(left?"left":"right")+"="+map[id]);
}
