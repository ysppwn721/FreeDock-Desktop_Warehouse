#include "render.h"
#include "dock_artwork.h"
#include "custom_icon.h"
#include "window_capture.h"
#include "genie_renderer.h"
#include <commctrl.h>
#include "text_prompt.h"
#include "weather_location.h"
#include <commoncontrols.h>
#include <windowsx.h>
#include <psapi.h>
#include <tlhelp32.h>
#include <appmodel.h>
#include <mmsystem.h>
#include <winhttp.h>
#include <wtsapi32.h>
#include <commdlg.h>
#include <sstream>
#pragma comment(lib,"comdlg32.lib")
#pragma comment(lib,"wtsapi32.lib")
#include <set>
#include <cassert>
#include <atomic>
#include "system_controls.h"
#include "display_brightness.h"
#include "input_indicator.h"
#include "animation_geometry.h"
#include "shell_taskbar.h"
#include "app_catalog.h"
#include "notification_center.h"
#include "metadata_cache.h"
#include "clipboard_history.h"
#include "resource_monitor.h"
#include <winsock2.h>
#include <ws2ipdef.h>
#include <iphlpapi.h>
#include <netioapi.h>
#pragma comment(lib,"iphlpapi.lib")
#include "inline_commands.h"
#include "smart_launcher.h"
#include "launcher_modules.h"
#include "jump_list.h"
#include "world_clock.h"
#include "local_extensions.h"
#include "plugin_engine.h"
#include "organize_engine.h"
#include <powrprof.h>
#pragma comment(lib,"powrprof.lib")
#include "launchpad_layout.h"
#include <shobjidl.h>
#include <shlguid.h>
#pragma comment(lib,"shell32.lib")

constexpr UINT WM_DONE=WM_APP+1,WM_EVENT=WM_APP+2,WM_TRAY=WM_APP+3,WM_ACTION=WM_APP+4;
constexpr UINT WM_INSPECT=WM_APP+40;
constexpr UINT WM_TASKBAR_SHOW=WM_APP+60;
constexpr UINT WM_TOAST=WM_APP+61;
constexpr char DESKTOP_VAULT_VERSION[]="2.3.0";
constexpr WPARAM PBT_APMSUSPEND_VALUE=4,PBT_APMRESUMESUSPEND_VALUE=7,PBT_APMRESUMECRITICAL_VALUE=6,PBT_APMRESUMEAUTOMATIC_VALUE=18;
struct App;
struct ShellDisplay;
struct Window {App*app;int kind;HWND h=nullptr;std::unique_ptr<Surface> surface;float scale=1;int glassBackend=0;ShellDisplay* display=nullptr;};
struct Task {HWND h=nullptr;std::wstring title,exe,appId;RECT rect={};DWORD pid=0;bool minimized=false,active=false,zoomed=false;};
struct DockItem {std::wstring path,name;Target target;std::vector<Task> windows;bool pinned=false;D2D1_RECT_F hit={};};
struct ShellDisplay {
    Window dock,top;std::wstring key;HMONITOR handle=nullptr;MONITORINFO monitor={sizeof(MONITORINFO)};
    std::vector<DockItem> items;int hover=-1,drag=-1,taskbarPos=0;bool dragging=false,recycleHovered=false,dragPanelHovered=false;float dragMix=0,dragX=0,dragY=0;
    std::wstring pressedPath;
    uint64_t pressStarted=0;
    RECT dockRegionRect={-1,-1,-1,-1},dockLabelRect={};
    D2D1_RECT_F dockStartHit={},dockPanelHit={},dockRecycleHit={},dockLaunchpadHit={},dockTrayHit={},dockDesktopHit={},dockWeatherHit={};
    float reveal=1,revealTarget=1,hoverMix=0;bool dockShown=true,topShown=true,fullscreen=false;
    uint64_t dockRaisedAt=0,edgeAt=0,lastDockOver=0,tapRevealUntil=0,hoverAt=0;HWND lastActive=nullptr;bool fixture=false;float fixtureScale=1;
    explicit ShellDisplay(App*a):dock{a,0},top{a,1}{dock.display=top.display=this;}
};
struct OverviewTile {int index=0;HTHUMBNAIL thumbnail=nullptr;D2D1_RECT_F card={},image={};};
struct Notice {bool badgeSeen=false;int unreadCount=-1,pendingCount=1;uint64_t seq=0,at=0;std::wstring app,title,body,exe,key,source;HWND owner=nullptr;DWORD pid=0;D2D1_RECT_F row={},dismiss={};bool fromToast=false;uint32_t toastId=0;std::wstring appId;bool cardDismissed=false;};
struct Animation {bool active=false,restore=false,waiting=false,ownPanel=false,closing=false,transitionChanged=false;HWND target=nullptr,foreground=nullptr;GenieDirection direction=GenieDirection::Down;DWORD targetPid=0;RECT source={},destination={},bounds={};uint64_t started=0,readyAt=0;BOOL oldTransition=FALSE;int frames=0;int handoffAttempts=0;bool handoffTried=false;};
struct GridHit {int index;D2D1_RECT_F rect;};
static App*instance=nullptr;
static LRESULT CALLBACK procedure(HWND,UINT,WPARAM,LPARAM);
static void CALLBACK winEvent(HWINEVENTHOOK,DWORD,HWND,LONG,LONG,DWORD,DWORD);
static void CALLBACK taskbarShowEvent(HWINEVENTHOOK,DWORD,HWND,LONG,LONG,DWORD,DWORD);
static bool contains(D2D1_RECT_F r,float x,float y){return x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom;}
static void launch(const std::wstring&p,const std::wstring&args=L""){auto result=(INT_PTR)ShellExecuteW(nullptr,L"open",p.c_str(),args.empty()?nullptr:args.c_str(),nullptr,SW_SHOWNORMAL);if(result<=32)throw std::runtime_error("Cannot open "+utf8(p));}
static void chord(WORD key,bool ctrl=false,bool win=false,bool shift=false){std::vector<INPUT> q;auto add=[&](WORD k,bool up=false){INPUT i={};i.type=INPUT_KEYBOARD;i.ki.wVk=k;i.ki.dwFlags=up?KEYEVENTF_KEYUP:0;q.push_back(i);};if(ctrl)add(VK_CONTROL);if(win)add(VK_LWIN);if(shift)add(VK_SHIFT);add(key);add(key,true);if(shift)add(VK_SHIFT,true);if(win)add(VK_LWIN,true);if(ctrl)add(VK_CONTROL,true);SendInput((UINT)q.size(),q.data(),sizeof(INPUT));}
static bool appWindow(HWND h){wchar_t c[100]={};GetClassNameW(h,c,100);return std::wstring(c)==L"DesktopVault.Native";}
static std::atomic<uint64_t> g_taskEnumCalls{0},g_taskEnumPidChecks{0},g_taskEnumPidCacheHits{0};
struct TaskPidCacheEntry {FILETIME created={};std::wstring exe,appId;uint64_t lastUsed=0;};
static std::map<DWORD,TaskPidCacheEntry> g_taskPidCache; // worker-thread owned
static std::vector<Task> listTasks(bool currentDesktopOnly=true){
    ++g_taskEnumCalls;
    std::vector<Task> out;ComPtr<IVirtualDesktopManager> desktops;if(currentDesktopOnly)CoCreateInstance(CLSID_VirtualDesktopManager,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&desktops));
    struct EnumCtx{std::vector<Task>*out;IVirtualDesktopManager*dm;std::map<DWORD,TaskPidCacheEntry*> seen;};EnumCtx ctx{&out,desktops.Get()};
    EnumWindows([](HWND h,LPARAM lp)->BOOL{
        auto&ctx=*(EnumCtx*)lp;auto&out=*ctx.out;IVirtualDesktopManager*dm=ctx.dm;
        LONG ex=GetWindowLongW(h,GWL_EXSTYLE);if(!IsWindowVisible(h)&&!IsIconic(h)||ex&(WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE)||appWindow(h))return TRUE;
        if(GetWindow(h,GW_OWNER)&&!(ex&WS_EX_APPWINDOW))return TRUE;
        BOOL cloaked=FALSE;DwmGetWindowAttribute(h,DWMWA_CLOAKED,&cloaked,sizeof(cloaked));if(cloaked)return TRUE;
        if(dm){BOOL on=FALSE;if(SUCCEEDED(dm->IsWindowOnCurrentVirtualDesktop(h,&on))&&!on)return TRUE;}
        Task t;t.h=h;t.title=titleOf(h);if(t.title.empty()||t.title==L"Program Manager")return TRUE;
        DWORD pid=0;if(!GetWindowThreadProcessId(h,&pid))return TRUE;
        // Resolve executable and AUMID at most once per PID per enumeration. A
        // cached entry is reused only after its process creation FILETIME matches,
        // so PID reuse cannot attach the wrong icon/identity to a new process.
        TaskPidCacheEntry*info=nullptr;auto seen=ctx.seen.find(pid);
        if(seen!=ctx.seen.end())info=seen->second;
        else{
            ++g_taskEnumPidChecks;
            HANDLE p=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);
            if(!p)return TRUE;
            FILETIME created={},exitTime={},kernel={},user={};
            if(!GetProcessTimes(p,&created,&exitTime,&kernel,&user)){CloseHandle(p);return TRUE;}
            auto cached=g_taskPidCache.find(pid);
            bool sameCreation=cached!=g_taskPidCache.end()&&cached->second.created.dwLowDateTime==created.dwLowDateTime&&cached->second.created.dwHighDateTime==created.dwHighDateTime;
            if(sameCreation){cached->second.lastUsed=GetTickCount64();info=&cached->second;++g_taskEnumPidCacheHits;}
            else{
                TaskPidCacheEntry entry;entry.created=created;entry.lastUsed=GetTickCount64();
                wchar_t image[32768]={};DWORD imageLen=32768;
                if(QueryFullProcessImageNameW(p,0,image,&imageLen)&&imageLen)entry.exe.assign(image);
                UINT32 idLen=0;GetApplicationUserModelId(p,&idLen,nullptr);
                if(idLen>0&&idLen<32768){std::wstring id(idLen,0);if(GetApplicationUserModelId(p,&idLen,&id[0])==ERROR_SUCCESS){id.resize(idLen?idLen-1:0);entry.appId=id;}}
                CloseHandle(p);
                auto inserted=g_taskPidCache.insert_or_assign(pid,std::move(entry));info=&inserted.first->second;
            }
            if(sameCreation)CloseHandle(p);
            ctx.seen[pid]=info;
        }
        if(!info)return TRUE;
        t.exe=info->exe;t.appId=info->appId;t.pid=pid;
        if(t.exe.empty()||lower(fs::path(t.exe).filename().wstring())==L"dwm.exe")return TRUE;
        t.active=GetForegroundWindow()==h;t.minimized=IsIconic(h)!=FALSE;t.zoomed=IsZoomed(h)!=FALSE;GetWindowRect(h,&t.rect);
        out.push_back(std::move(t));return TRUE;
    },(LPARAM)&ctx);
    if(g_taskPidCache.size()>96){
        uint64_t tick=GetTickCount64(),cutoff=tick>30000?tick-30000:0;
        for(auto it=g_taskPidCache.begin();it!=g_taskPidCache.end();)if(it->second.lastUsed<cutoff)it=g_taskPidCache.erase(it);else ++it;
        while(g_taskPidCache.size()>256){auto oldest=g_taskPidCache.begin();for(auto it=g_taskPidCache.begin();it!=g_taskPidCache.end();++it)if(it->second.lastUsed<oldest->second.lastUsed)oldest=it;g_taskPidCache.erase(oldest);}
    }
    return out;
}

struct App {
    fs::path root,data;Json settings;Graphics graphics;
    ShellDisplay primary{this};std::vector<std::unique_ptr<ShellDisplay>> displays;ShellDisplay* currentDisplay=&primary;
    ShellDisplay& screen(){return *currentDisplay;}const ShellDisplay& screen()const{return *currentDisplay;}
    struct DisplayScope {App&a;ShellDisplay* previous;DisplayScope(App&a,ShellDisplay*d):a(a),previous(a.currentDisplay){if(d)a.currentDisplay=d;}~DisplayScope(){a.currentDisplay=&a.primary;if(previous==&a.primary)return;for(auto&d:a.displays)if(d.get()==previous){a.currentDisplay=previous;break;}}};
    Window panel{this,2},flight{this,3},stack{this,4},options{this,5},preview{this,6},notifications{this,7},calendarWindow{this,8},controlWindow{this,9},trayWindow{this,10},overview{this,11},resourcesWindow{this,12},clipboardWindow{this,13},notificationCenterWindow{this,14},shelfWindow{this,15};std::vector<std::wstring> shelfItems;int shelfPage=0;
    Child bridge;WindowCapture windowCapture;Worker worker,captureWorker{COINIT_MULTITHREADED};std::unique_ptr<Worker> controlWorker, controlWriteWorker, weatherWorker;std::unique_ptr<GenieRenderer> genie;bool captureBusy=false,captureDeviceHeld=false,captureTrimPending=false;int capturesQueued=0;HWND pendingMinimize=nullptr;DWORD pendingMinimizePid=0;uint64_t minimizeRequest=0;uint64_t windowCaptures=0;HANDLE animationTimer=nullptr,stopFrames=nullptr;std::thread frameThread;std::atomic<bool> framePosted{false};std::atomic<bool> quitting{false};bool safe=false,polling=false,menu=false,initialized=false;bool taskRefreshScheduled=false,tasksDirty=false;uint64_t taskRefreshAt=0,lastTaskRefresh=0,lastAnimationClockAt=0;bool ignoreDoubleRelease=false;HWND focusFallbackHwnd=nullptr;uint64_t focusFallbackAt=0;
    bool remoteMode=false,sessionRegistered=false;int remoteFixture=-1;uint64_t injectedInputUntil=0,lastRemoteCheck=0,desktopRequests=0;std::string desktopMethod;
    std::vector<Task> tasks;std::map<std::wstring,Target> targets;std::map<std::wstring,std::wstring> targetNames;
    std::set<std::wstring> activatingApps;
    std::vector<Notice> notices;std::vector<std::pair<D2D1_RECT_F,std::function<void()>>> notificationHits;std::wstring monthLabel;int calendarMonth=0,calendarYear=0;int notificationScroll=0;int notificationCenterScroll=0;bool noticeBusy=false;Json notificationMonitor=Json::Object{};uint64_t notificationReceived=0,notificationErrors=0;
    bool toastPollBusy=false,toastSeeded=false,toastEnabled=false,toastWatcherActive=false,toastPollNow=false,toastDisplayDirty=false;int toastAccess=-1;std::string toastError;uint64_t toastNewest=0,lastToastPollAt=0,toastReadErrors=0;std::map<uint32_t,std::pair<uint64_t,uint64_t>> toastSeen;std::unique_ptr<Worker> toastWorker;
    std::vector<Entry> catalog,visible,folderEntries;std::wstring section=L"全部",query,stackRoot,stackPath;
    std::vector<InstalledApp> applications;std::vector<int> appVisible;bool launchpad=false,appsBusy=false,appsLoaded=false;uint64_t appsScannedAt=0;std::wstring appSection=L"all";uint64_t appScanStamp=0;int appPage=0,appPageSize=40,appCols=8,appSelected=-1,appScanMs=0;D2D1_RECT_F appFirstHit={};
    LaunchpadLayout appLayout;std::map<std::wstring,int> appIndices;std::wstring appFolder;
    std::wstring appDragKey,appDragFolder,appDropKey;bool appDragging=false,appDropMerge=false,appIgnoreRelease=false,appDragDirty=false;float appDragX=0,appDragY=0,appPointerX=0,appPointerY=0;uint64_t appDropAt=0,appEdgeAt=0;int appEdge=0;
    int panelScroll=0,stackPage=0,stackPageSize=48,selected=-1,stackSelected=-1;
    DockArtwork dockArtwork;ComPtr<ID2D1Bitmap> recycleEmptyIcon,recycleFullIcon;ComPtr<ID2D1Bitmap> wallpaper;std::map<std::wstring,ComPtr<ID2D1Bitmap>> icons;std::map<std::wstring,ComPtr<ID2D1Bitmap>> iconShared;std::map<std::wstring,std::wstring> iconBitmapKeys;std::set<std::wstring> iconPending;uint64_t iconRequests=0,iconEvictions=0,iconUseClock=0,iconBitmapBytes=0,iconSharedEvictions=0,iconReuseHits=0,iconPaintAt=0;bool iconPaintPending=false;std::map<std::wstring,uint64_t> iconRetryAt,iconLastUsed;
        std::deque<Screenshot> snapshots;Screenshot warmShot;Animation animation;uint64_t lastCaptureAttempt=0;uint64_t lastWarmAttempt=0;uint64_t warmCaptures=0,warmCaptureFailures=0;uint64_t lastSnapshotRecapture=0;uint64_t lastSnapshotEvictLog=0;uint64_t snapshotRecaptures=0;uint64_t snapshotEvictions=0;std::map<HWND,uint64_t> snapshotRetryAt;std::map<HWND,int> snapshotRetryCount;
    HWND pendingRestore=nullptr,pendingRestoreForeground=nullptr;DWORD pendingRestorePid=0;uint64_t pendingRestoreAt=0,restoreRequest=0;
    struct LaunchProcess {HANDLE process;DWORD pid;uint64_t started,nextCheck;HWND foreground;bool animate;};
    std::vector<LaunchProcess> launchProcesses;
    HWND captureBackoffWindow=nullptr;HRESULT captureBackoffCode=S_OK;uint64_t captureBackoffUntil=0,lastCaptureFailureLog=0;int captureBackoffFailures=0;
    std::atomic<uint64_t> captureEpoch{0};uint64_t recoveryAt=0,recoveryStarted=0,recoveryWaitingSince=0,recoverySerial=0,wakeGeneration=0;bool recoveryPending=false,recoveryInProgress=false,systemSuspended=false,recoveryGraphics=false,placingAnchors=false,forceGraphicsReset=false;int recoveryCount=0,graphicsResets=0,systemSyncs=0;
    std::map<int,std::vector<GridHit>> gridHits;std::map<std::pair<int,int>,float> gridZoom;bool gridAnimating=false;
    int trayDirectIcons=0;Json quick=Json::Object{},wifi=Json::Object{},weather=Json::Object{};std::vector<ComPtr<ID2D1Bitmap>> trayBitmaps;std::vector<std::pair<D2D1_RECT_F,int>> trayHits;
    bool quickBusy=false,quickWrite=false,controlWifi=false,popoverDock=false,trayContext=false,trayMouseDown=false,trayContextLowered=false;uint64_t lastQuick=0,lastTray=0,lastCalendar=0;int wifiScroll=0,trayPage=0,calendarDay=0,sliderDrag=0;int sliderValue=-1;std::wstring controlError;D2D1_RECT_F brightnessTrack={},volumeTrack={};
    std::string controlPage="home";bool controlFixture=false,quickRefreshPending=false,quickScanPending=false,weatherBusy=false;uint64_t weatherRefreshStarted=0;int controlScroll=0;uint64_t quickEpoch=0,wifiScanRefreshAt=0,awakeUntil=0,weatherEpoch=0,weatherUpdatedAt=0;Json controlLastRequest=Json::Object{},sliderTarget=Json::Object{};std::vector<std::pair<D2D1_RECT_F,std::string>> controlUi;
    struct ControlRequest { std::string action; int value; Json target; std::wstring passphrase; };
    std::deque<ControlRequest> pendingControlWrites;
    uint64_t cpuSampleAt=0,cpuTotal=0,cpuIdle=0;
    static constexpr int CpuHistorySize=32;
    int cpuSamples[CpuHistorySize]={},cpuCount=0;
    vaultres::ResourceState resourceState;
    std::vector<cliphist::Entry> clipItems;std::vector<int> clipVisible;std::wstring clipQuery;int clipPage=0,clipNextId=1;bool clipboardListener=false,clipboardBusy=false;UINT clipSuppressSeq=0,clipLastSeq=0;uint64_t clipboardReceived=0,clipboardEvicted=0;std::wstring clipError;std::string clipCaptureRaw;HWND clipEdit=nullptr,clipPrevForeground=nullptr;std::map<int,std::string> clipThumbs;
    static constexpr int ClipboardPanelWidth=404;static constexpr float ClipboardPanelHeight=528;
    // Smart launcher (Flow-style search) state. Heavy caches are loaded lazily on the worker.
    // Immutable snapshots are shared with the worker only by cheap shared_ptr copy;
    // the UI thread replaces the pointer when a reload completes, so matching never
    // races with bookmark/index updates. Lowercase/pinyin keys are precomputed once.
    std::shared_ptr<const std::vector<SmartBookmark>> bookmarks=std::make_shared<std::vector<SmartBookmark>>();
    uint64_t bookmarksLoadedAt=0,bookmarkVersion=0;bool bookmarksBusy=false;std::wstring bookmarkError;
    std::shared_ptr<const std::vector<SmartIndexEntry>> indexFiles=std::make_shared<std::vector<SmartIndexEntry>>();
    bool indexBusy=false;uint64_t indexLoadedAt=0,indexVersion=0;
    // Async bookmark/built-in file-index matching (debounced on the existing worker).
    bool smartLocalBusy=false;uint64_t smartLocalDue=0,smartLocalLastMs=0;
    std::wstring smartLocalPendingKey,smartLocalPendingQuery,smartLocalRunningKey,smartLocalAppliedKey,smartLocalAppliedQuery;
    std::vector<Entry> smartLocalResults;
    bool esChecked=false;std::wstring esCli;bool indexQueryBusy=false;std::wstring indexQuery,indexCompletedQuery,indexSource,indexError;uint64_t indexQueryAt=0,indexResultAt=0;std::vector<Entry> indexResults;
    bool smartPreviewOpen=false;HWND dialogTarget=nullptr;
    std::map<std::wstring,RecentCacheEntry> recentFileCache;std::vector<LocalScriptInfo> localScripts;std::vector<std::pair<std::wstring,std::wstring>> textSnippets;uint64_t localExtensionsAt=0;
    std::vector<dvplugin::PluginInfo> pluginCatalog;std::vector<dvplugin::LegacyPlugin> legacyPlugins;std::string pluginScanErrors,pluginSignature,pluginLastEffect,pluginLastError,pluginLastAction;
    uint64_t pluginScanAt=0,pluginVersion=0,pluginQuerySerial=0,pluginDue=0;dvplugin::QueryOutcome pluginOutcome;
    std::wstring pluginAppliedKey,pluginPendingKey,pluginPendingQuery,pluginRunningKey;bool pluginBusy=false,pluginActionBusy=false;int pluginActionCount=0,pluginQueryCount=0;
    std::vector<dvorganize::Rule> organizeRules;std::string organizeRuleErrors;dvorganize::Plan organizePlan;dvorganize::RecentOp organizeLastOp;std::vector<dvorganize::PlanItem> organizeReport;
    std::wstring organizeReportTitle,organizeReportSummary;bool optionsOrganizePage=false,organizeBusy=false;int organizeStage=0;uint64_t organizeActionSerial=0;
    std::vector<std::wstring> worldClocks;
    static constexpr int ResourcePanelWidth=404;static constexpr float ResourcePanelHeight=404;
    InputStatus inputStatus;bool inputBusy=false;uint64_t lastInputPoll=0;
    enum class NativeTrayPhase{Idle,Opening,Open,Closing};NativeTrayPhase nativeTrayPhase=NativeTrayPhase::Idle;
    uint64_t nativeTrayAt=0,nativeTrayMissingAt=0,lastTaskbarRepair=0,taskbarRepairAt=0,taskbarRepairAfter=0,dockYieldUntil=0;bool shellDockSuppressed=false,taskbarRepairPending=false,taskbarRepairDegraded=false;int taskbarRepairFailures=0;bool taskbarPresenceKnown=false,taskbarPresenceVisible=false;uint64_t taskbarPresenceAt=0;HWND taskbarPresenceHwnd=nullptr;
    std::vector<HWND> shellTaskbars;bool taskbarPresenceArmed=false;
    bool recycleFull=false,recycleQueryOk=false,recycleBusy=false;uint64_t recycleItems=0,lastRecyclePoll=0;
    HWND initialForeground=nullptr,active=nullptr,lastForeground=nullptr,search=nullptr;uint64_t foregroundAt=0,lastPoll=0,lastStatus=0,lastTaskbar=0,lastMove=0,lastIconClear=0,lastDump=0;
    POINT cursor={},oldCursor={};
    HWINEVENTHOOK foregroundHook=nullptr,minimizeHook=nullptr,createHook=nullptr,taskbarShowHook=nullptr,windowShowHook=nullptr;HANDLE mutex=nullptr;
    HBRUSH editBrush=nullptr;HFONT font=nullptr;NOTIFYICONDATAW tray={};std::string volume="";Json trayItems;bool trayBusy=false,fastPacing=false;uint64_t hiddenSince=0;HANDLE cleanEvent=nullptr;
    std::map<int,std::vector<std::pair<D2D1_RECT_F,std::function<void()>>>> panelHits;std::vector<std::pair<D2D1_RECT_F,std::function<void()>>> optionHits;int optionsScroll=0,optionsMaxScroll=0;
    std::vector<dvtheme::Theme> themeCatalog;std::string themeLoadErrors;bool optionsThemePage=false,themeBusy=false,optionsPluginsPage=false;
    bool overviewHotkeyRegistered=false,clipboardHotkeyRegistered=false;uint64_t overviewOpenedAt=0;std::vector<Task> overviewTasks;std::vector<OverviewTile> overviewTiles;std::wstring overviewExe,overviewAppId;bool overviewScoped=false;int overviewSelected=-1,overviewPage=0,overviewCapacity=12,overviewCols=4;
    std::vector<HTHUMBNAIL> thumbnails;std::vector<Task> previewTasks;int previewIndex=-1,previewOffset=0;std::wstring previewDisplay,menuDisplay;uint64_t previewLeaveAt=0,notificationPollAt=0,notificationCursor=0;int animationFramesLast=0;uint64_t animationCount=0;std::wstring toast;uint64_t toastUntil=0;
    bool diagnosticPeriodic=false;
    App(fs::path r,bool s,bool periodicDiagnostics=false):root(std::move(r)),data(root/L"data"),safe(s),diagnosticPeriodic(periodicDiagnostics){settings=Json::Object{};try{settings=Json::parse(readFile(data/L"settings.json"));if(!settings.object())throw std::runtime_error("Settings object required");}catch(...){if(fs::exists(data/L"settings.json"))throw;settings=Json::Object{};}setDefault("customAppIcons",Json::Object{});setDefault("multiDisplayShell",true);setDefault("dockLocalWindows",true);setDefault("dockAutoHide",true);setDefault("dockSmartHide",false);setDefault("dockReplaceTaskbar",true);setDefault("dockMagnify",true);setDefault("dockTaskProgress",true);setDefault("topbarEnabled",true);setDefault("dockGenie",true);setDefault("dockIconSize",48);setDefault("hideDesktopIcons",true);setDefault("restoreIconsOnQuit",true);setDefault("dockAccent","#4aa3ff");setDefault("dockTint",46);setDefault("notificationsEnabled",true);setDefault("showAllVirtualDesktops",false);setDefault("topbarResources",true);setDefault("topbarShowDesktop",true);setDefault("topbarShowNotices",true);setDefault("topbarShowConnectivity",true);setDefault("topbarShowShelf",true);setDefault("clipboardSkipPasswordManagers",true);setDefault("clipboardHistoryEnabled",true);setDefault("clipboardHotkey","Control+Alt+V");setDefault("hotkey","Control+Alt+Space");setDefault("autoLaunch",false);setDefault("dockPins",Json::Array{});setDefault("favorites",Json::Array{});setDefault("hidden",Json::Array{});setDefault("groups",Json::Array{});setDefault("lastOpened",Json::Object{});setDefault("trayPanel","host");setDefault("weatherLocation","");setDefault("weatherCache",Json::Object{});weather=settings["weatherCache"].object()?settings["weatherCache"]:Json::Object{};appLayout.read(static_cast<const Json&>(settings)["launchpadLayout"]);loadNotifications();loadClipboardHistory();loadWorldClocks();loadShelf();themeInit();pluginInit();organizeInit();editBrush=CreateSolidBrush(RGB(242,250,255));font=CreateFontW(-18,0,0,0,FW_NORMAL,FALSE,FALSE,FALSE,DEFAULT_CHARSET,0,0,0,0,L"Microsoft YaHei UI");}
    ~App(){controlWorker.reset();controlWriteWorker.reset();weatherWorker.reset();if(font)DeleteObject(font);if(editBrush)DeleteObject(editBrush);if(mutex)CloseHandle(mutex);if(cleanEvent)CloseHandle(cleanEvent);}
    void setDefault(std::string k,Json v){if(!settings.has(k))settings[k]=std::move(v);}
    bool flag(const std::string&k,bool d=false)const{if(remoteMode&&(k=="dockAutoHide"||k=="dockSmartHide"||k=="dockGenie"))return false;return settings[k].boolean(d);}
    int iconSize()const{return std::clamp((int)settings["dockIconSize"].num(48),32,72);}
    D2D1_COLOR_F accent(float a=1)const {const auto&ac=dvtheme::active().accent;return color(ac.r,ac.g,ac.b,a);}
    void log(std::string s){try{fs::create_directories(root/L"logs");auto path=root/L"logs"/L"native.log";std::error_code ec;auto size=fs::exists(path,ec)?fs::file_size(path,ec):0;if(!ec&&size>2*1024*1024){auto rotated=root/L"logs"/L"native.log.1";fs::remove(rotated,ec);fs::rename(path,rotated,ec);}std::ofstream f(path,std::ios::app);f<<timestamp()<<" "<<s<<"\n";}catch(...){} }
    void post(std::function<void()>f){if(quitting)return;auto p=new std::function<void()>(std::move(f));if(!PostMessageW(primary.dock.h,WM_DONE,0,(LPARAM)p))delete p;}
    void helper(std::wstring cmd,std::function<void(std::string)>fn={},bool urgent=false){auto key=screen().key;worker.add([this,cmd=std::move(cmd),fn=std::move(fn),key]{auto r=bridge.request(cmd);if(fn)post([this,fn,r,key]{DisplayScope scope(*this,displayByKey(key));fn(r);});},urgent);}
    fs::path helperPath(){auto path=root/L"app"/L"bin"/L"DesktopIcons.exe";if(safe||GetEnvironmentVariableW(L"DESKTOP_VAULT_SHELL_FIXTURES",nullptr,0)){wchar_t fixture[32768]={};if(GetEnvironmentVariableW(L"DESKTOP_VAULT_TEST_HELPER",fixture,32768)&&within(root/L"app"/L"bin",fixture)&&fs::exists(fixture))path=fixture;}return path;}
    void save(){if(safe)return;settings["updatedAt"]=timestamp();try{atomicWrite(data/L"settings.json",settings.dump()+"\n");}catch(const std::exception&e){message(wide(e.what()));}}
    void message(std::wstring s){toast=std::move(s);toastUntil=now()+4000;paint(panel);paint(screen().dock);log(utf8(toast));}
    HWND create(Window&w,int width,int height,DWORD ex=WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE|WS_EX_TOPMOST|WS_EX_NOREDIRECTIONBITMAP){if(w.kind==0||w.kind==4||w.kind==7)ex|=WS_EX_NOREDIRECTIONBITMAP;if(w.kind==2||w.kind==13)ex&=~WS_EX_NOREDIRECTIONBITMAP;if(w.kind==0)ex|=WS_EX_ACCEPTFILES;w.h=CreateWindowExW(ex,L"DesktopVault.Native",w.kind==0?L"桌面仓库 · Dock":w.kind==1?L"桌面仓库 · 顶部菜单栏":w.kind==3?L"桌面仓库 · 窗口动画":L"桌面仓库",WS_POPUP|((w.kind==2||w.kind==13)?WS_CLIPCHILDREN:0),0,0,width,height,nullptr,nullptr,GetModuleHandleW(nullptr),&w);if(!w.h)throw std::runtime_error("Cannot create native window");if(w.kind==0){auto target=new DockDropTarget(*this,w);HRESULT hr=RegisterDragDrop(w.h,target);target->Release();if(FAILED(hr))log("OLE drag target unavailable "+std::to_string(hr));}if(w.kind==2||w.kind==4||w.kind==5||w.kind==7||w.kind==8||w.kind==9||w.kind==10||w.kind==11||w.kind==12||w.kind==13||w.kind==14||w.kind==15){int round=2;DwmSetWindowAttribute(w.h,33,&round,sizeof(round));}if(w.kind==7||w.kind==8||w.kind==9||w.kind==10||w.kind==12){int backdrop=3;DwmSetWindowAttribute(w.h,38,&backdrop,sizeof(backdrop));}if(w.kind==0||w.kind==2||w.kind==4||w.kind==7||w.kind==12||w.kind==13)w.glassBackend=enableGlassBackdrop(w.h);w.scale=GetDpiForWindow(w.h)/96.f;w.surface=std::make_unique<Surface>(graphics);w.surface->attach(w.h,w.scale);return w.h;}
    void pacing(bool fast){if(fast==fastPacing)return;fastPacing=fast;if(fast)timeBeginPeriod(1);else timeEndPeriod(1);SetTimer(primary.dock.h,1,fast?16:80,nullptr);}
    void init(){if(!safe)cleanEvent=CreateEventW(nullptr,TRUE,FALSE,(L"Local\\DesktopVault.Native.Clean."+std::to_wstring(GetCurrentProcessId())).c_str());WNDCLASSEXW wc={sizeof(wc)};wc.style=CS_DBLCLKS;wc.lpfnWndProc=procedure;wc.hInstance=GetModuleHandleW(nullptr);wc.hCursor=LoadCursor(nullptr,IDC_ARROW);wc.lpszClassName=L"DesktopVault.Native";wc.hIcon=LoadIcon(GetModuleHandleW(nullptr),MAKEINTRESOURCEW(1));RegisterClassExW(&wc);create(screen().dock,900,190);create(screen().top,1000,45);SetTimer(screen().dock.h,1,80,nullptr);SetTimer(screen().dock.h,2,1600,nullptr);reconcileDisplays();chooseMonitor(true);placeTop();if(flag("topbarEnabled"))ShowWindow(screen().top.h,SW_SHOWNOACTIVATE);paint(screen().dock);paint(screen().top);
        if(!safe){tray.cbSize=sizeof(tray);tray.hWnd=screen().dock.h;tray.uID=1;tray.uFlags=NIF_MESSAGE|NIF_ICON|NIF_TIP;tray.uCallbackMessage=WM_TRAY;tray.hIcon=LoadIcon(GetModuleHandleW(nullptr),MAKEINTRESOURCEW(1));wcscpy_s(tray.szTip,L"桌面仓库 · 原生版");Shell_NotifyIconW(NIM_ADD,&tray);registerHotkey();autoLaunch();}
        sessionRegistered=WTSRegisterSessionNotification(primary.dock.h,NOTIFY_FOR_THIS_SESSION)!=FALSE;foregroundHook=SetWinEventHook(EVENT_SYSTEM_FOREGROUND,EVENT_SYSTEM_FOREGROUND,nullptr,winEvent,0,0,WINEVENT_OUTOFCONTEXT|WINEVENT_SKIPOWNPROCESS);minimizeHook=SetWinEventHook(EVENT_SYSTEM_MINIMIZESTART,EVENT_SYSTEM_MINIMIZEEND,nullptr,winEvent,0,0,WINEVENT_OUTOFCONTEXT|WINEVENT_SKIPOWNPROCESS);createHook=SetWinEventHook(EVENT_OBJECT_DESTROY,EVENT_OBJECT_HIDE,nullptr,winEvent,0,0,WINEVENT_OUTOFCONTEXT|WINEVENT_SKIPOWNPROCESS);if(!safe)syncClipboardListener();taskbarShowHook=SetWinEventHook(EVENT_OBJECT_SHOW,EVENT_OBJECT_LOCATIONCHANGE,nullptr,taskbarShowEvent,0,0,WINEVENT_OUTOFCONTEXT|WINEVENT_SKIPOWNPROCESS);windowShowHook=SetWinEventHook(EVENT_OBJECT_SHOW,EVENT_OBJECT_SHOW,nullptr,winEvent,0,0,WINEVENT_OUTOFCONTEXT|WINEVENT_SKIPOWNPROCESS);
        worker.add([this]{bool ok=bridge.start(helperPath(),L"serve",true);post([this,ok]{if(!ok){message(L"系统助手启动失败，任务栏保持原样");return;}initialized=true;syncSystem();});});
        loadRecycleIcons();refreshRecycleState();scan();refreshTasks();initialForeground=active=GetForegroundWindow();ComPtr<IDXGIAdapter> gpu;graphics.dxgi->GetAdapter(&gpu);DXGI_ADAPTER_DESC gpuDesc={};gpu->GetDesc(&gpuDesc);log("graphics adapter: "+utf8(gpuDesc.Description));log("=== boot native C++/DirectComposition pid="+std::to_string(GetCurrentProcessId())+(safe?" safe":""));
    }
    void loadRecycleIcons(){
        auto load=[this](SHSTOCKICONID id,ComPtr<ID2D1Bitmap>&bitmap){SHSTOCKICONINFO info={sizeof(info)};if(SUCCEEDED(SHGetStockIconInfo(id,SHGSI_ICON|SHGSI_LARGEICON,&info))&&info.hIcon){bitmap=screen().dock.surface->icon(info.hIcon);DestroyIcon(info.hIcon);}};
        load(SIID_RECYCLER,recycleEmptyIcon);load(SIID_RECYCLERFULL,recycleFullIcon);
    }
    void refreshRecycleState(){
        if(recycleBusy||quitting||!screen().dock.h)return;
        recycleBusy=true;lastRecyclePoll=now();
        worker.add([this]{SHQUERYRBINFO info={};info.cbSize=sizeof(info);HRESULT hr=SHQueryRecycleBinW(nullptr,&info);bool ok=SUCCEEDED(hr);uint64_t count=ok?(uint64_t)std::max<LONGLONG>(0,info.i64NumItems):0;post([this,ok,count]{recycleBusy=false;bool changed=recycleQueryOk!=ok||recycleItems!=count;recycleQueryOk=ok;recycleItems=count;recycleFull=ok&&count>0;if(changed){paint(screen().dock);dump();}});});
    }
    void openRecycleBin(){try{launch(L"explorer.exe",L"shell:RecycleBinFolder");}catch(const std::exception&e){message(wide(e.what()));}}
    void emptyRecycleBin(){
        if(recycleBusy||!recycleQueryOk||recycleItems==0)return;
        recycleBusy=true;paint(screen().dock);HWND owner=screen().dock.h;
        worker.add([this,owner]{HRESULT hr=SHEmptyRecycleBinW(owner,nullptr,0);post([this,hr]{recycleBusy=false;if(FAILED(hr))message(L"清空回收站失败");refreshRecycleState();});});
    }
    bool dockFilePath(int index,fs::path&path){
        if(index<0||index>=(int)screen().items.size())return false;
        auto raw=screen().items[index].path;if(raw.empty()||lower(raw).rfind(L"shell:",0)==0)return false;
        std::error_code ec;path=fs::absolute(raw,ec);return !ec&&fs::exists(path,ec)&&(fs::is_regular_file(path,ec)||fs::is_directory(path,ec));
    }
    bool dockApplication(int index)const{
        if(index<0||index>=(int)screen().items.size())return false;
        const auto&item=screen().items[index];
        auto raw=lower(item.path);
        if(raw.rfind(L"shell:appsfolder\\",0)==0||!item.target.appId.empty())return true;
        auto ext=lower(fs::path(raw).extension().wstring());
        if(ext==L".exe"||ext==L".com"||ext==L".bat"||ext==L".cmd"||ext==L".ps1")return true;
        if(ext==L".lnk"||ext==L".url"){
            auto targetExt=lower(fs::path(item.target.exe).extension().wstring());
            return !item.target.appId.empty()||targetExt==L".exe"||targetExt==L".com"||targetExt==L".bat"||targetExt==L".cmd";
        }
        return false;
    }
    void forgetDockPath(const fs::path&path){
        auto&pins=settings["dockPins"].items();auto key=pathKey(path);pins.erase(std::remove_if(pins.begin(),pins.end(),[&](const Json&v){return pathKey(wide(v.str()))==key;}),pins.end());save();loadPins();
    }
    void recycleDockItem(int index){
        if(dockApplication(index)){
            if(index>=0&&index<(int)screen().items.size()&&screen().items[index].pinned){
                auto item=screen().items[index].path;
                if(safe){message(L"安全测试模式不修改设置");return;}
                toggleArray("dockPins",item);
                message(L"应用已从 Dock 移除");
            }
            return;
        }
        fs::path path;
        if(!dockFilePath(index,path)){
            if(index>=0&&index<(int)screen().items.size()&&screen().items[index].pinned){
                auto item=screen().items[index].path;
                if(safe){message(L"安全测试模式不修改设置");return;}
                toggleArray("dockPins",item);
                message(L"已从 Dock 移除");
                return;
            }
            message(L"只有文件和文件夹可以拖入回收站");
            return;
        }
        if(safe){message(L"安全测试模式不修改文件");return;}
        auto source=path.wstring();worker.add([this,path,source]{std::wstring from=source;from.append(2,L'\0');SHFILEOPSTRUCTW op={};op.wFunc=FO_DELETE;op.pFrom=from.c_str();op.fFlags=FOF_ALLOWUNDO|FOF_NOCONFIRMATION|FOF_SILENT|FOF_NOERRORUI;int result=SHFileOperationW(&op);bool ok=result==0&&!op.fAnyOperationsAborted;post([this,path,ok]{if(ok){forgetDockPath(path);message(L"已移入回收站");refreshRecycleState();}else message(L"移入回收站失败，文件可能正在使用");});});
    }
    void archiveDockItem(int index){
        fs::path path;if(!dockFilePath(index,path)){message(L"只有文件和文件夹可以拖入桌面仓库");return;}if(safe){message(L"安全测试模式不修改文件");return;}
        auto desktop=known(FOLDERID_Desktop);if(pathKey(path.parent_path())==pathKey(desktop)){message(L"文件已经在桌面仓库");return;}
        auto source=path.wstring(),target=(desktop/path.filename()).wstring();worker.add([this,source,target]{std::wstring from=source;from.append(2,L'\0');std::wstring to=target;to.append(2,L'\0');SHFILEOPSTRUCTW op={};op.wFunc=FO_COPY;op.pFrom=from.c_str();op.pTo=to.c_str();op.fFlags=FOF_NOCONFIRMATION|FOF_NOCONFIRMMKDIR|FOF_NOERRORUI|FOF_RENAMEONCOLLISION;int result=SHFileOperationW(&op);bool ok=result==0&&!op.fAnyOperationsAborted;post([this,ok]{if(ok){scan();message(L"已复制到桌面仓库");}else message(L"复制到桌面仓库失败");});});
    }
    void registerHotkey(){UnregisterHotKey(primary.dock.h,1);UnregisterHotKey(primary.dock.h,2);auto h=settings["hotkey"].str("Control+Alt+Space");UINT mods=MOD_NOREPEAT;if(h.find("Control")!=std::string::npos)mods|=MOD_CONTROL;if(h.find("Alt")!=std::string::npos)mods|=MOD_ALT;if(h.find("Shift")!=std::string::npos)mods|=MOD_SHIFT;if(h.find("Super")!=std::string::npos||h.find("Win")!=std::string::npos)mods|=MOD_WIN;auto p=h.find_last_of('+');auto k=h.substr(p==std::string::npos?0:p+1);UINT vk=VK_SPACE;if(k=="Tab")vk=VK_TAB;else if(k.size()==1)vk=towupper(k[0]);else if(k.size()>=2&&k[0]=='F'){try{int n=std::stoi(k.substr(1));if(n>=1&&n<=24)vk=VK_F1+n-1;}catch(...){}}if(!RegisterHotKey(screen().dock.h,1,mods,vk))log("hotkey unavailable");overviewHotkeyRegistered=RegisterHotKey(screen().dock.h,2,MOD_CONTROL|MOD_ALT|MOD_SHIFT|MOD_NOREPEAT,'W')!=FALSE;if(!overviewHotkeyRegistered)log("overview hotkey unavailable");UnregisterHotKey(screen().dock.h,3);bool clipRegistered=RegisterHotKey(screen().dock.h,3,MOD_CONTROL|MOD_ALT|MOD_NOREPEAT,'V')!=FALSE;if(!clipRegistered)log("clipboard hotkey unavailable");clipboardHotkeyRegistered=clipRegistered;}
    void autoLaunch(){if(safe)return;HKEY key;if(RegCreateKeyExW(HKEY_CURRENT_USER,L"Software\\Microsoft\\Windows\\CurrentVersion\\Run",0,nullptr,0,KEY_READ|KEY_WRITE,nullptr,&key,nullptr)!=ERROR_SUCCESS)return;std::vector<std::wstring> remove;for(DWORD i=0;;++i){wchar_t name[512],value[32768];DWORD nl=512,vl=sizeof(value),type=0;if(RegEnumValueW(key,i,name,&nl,nullptr,&type,(BYTE*)value,&vl)!=ERROR_SUCCESS)break;if(type==REG_SZ&&lower(value).find(lower((root/L"runtime"/L"electron"/L"electron.exe").wstring()))!=std::wstring::npos)remove.emplace_back(name);}for(auto&n:remove)RegDeleteValueW(key,n.c_str());if(flag("autoLaunch")){std::wstring value=quote((root/L"app"/L"bin"/L"DesktopVault.exe").wstring());RegSetValueExW(key,L"DesktopVault",0,REG_SZ,(BYTE*)value.c_str(),(DWORD)((value.size()+1)*2));}else RegDeleteValueW(key,L"DesktopVault");RegCloseKey(key);}
    void syncSystem(bool completeRecovery=false){
        if(safe||!initialized)return;if(nativeTraySession())closeNativeTray();
        bool bar=flag("topbarEnabled"),replace=flag("dockReplaceTaskbar"),host=useTrayHost(),notify=flag("notificationsEnabled");
        auto serial=recoverySerial;++systemSyncs;std::vector<std::pair<std::wstring,std::wstring>> reservations;
        for(auto*d:shellDisplays())reservations.emplace_back(d->key,L"topbar-reserve "+std::to_wstring((intptr_t)d->top.h)+L" "+std::to_wstring((int)(30*d->top.scale)));
        worker.add([this,reservations,bar,replace,host,notify,serial,completeRecovery]{
            bridge.request(notify?L"notification-monitor start":L"notification-monitor stop");
            if(!host)bridge.request(L"tray-host stop");
            if(fs::exists(data/L"tmp"/L"native-tray-state.txt"))bridge.request(L"native-tray close");
            std::vector<std::pair<std::wstring,std::string>> results;
            if(bar){for(auto&r:reservations)results.emplace_back(r.first,bridge.request(r.second));}else bridge.request(L"topbar-release");
            if(replace){bridge.request(L"taskbar-hide");bridge.request(L"workarea-full");}else bridge.request(L"taskbar-show");
            // The host forwards registrations to Explorer even with its taskbar enabled.
            if(host)bridge.request(L"tray-host start");
            post([this,results,serial,completeRecovery]{
                if(serial!=recoverySerial||systemSuspended)return;
                for(auto&r:results){auto*d=displayByKey(r.first);if(d->key!=r.first)continue;auto j=parseOr(r.second);if(j["ok"].boolean()){DisplayScope scope(*this,d);d->taskbarPos=std::clamp((int)j["top"].num()-(int)d->monitor.rcMonitor.top,0,160);placeTop();}}
                // In a display resume, keep recoveryInProgress until the helper has actually
                // re-registered the top-bar AppBars. Previously completion was posted right
                // after queueing this work, so maximized apps briefly saw a full work area.
                if(completeRecovery)completeDisplayRecovery(serial);
                dump();
            });
        });
        helper(flag("hideDesktopIcons")&&!remoteMode?L"hide":L"show");
    }
#include "multidisplay.inc"
    void chooseMonitor(bool force=false){
        if(!force&&(systemSuspended||recoveryInProgress))return;
        if(!flag("multiDisplayShell",true)&&!screen().fixture){
            GetCursorPos(&cursor);HMONITOR m=MonitorFromPoint(cursor,MONITOR_DEFAULTTOPRIMARY);
            if(!flag("dockFollowCursor",true))m=MonitorFromPoint(POINT{0,0},MONITOR_DEFAULTTOPRIMARY);
            MONITORINFO mi={sizeof(mi)};if(!GetMonitorInfoW(m,&mi))return;
            if(!force&&m!=screen().handle&&cursor.y<dockBottom(mi)-edgeDepth(screen().dock.scale))return;
            screen().handle=m;screen().monitor=mi;
        }else if(!screen().fixture){MONITORINFO mi={sizeof(mi)};if(GetMonitorInfoW(screen().handle,&mi))screen().monitor=mi;}
        auto r=screen().monitor.rcMonitor;r.bottom=dockBottom(screen().monitor);
        RECT current={};GetWindowRect(screen().dock.h,&current);int height=(int)std::lround(154*screen().dock.scale);if(!force&&current.left==r.left&&current.right==r.right&&current.bottom==r.bottom&&current.top==r.bottom-height)return;
        placeAnchored(screen().dock,r,154);
    }
    void placeTop(){auto r=screen().monitor.rcMonitor;if(!flag("multiDisplayShell",true)&&!screen().fixture){MONITORINFO mi={sizeof(mi)};if(GetMonitorInfoW(MonitorFromPoint(POINT{0,0},MONITOR_DEFAULTTOPRIMARY),&mi))r=mi.rcMonitor;}r.top+=std::clamp(screen().taskbarPos,0,160);placeAnchored(screen().top,r,30);}
#include "display_recovery.inc"
    void scan(){auto hidden=settings["hidden"];bool show=flag("showHidden");worker.add([this,hidden,show]{std::vector<Entry> a=scanFolder(known(FOLDERID_Desktop),show,10000),b=scanFolder(known(FOLDERID_PublicDesktop),show,10000);a.insert(a.end(),b.begin(),b.end());std::set<std::wstring> skip;for(auto&x:hidden.items())skip.insert(pathKey(wide(x.str())));a.erase(std::remove_if(a.begin(),a.end(),[&](const Entry&e){return skip.count(pathKey(e.path));}),a.end());std::sort(a.begin(),a.end(),[](const Entry&a,const Entry&b){if(a.folder!=b.folder)return a.folder;return StrCmpLogicalW(a.name.c_str(),b.name.c_str())<0;});post([this,a=std::move(a)]()mutable{catalog=std::move(a);filter();loadPins();});});}
    void loadPins(){auto pins=settings["dockPins"];worker.add([this,pins]{std::map<std::wstring,Target> r;std::map<std::wstring,std::wstring> names;for(auto&p:pins.items()){auto s=wide(p.str());if(s.empty())continue;r[pathKey(s)]=resolve(s);if(lower(s).rfind(L"shell:",0)==0){ComPtr<IShellItem> item;PWSTR name=nullptr;if(SUCCEEDED(SHCreateItemFromParsingName(s.c_str(),nullptr,IID_PPV_ARGS(&item)))&&SUCCEEDED(item->GetDisplayName(SIGDN_NORMALDISPLAY,&name))){names[pathKey(s)]=name;CoTaskMemFree(name);}}}post([this,r=std::move(r),names=std::move(names)]()mutable{targets=std::move(r);targetNames=std::move(names);merge();});});}
    static constexpr uint64_t TaskRefreshDebounceMs=100;
    // Coalesce bursty WinEvents (minimize/restore/destroy chains) into one worker
    // pass; if more events arrive while a pass runs, a trailing pass is scheduled.
    void refreshTasks(){
        if(quitting||systemSuspended||recoveryInProgress)return;
        tasksDirty=true;
        if(polling||taskRefreshScheduled)return;
        taskRefreshScheduled=true;taskRefreshAt=lastTaskRefresh==0?now():now()+TaskRefreshDebounceMs;
    }
    void serviceTaskRefresh(uint64_t n){
        if(quitting||systemSuspended||recoveryInProgress||polling||!tasksDirty||!taskRefreshScheduled||n<taskRefreshAt)return;
        taskRefreshScheduled=false;taskRefreshAt=0;tasksDirty=false;polling=true;bool all=flag("showAllVirtualDesktops");
        worker.add([this,all]{auto t=listTasks(!all);post([this,t=std::move(t),all]()mutable{
            tasks=std::move(t);polling=false;lastTaskRefresh=now();
            if(all!=flag("showAllVirtualDesktops"))tasksDirty=true;
            merge();
            if(tasksDirty&&!quitting&&!systemSuspended&&!recoveryInProgress&&!taskRefreshScheduled&&!polling){taskRefreshScheduled=true;taskRefreshAt=now()+60;}
            if(safe||diagnosticPeriodic)dump();
        });},true);
    }
    void merge(){for(auto*d:shellDisplays()){DisplayScope scope(*this,d);mergeDisplay();}validatePreview();refreshOverview();}
    void mergeDisplay(){std::vector<Task> localTasks;for(auto&t:tasks)if(localTask(t))localTasks.push_back(t);std::vector<DockItem> out;std::set<std::wstring> claimed;for(auto&p:settings["dockPins"].items()){std::wstring path=wide(p.str());if(path.empty())continue;DockItem i;i.path=path;i.name=fs::path(path).stem().wstring();i.target=targets[pathKey(path)];if(targetNames.count(pathKey(path)))i.name=targetNames[pathKey(path)];if(auto app=installedApp(path))i.name=app->entry.name;i.pinned=true;for(auto&t:localTasks){if((!i.target.appId.empty()&&lower(t.appId)==lower(i.target.appId))||(!i.target.exe.empty()&&pathKey(t.exe)==pathKey(i.target.exe))){i.windows.push_back(t);claimed.insert(t.appId.empty()?pathKey(t.exe):lower(t.appId));}}out.push_back(std::move(i));}
        auto add=[&](const Task&t){std::wstring key=t.appId.empty()?pathKey(t.exe):lower(t.appId);if(claimed.count(key))return;claimed.insert(key);DockItem i;i.path=t.exe;i.name=fs::path(t.exe).stem().wstring();i.target.exe=t.exe;i.target.appId=t.appId;for(auto&w:localTasks)if(key==(w.appId.empty()?pathKey(w.exe):lower(w.appId)))i.windows.push_back(w);out.push_back(std::move(i));};
        for(auto&old:screen().items)if(!old.pinned)for(auto&t:localTasks)if(pathKey(t.exe)==pathKey(old.path)){add(t);break;}for(auto&t:localTasks)add(t);screen().items=std::move(out);for(auto&i:screen().items)requestIcon(i.path);paint(screen().dock);paint(screen().top);}
#include "custom_icons.inc"
    struct ShellIconSources {
        HICON resource=nullptr, large=nullptr, jumbo=nullptr;
        HBITMAP appImage=nullptr;
        std::wstring cacheKey;
        ~ShellIconSources(){
            for(auto h:{resource,large,jumbo})if(h)DestroyIcon(h);
            if(appImage)DeleteObject(appImage);
        }
    };
    static HICON resourceIcon(const std::wstring& source,int index,const std::wstring& item){
        if(source.empty())return nullptr;
        wchar_t expanded[32768]={};
        DWORD size=ExpandEnvironmentStringsW(source.c_str(),expanded,ARRAYSIZE(expanded));
        if(!size||size>ARRAYSIZE(expanded))return nullptr;
        fs::path file=expanded;
        if(file.is_relative()&&!PathIsRelativeW(item.c_str()))file=fs::path(item).parent_path()/file;
        HICON icon=nullptr;
        PrivateExtractIconsW(file.c_str(),index,128,128,&icon,nullptr,1,0);
        return icon;
    }
    // Identifies the icon bitmap, not the file that displays it: folders,
    // documents of one type and shortcuts to the same executable share a bitmap.
    static std::wstring resourceCacheKey(const std::wstring& source,int index,const std::wstring& item){
        wchar_t expanded[32768]={};
        DWORD size=ExpandEnvironmentStringsW(source.c_str(),expanded,ARRAYSIZE(expanded));
        if(!size||size>ARRAYSIZE(expanded))return L"raw:"+lower(source);
        fs::path file=expanded;
        if(file.is_relative()&&!PathIsRelativeW(item.c_str()))file=fs::path(item).parent_path()/file;
        return lower(file.lexically_normal().wstring())+L"#"+std::to_wstring(index);
    }
    static std::shared_ptr<ShellIconSources> readShellIcon(const std::wstring& path,const Target& target){
        auto source=std::make_shared<ShellIconSources>();
        source->resource=resourceIcon(target.iconPath,target.iconIndex,path);
        if(source->resource)source->cacheKey=L"res:"+resourceCacheKey(target.iconPath,target.iconIndex,path);
        const bool shellItem=lower(path).rfind(L"shell:",0)==0;
        const bool packaged=target.appId.find(L'!')!=std::wstring::npos;
        if(!source->resource&&(shellItem||packaged)){
            std::wstring name=shellItem?path:L"shell:AppsFolder\\"+target.appId;
            ComPtr<IShellItemImageFactory> factory;
            if(SUCCEEDED(SHCreateItemFromParsingName(name.c_str(),nullptr,IID_PPV_ARGS(&factory))))
                factory->GetImage(SIZE{128,128},SIIGBF_ICONONLY,&source->appImage);
            if(source->appImage)source->cacheKey=L"appimg:"+(shellItem?lower(path):L"pkg:"+lower(target.appId));
        }
        if(!source->resource&&!source->appImage&&lower(fs::path(target.exe).extension().wstring())==L".exe")
            source->resource=resourceIcon(target.exe,0,path);
        if(!source->cacheKey.empty()){/* already classified above */}
        else if(source->resource)source->cacheKey=L"exe:"+resourceCacheKey(target.exe,0,path);
        // Preserve Windows' file-type icons for documents and folders.
        if(!source->resource&&!source->appImage){
            SHFILEINFOW info={};
            if(SHGetFileInfoW(path.c_str(),0,&info,sizeof(info),SHGFI_ICON|SHGFI_LARGEICON|SHGFI_SYSICONINDEX)){
                source->large=info.hIcon;
                source->cacheKey=L"sys:"+std::to_wstring(info.iIcon);
                ComPtr<IImageList> list;
                if(SUCCEEDED(SHGetImageList(SHIL_JUMBO,IID_PPV_ARGS(&list))))list->GetIcon(info.iIcon,ILD_TRANSPARENT,&source->jumbo);
            }
        }
        return source;
    }
    void requestIcon(const std::wstring&p){
        auto k=pathKey(p);
        if(p.empty()||icons.count(k)||iconPending.count(k))return;
        auto retry=iconRetryAt.find(k);
        if(retry!=iconRetryAt.end()){if(now()<retry->second)return;iconRetryAt.erase(retry);}
        ++iconRequests;iconPending.insert(k);
        auto epoch=iconEpoch;auto overrides=settings["customAppIcons"];
        Target target;auto existing=targets.find(k);if(existing!=targets.end())target=existing->second;
        worker.add([this,p,k,epoch,overrides,target]{
            auto resolved=target;
            if(resolved.exe.empty()&&resolved.appId.empty())resolved=resolve(p);
            auto identity=applicationIconKey(p,resolved);fs::path custom;
            auto relative=wide(overrides[utf8(identity)].str());
            if(!relative.empty()&&within(data/L"custom-icons",data/relative))custom=data/relative;
            auto source=readShellIcon(p,resolved);
            post([this,k,identity,custom,epoch,source]{
                iconPending.erase(k);
                if(epoch!=iconEpoch)return;
                iconKeys[k]=identity;trimIcons();
                auto& surface=*primary.dock.surface;ComPtr<ID2D1Bitmap> image;std::wstring cacheKey;
                auto useShared=[&](const std::wstring& key)->bool{
                    auto shared=iconShared.find(key);if(shared==iconShared.end())return false;
                    image=shared->second;++iconReuseHits;return true;
                };
                if(!custom.empty()){
                    cacheKey=L"file:"+lower(custom.lexically_normal().wstring());
                    if(!useShared(cacheKey)){image=surface.fileImage(custom);if(!image)cacheKey.clear();}
                    if(image)customIconReady.insert(k);
                }
                if(!image){
                    cacheKey=source->cacheKey.empty()?L"ident:"+identity:source->cacheKey;
                    if(!useShared(cacheKey)){
                        if(source->resource)image=surface.icon(source->resource);
                        if(!image&&source->appImage)image=surface.shellBitmap(source->appImage);
                        if(!image&&source->jumbo)image=surface.icon(source->jumbo);
                        if(!image&&source->large)image=surface.icon(source->large);
                        if(!image)cacheKey.clear();
                    }
                }
                if(image){
                    auto shared=iconShared.find(cacheKey);
                    if(shared==iconShared.end()){
                        D2D1_SIZE_U px=image->GetPixelSize();
                        iconShared.emplace(cacheKey,image);
                        iconBitmapBytes+=(uint64_t)px.width*px.height*4;
                    }else image=shared->second;
                    iconBitmapKeys[k]=cacheKey;icons[k]=image;iconLastUsed[k]=++iconUseClock;iconRetryAt.erase(k);
                    if(!iconPaintPending){iconPaintPending=true;iconPaintAt=now()+25;}
                }else iconRetryAt[k]=now()+5000;
            });
        },true);
    }
    void clearIconBitmaps(){
        icons.clear();iconLastUsed.clear();iconShared.clear();iconBitmapKeys.clear();iconBitmapBytes=0;iconPaintPending=false;iconPaintAt=0;
    }
    void flushPendingIconPaints(){
        if(!iconPaintPending)return;
        iconPaintPending=false;iconPaintAt=0;
        paintShells();paint(panel);paint(stack);paint(overview);paint(notifications);
    }
    void trimIcons(){
        // Keep every icon that is currently on screen: the Dock, the warehouse
        // grid (and the open folder stack), and the visible launchpad page.
        // Previously only Dock pins and launchpad icons were kept, so once the
        // cache reached its limit the warehouse icons were erased right after
        // they loaded; the next repaint requested them again -> endless
        // reload/paint loop (icons flashing, page freezing). Entries no longer
        // displayed are only dropped once the cache is over its limit.
        constexpr size_t iconCacheLimit=384;
        if(icons.size()<iconCacheLimit)return;
        std::set<std::wstring> keep;
        for(auto*d:shellDisplays())for(auto&i:d->items)keep.insert(pathKey(i.path));
        if(!launchpad){for(auto&e:visible)keep.insert(pathKey(e.path));if(stack.h&&IsWindowVisible(stack.h))for(auto&e:folderEntries)keep.insert(pathKey(e.path));}
        if(launchpad&&panel.h&&IsWindowVisible(panel.h)){
            // Only the tiles on the visible page need to stay in the cache.
            int first=appPage*appPageSize,last=std::min((int)appVisible.size(),first+appPageSize);
            for(int i=first;i<last;++i){int tile=appVisible[i];if(auto f=appTileFolder(tile)){int n=0;for(auto&key:f->apps){auto it=appIndices.find(key);if(it==appIndices.end())continue;keep.insert(pathKey(applications[it->second].entry.path));if(++n==4)break;}}else if(tile>=0&&tile<(int)applications.size())keep.insert(pathKey(applications[tile].entry.path));}
        }
        // LRU eviction: only the single least-recently-used non-visible entry is
        // dropped per insertion instead of sweeping a batch when the cap is hit.
        // Visible tiles are hard-protected; recently painted popovers/previews win ties.
        while(icons.size()>=iconCacheLimit){
            auto victim=icons.end();uint64_t oldest=UINT64_MAX;
            for(auto it=icons.begin();it!=icons.end();++it){
                if(keep.count(it->first))continue;
                auto used=iconLastUsed.find(it->first);uint64_t stamp=used==iconLastUsed.end()?0:used->second;
                if(victim==icons.end()||stamp<oldest){victim=it;oldest=stamp;}
            }
            if(victim==icons.end())break;
            iconBitmapKeys.erase(victim->first);iconLastUsed.erase(victim->first);icons.erase(victim);++iconEvictions;
        }
        // Path entries share bitmaps by icon identity. Release a bitmap once
        // no retained path (visible or LRU-cached) refers to it.
        std::set<std::wstring> referenced;
        for(auto&kv:icons){auto it=iconBitmapKeys.find(kv.first);if(it!=iconBitmapKeys.end())referenced.insert(it->second);}
        for(auto it=iconShared.begin();it!=iconShared.end();){
            if(referenced.count(it->first)){++it;continue;}
            if(it->second){D2D1_SIZE_U px=it->second->GetPixelSize();uint64_t bytes=(uint64_t)px.width*px.height*4;iconBitmapBytes=bytes>=iconBitmapBytes?0:iconBitmapBytes-bytes;}
            it=iconShared.erase(it);++iconSharedEvictions;
        }
    }
    ID2D1Bitmap* icon(const std::wstring&p){auto key=pathKey(p);auto it=icons.find(key);if(it==icons.end()){requestIcon(p);return nullptr;}iconLastUsed[key]=++iconUseClock;return it->second.Get();}
    void filter(){if(launchpad){filterApps();return;}gridZoom.clear();visible.clear();std::set<std::wstring> favorites;for(auto&x:settings["favorites"].items())favorites.insert(pathKey(wide(x.str())));std::set<std::wstring> group;for(auto&g:settings["groups"].items())if(wide(g["id"].str())==section)for(auto&p:g["paths"].items())group.insert(pathKey(wide(p.str())));for(auto&e:catalog){bool ok=section==L"全部"||section==e.category||section==L"收藏"&&favorites.count(pathKey(e.path))||section==L"最近"&&settings["lastOpened"].has(utf8(e.path))||group.count(pathKey(e.path));if(ok&&(query.empty()||vaultmeta::matchScore(e.name,query)>0))visible.push_back(e);}auto mode=settings["sortMode"].str("name");if(section==L"最近")std::sort(visible.begin(),visible.end(),[&](const Entry&a,const Entry&b){return settings["lastOpened"][utf8(a.path)].num()>settings["lastOpened"][utf8(b.path)].num();});else if(mode!="name")std::stable_sort(visible.begin(),visible.end(),[&](const Entry&a,const Entry&b){if(a.folder!=b.folder)return a.folder;if(mode=="size")return a.size>b.size;if(mode=="mtime")return a.modified>b.modified;return a.category<b.category;});if(section==L"最近"&&visible.size()>(size_t)settings["recentLimit"].num(12))visible.resize((size_t)settings["recentLimit"].num(12));if(!query.empty()&&(section==L"全部"||section==L"最近")){std::stable_sort(visible.begin(),visible.end(),[&](const Entry&a,const Entry&b){return vaultmeta::matchScore(a.name,query)>vaultmeta::matchScore(b.name,query);});}if(section==L"全部"&&!query.empty()){auto smart=collectSmartResults(query);if(smartLocalAppliedKey==smartLocalKey(query))for(auto&s:smartLocalResults)smart.push_back(s);std::set<std::wstring> smartPaths;for(auto&s:smart){bool dup=false;for(auto&v:visible)if(!v.path.empty()&&v.path==s.path){dup=true;break;}if(!dup&&smartPaths.insert(s.path).second)visible.push_back(std::move(s));}std::stable_sort(visible.begin(),visible.end(),[&](const Entry&a,const Entry&b){bool as=a.path.rfind(L"cmd:",0)==0||a.path.rfind(L"url:",0)==0||a.path.rfind(L"calc:",0)==0||a.path.rfind(L"plugin:",0)==0||a.path.rfind(L"info:",0)==0||a.path.rfind(L"pitem:",0)==0||a.path.rfind(L"uiaction:",0)==0||a.category==L"文件索引";bool bs=b.path.rfind(L"cmd:",0)==0||b.path.rfind(L"url:",0)==0||b.path.rfind(L"calc:",0)==0||b.path.rfind(L"plugin:",0)==0||b.path.rfind(L"info:",0)==0||b.path.rfind(L"pitem:",0)==0||b.path.rfind(L"uiaction:",0)==0||b.category==L"文件索引";return as&&!bs;});}
        panelScroll=0;selected=visible.empty()?-1:0;paint(panel);}
    void drawIcon(Surface&s,const std::wstring&p,D2D1_RECT_F r){if(p.rfind(L"pitem:",0)==0||p.rfind(L"uiaction:",0)==0){s.fill(r,accent(.14f),10);s.text(L"◆",r,20,accent(),true,DWRITE_TEXT_ALIGNMENT_CENTER);return;}auto b=icon(p);if(b)s.imageHighQuality(b,r);else{s.fill(r,color(.62f,.80f,.95f,.70f),10);s.text(fs::path(p).stem().wstring().substr(0,1),r,20,color(.21f,.40f,.60f),true,DWRITE_TEXT_ALIGNMENT_CENTER);}}
    void drawIconAlpha(Surface&s,const std::wstring&p,D2D1_RECT_F r,float alpha){auto b=icon(p);if(b)s.imageHighQuality(b,r,alpha);else{s.fill(r,color(.62f,.80f,.95f,.70f*alpha),10);s.text(fs::path(p).stem().wstring().substr(0,1),r,20,color(.21f,.40f,.60f,alpha),true,DWRITE_TEXT_ALIGNMENT_CENTER);}}
    void dragTick(){
        if(!screen().dragging){KillTimer(screen().dock.h,5);return;}
        screen().dragMix+=(1.f-screen().dragMix)*.30f;
        if(std::abs(screen().dragMix-1.f)<.01f)screen().dragMix=1.f;
        paint(screen().dock);
    }
    void drawDockDragOverlay(Surface&s){
        if(!screen().dragging||screen().drag<0||screen().drag>=(int)screen().items.size())return;
        auto&item=screen().items[screen().drag];
        auto slot=item.hit;
        s.fill(slot,color(.10f,.33f,.52f,.24f),10);
        float base=std::max(24.f,std::min(slot.right-slot.left-10.f,slot.bottom-slot.top-12.f));
        float size=base*(1.08f+.12f*screen().dragMix);
        float cx=screen().dragX,top=std::clamp(screen().dragY-size*.72f,slot.top-30.f,slot.bottom-size*.15f);
        auto floating=box(cx-size/2,top,size,size);
        s.fill(box(floating.left-6,floating.top-6,floating.right+6,floating.bottom+6),accent(.18f+.16f*screen().dragMix),13);
        s.stroke(box(floating.left-6,floating.top-6,floating.right+6,floating.bottom+6),accent(.78f),13,1.2f);
        drawIcon(s,item.path,floating);
        if(screen().dragPanelHovered){s.fill(screen().dockPanelHit,accent(.30f+.12f*screen().dragMix),10);s.stroke(screen().dockPanelHit,accent(.90f),10,1.5f);}
        if(screen().recycleHovered){s.fill(screen().dockRecycleHit,accent(.30f+.12f*screen().dragMix),11);s.stroke(screen().dockRecycleHit,accent(.90f),11,1.5f);}
    }
    void paint(Window&w){DisplayScope displayScope(*this,displayFor(w));if(systemSuspended||!w.h||!w.surface||!IsWindowVisible(w.h))return;try{auto&s=*w.surface;if(w.kind==3){drawAnimation(s);return;}s.begin();if(w.kind==0){drawDock(s);drawDockDragOverlay(s);syncDockRegion();}else if(w.kind==1)drawTop(s);else if(w.kind==2||w.kind==4)drawPanel(s,w.kind==4);else if(w.kind==3)drawAnimation(s);else if(w.kind==5)drawOptions(s);else if(w.kind==6)drawPreview(s);else if(w.kind==7)drawNotifications(s);else if(w.kind==8)drawCalendar(s);else if(w.kind==9)drawControls(s);else if(w.kind==10)drawTray(s);else if(w.kind==11)drawOverview(s);else if(w.kind==12)drawResourcePanel(s);else if(w.kind==13)drawClipboardPanel(s);else if(w.kind==14)drawNotificationCenter(s);else if(w.kind==15)drawShelf(s);s.end();}catch(const std::exception&e){log(e.what());if(!quitting&&!systemSuspended&&!recoveryInProgress&&(displayDeviceLost()||w.surface&&w.surface->failed))scheduleDisplayRecovery(true);}}
    void syncDockRegion(){
        RECT body={},label={};
        if(screen().reveal<=.12f&&!shellDockSuppressed){
            auto r=dockRevealHandle();float scale=screen().dock.scale;body={(LONG)std::floor(r.left*scale),(LONG)std::floor(r.top*scale),(LONG)std::ceil(r.right*scale),(LONG)std::ceil(r.bottom*scale)};
        }else if(screen().reveal>.01f){
            auto r=dockRect();float liftTop=screen().dragging?35.f*screen().dragMix:18.f*screen().hoverMix;body={(LONG)std::floor(r.left*screen().dock.scale),(LONG)std::floor((r.top-liftTop)*screen().dock.scale),(LONG)std::ceil(r.right*screen().dock.scale),(LONG)std::ceil(r.bottom*screen().dock.scale)};
            if(screen().hover>=0&&screen().hover<(int)screen().items.size()&&screen().hoverMix>.5f){auto&i=screen().items[screen().hover];float cx=(i.hit.left+i.hit.right)/2,tw=std::min(220.f,std::max(62.f,(float)(i.name.size()+progressLabel(i).size())*11+20));float y=r.bottom-iconSize()-64;label={(LONG)std::floor((cx-tw/2)*screen().dock.scale),(LONG)std::floor(y*screen().dock.scale),(LONG)std::ceil((cx+tw/2)*screen().dock.scale),(LONG)std::ceil((y+26)*screen().dock.scale)};}
        }
        if(EqualRect(&body,&screen().dockRegionRect)&&EqualRect(&label,&screen().dockLabelRect))return;
        int curve=(int)(40*screen().dock.scale);HRGN region=CreateRoundRectRgn(body.left,body.top,body.right,body.bottom,curve,curve);
        if(label.right>label.left){HRGN tip=CreateRoundRectRgn(label.left,label.top,label.right,label.bottom,14,14);CombineRgn(region,region,tip,RGN_OR);DeleteObject(tip);}
        if(!SetWindowRgn(screen().dock.h,region,FALSE)){DeleteObject(region);return;}screen().dockRegionRect=body;screen().dockLabelRect=label;
    }
    // Three left buttons, three separators, and the remaining tray button.
    float dockContentWidth()const{return (screen().items.size()+1)*(iconSize()+10)+5*(38.f+4)+12+14+14+34+4;}
    float dockWidth()const{return std::min(screen().dock.surface->width()-24,dockContentWidth()+28);}
    D2D1_RECT_F dockRect()const{float w=dockWidth(),h=iconSize()+25.f;float y=screen().dock.surface->height()-h-8+(1-screen().reveal)*(h+12);return box((screen().dock.surface->width()-w)/2,y,w,h);}
    static constexpr uint64_t dockPressDuration=200;
    void pressDockIcon(const std::wstring& path){
        if(!motion())return;
        screen().pressedPath=path;
        screen().pressStarted=now();
        paint(screen().dock);
        pacing(true);
    }
    void drawDock(Surface&s){if(screen().reveal<=.12f&&!shellDockSuppressed){auto r=dockRevealHandle();s.fill(box(r.left+12,r.top+4,44,3),color(.68f,.81f,.89f,.78f),2);}
        auto r=dockRect();s.glass(r,20,.14f+.003f*std::clamp((float)settings["dockTint"].num(46),0.f,100.f));float base=(float)iconSize(),step=base+10,w=r.right-r.left;float scale=std::min(1.f,(w-28)/dockContentWidth());step*=scale;base*=scale;float x=r.left+14,y=r.bottom-base-15;
        auto system=[&](int kind,float width){auto hit=box(x,y-1,width,base+7);if(contains(hit,(cursor.x-windowX(screen().dock))/screen().dock.scale,(cursor.y-windowY(screen().dock))/screen().dock.scale))s.fill(hit,color(1,1,1,.45f),9);if(kind<3){float side=std::min(34*scale,base*.9f);dockArtwork.draw(s,box(x+(width-side)/2,y+(base-side)/2,side,side),static_cast<DockGlyph>(kind));}else if(kind==4)s.symbol(0xE80F,box(x,y+(base-26*scale)/2,width,26*scale),(int)(22*scale),accent());else if(kind==5)s.symbol(0xE753,box(x,y+(base-26*scale)/2,width,26*scale),(int)(22*scale),accent());else s.text(L"⌃",hit,20,accent(),true,DWRITE_TEXT_ALIGNMENT_CENTER);if(kind==4||kind==5)s.text(kind==4?L"桌面":L"天气",box(x,y+base-3,width,16),9,color(.15f,.31f,.44f),false,DWRITE_TEXT_ALIGNMENT_CENTER);x+=width+4*scale;return hit;};screen().dockStartHit=system(0,38*scale);screen().dockPanelHit=system(1,38*scale);screen().dockLaunchpadHit=system(2,38*scale);screen().dockWeatherHit=system(5,38*scale);s.line(x+1,r.top+13,x+1,r.bottom-13,color(.42f,.63f,.80f,.35f));x+=12*scale;
        for(size_t j=0;j<screen().items.size();++j){auto&i=screen().items[j];auto h=box(x,y-18,step,base+35);i.hit=h;float cx=x+step/2,mouse=(cursor.x-windowX(screen().dock))/screen().dock.scale;float influence=flag("dockMagnify")?std::max(0.f,1-std::abs(mouse-cx)/(step*2.1f))*screen().hoverMix:0;float size=base*(1+.28f*influence);bool a=std::any_of(i.windows.begin(),i.windows.end(),[](const Task&t){return t.active;});if(a)s.fill(box(cx-base/2-3,y-2,base+6,base+7),color(.5f,.75f,.95f,.25f),10);if(i.path==screen().pressedPath&&!screen().pressedPath.empty()){
                float t=std::min(1.f,(now()-screen().pressStarted)/(float)dockPressDuration);
                float remaining=1.f-t;
                size*=1.f-.16f*remaining*remaining;
            }
            auto iconRect=box(cx-size/2,y+base-size,size,size);
            drawIcon(s,i.path,iconRect);drawDockProgress(s,i,iconRect);drawDockBadge(s,i,iconRect);if(!i.windows.empty())s.fill(box(cx-2,r.bottom-8,4,3),a?accent():color(.35f,.51f,.63f,.75f),2);if((int)j==screen().hover&&screen().hoverMix>.5f){float tw=std::min(220.f,std::max(62.f,(float)(i.name.size()+progressLabel(i).size())*11+20));s.glass(box(cx-tw/2,y-49,tw,26),7);s.text(i.name+progressLabel(i),box(cx-tw/2+6,y-49,tw-12,26),11,color(.14f,.26f,.36f),false,DWRITE_TEXT_ALIGNMENT_CENTER);}x+=step;}
        s.line(x+4,r.top+13,x+4,r.bottom-13,color(.42f,.63f,.80f,.35f));x+=14*scale;screen().dockRecycleHit=box(x,y-18,step,base+35);float recycleCx=x+step/2,mouse=(cursor.x-windowX(screen().dock))/screen().dock.scale;float recycleInfluence=flag("dockMagnify")?std::max(0.f,1-std::abs(mouse-recycleCx)/(step*2.1f))*screen().hoverMix:0;auto recycleIcon=recycleFull?recycleFullIcon.Get():recycleEmptyIcon.Get();float recycleSize=base*(1+.28f*recycleInfluence);if(screen().recycleHovered)s.fill(box(recycleCx-base/2-3,y-2,base+6,base+7),color(.5f,.75f,.95f,.25f),10);if(recycleIcon)s.imageHighQuality(recycleIcon,box(recycleCx-recycleSize/2,y+base-recycleSize,recycleSize,recycleSize));else s.symbol(0xE74D,box(recycleCx-recycleSize/2,y+base-recycleSize,recycleSize,recycleSize),24,accent());if(screen().recycleHovered&&screen().hoverMix>.5f){std::wstring label=recycleQueryOk?L"回收站 · "+std::to_wstring(recycleItems)+L" 个项目":L"回收站";float tw=std::min(220.f,std::max(62.f,(float)label.size()*11+20));s.glass(box(recycleCx-tw/2,y-49,tw,26),7);s.text(label,box(recycleCx-tw/2+6,y-49,tw-12,26),11,color(.14f,.26f,.36f),false,DWRITE_TEXT_ALIGNMENT_CENTER);}x+=step;s.line(x+4,r.top+13,x+4,r.bottom-13,color(.42f,.63f,.80f,.35f));x+=14*scale;screen().dockDesktopHit=system(4,38*scale);s.line(x+4,r.top+13,x+4,r.bottom-13,color(.42f,.63f,.80f,.35f));x+=14*scale;screen().dockTrayHit=system(3,34*scale);
    }
    int windowX(Window&w){RECT r;GetWindowRect(w.h,&r);return r.left;}int windowY(Window&w){RECT r;GetWindowRect(w.h,&r);return r.top;}
    struct TopbarAreas { D2D1_RECT_F weather,input,manager,tray,controls,clock,resources,clipboard,desktop,notices,wifi,bluetooth,shelf,cornerLeft,cornerRight; };
    TopbarAreas topbarAreas(float width)const{
        const bool compact=width<680;
        const float gap=width<480?4.f:compact?8.f:14.f;
        float right=width-(compact?6.f:12.f);
        auto take=[&](float size){
            auto area=box(right-size,0,size,30);
            right=area.left-gap;
            return area;
        };
        TopbarAreas a;
        a.clock=take(compact?43.f:112.f);
        a.controls=take(compact?32.f:56.f);
        a.tray=take(compact?32.f:42.f);
        a.desktop=width>=760.f&&settings["topbarShowDesktop"].boolean(true)?take(compact?32.f:68.f):D2D1::RectF(0,0,0,0);
        a.notices=width>=1000.f&&settings["topbarShowNotices"].boolean(true)?take(38.f):D2D1::RectF(0,0,0,0);
        a.wifi=width>=1280.f&&settings["topbarShowConnectivity"].boolean(true)?take(34.f):D2D1::RectF(0,0,0,0);
        a.bluetooth=width>=1280.f&&settings["topbarShowConnectivity"].boolean(true)?take(34.f):D2D1::RectF(0,0,0,0);
        a.shelf=width>=1040.f&&settings["topbarShowShelf"].boolean(true)?take(42.f):D2D1::RectF(0,0,0,0);
        a.resources=flag("topbarResources")?take(compact?78.f:194.f):D2D1::RectF(0,0,0,0);
        a.clipboard=flag("clipboardHistoryEnabled")?take(compact?34.f:58.f):D2D1::RectF(0,0,0,0);
        a.manager=D2D1::RectF(0,0,0,0);
        a.input=take(compact?38.f:48.f);
        a.weather=take(std::clamp(right-44.f,0.f,185.f));
        a.cornerLeft=box(0,0,14,30);a.cornerRight=box(width-14,0,14,30);
        return a;
    }
    std::wstring topWeatherText()const{
        auto location=settings["weatherLocation"].str();
        if(location.empty())return L"设置天气";
        if(weather["ok"].boolean()&&weather["location"].str()==location){
            std::wstring summary=wide(weather["city"].str(location))+L"  "+std::to_wstring((int)std::lround(weather["temperature"].num()))+L"°C  "+wide(weather["description"].str());
            if(weather["fetchedAt"].num()<timestamp()-3600000)summary+=L" · 上次";
            return summary;
        }
        return wide(location)+(weatherBusy?L" · 更新中":L" · 暂无天气");
    }
    void sampleCpu(uint64_t n){
        if(n-cpuSampleAt<1000||!flag("topbarEnabled"))return;
        auto displays=shellDisplays();
        if(std::none_of(displays.begin(),displays.end(),[](auto*d){return IsWindowVisible(d->top.h);}))return;
        FILETIME idle,kernel,user;
        auto ticks=[](FILETIME t){return ((uint64_t)t.dwHighDateTime<<32)|t.dwLowDateTime;};
        bool continuous=cpuSampleAt&&n-cpuSampleAt<4000;
        cpuSampleAt=n;
        if(!GetSystemTimes(&idle,&kernel,&user)){cpuTotal=0;cpuCount=0;return;}
        uint64_t total=ticks(kernel)+ticks(user),idleTime=ticks(idle);
        if(continuous&&cpuTotal&&total>cpuTotal&&idleTime>=cpuIdle){
            uint64_t elapsed=total-cpuTotal,busy=elapsed-std::min(elapsed,idleTime-cpuIdle);
            if(cpuCount==CpuHistorySize){std::move(cpuSamples+1,cpuSamples+CpuHistorySize,cpuSamples);--cpuCount;}
            cpuSamples[cpuCount++]=(int)std::lround(100.0*busy/elapsed);
        }else cpuCount=0;
        cpuTotal=total;cpuIdle=idleTime;
        for(auto*d:displays)if(IsWindowVisible(d->top.h))paint(d->top);
    }
    void drawCpu(Surface&s,D2D1_RECT_F area){
        bool compact=area.right-area.left<80;
        float chartWidth=area.right-area.left-(compact?33.f:60.f)-4;
        auto graph=box(area.left+2,6,chartWidth,17);
        s.fill(graph,accent(.10f),3);
        float step=(chartWidth-2)/(CpuHistorySize-1);
        float x=graph.right-1-(cpuCount-1)*step;
        for(int i=1;i<cpuCount;++i){
            s.line(x,graph.bottom-1-15*cpuSamples[i-1]/100.f,x+step,graph.bottom-1-15*cpuSamples[i]/100.f,color(.13f,.42f,.63f),1.4f);
            x+=step;
        }
        auto value=cpuCount?std::to_wstring(cpuSamples[cpuCount-1])+L"%":L"–";
        s.text(compact?value:L"CPU "+value,D2D1::RectF(graph.right+2,0,area.right,30),11,color(.17f,.31f,.44f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
    }
    void drawTop(Surface&s){
        float width=s.width();auto a=topbarAreas(width);
        s.fill(box(0,0,width,30),color(.87f,.95f,.995f,.95f));s.line(0,29,width,29,color(1,1,1,.8f));
        dockArtwork.draw(s,box(14,5,20,20),DockGlyph::Warehouse);
        HWND h=screenActive();std::wstring name=h&&IsWindow(h)?fs::path(exeOf(h)).stem().wstring():L"访达";
        if(a.weather.left>55)s.text(name,box(48,0,std::min(145.f,a.weather.left-50),30),12,color(.14f,.26f,.36f),true);
        if(a.weather.left>370)s.text(L"文件      编辑      窗口",box(200,0,170,30),12);
        if(h&&a.weather.left>456)s.text(titleOf(h),box(390,0,a.weather.left-398,30),11,color(.38f,.53f,.64f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        auto label=[&](const std::wstring& text,D2D1_RECT_F r){s.text(text,r,11,color(.17f,.31f,.44f),false,DWRITE_TEXT_ALIGNMENT_CENTER);};
        label(topWeatherText(),a.weather);drawInputIndicator(s);
        label(L"托盘",a.tray);
        if(a.desktop.right>a.desktop.left)label((a.desktop.right-a.desktop.left)<48.f?L"桌":L"显示桌面",a.desktop);
        drawResourceCapsule(s,a.resources);drawClipboardButton(s,a.clipboard);drawShelfButton(s,a.shelf);
        if(a.wifi.right>a.wifi.left)s.symbol(0xE701,a.wifi,14,wifi["on"].boolean()?accent():color(.17f,.31f,.44f));
        if(a.bluetooth.right>a.bluetooth.left)s.symbol(0xE702,a.bluetooth,14,quick["bluetooth"]["on"].boolean()?accent():color(.17f,.31f,.44f));
        if(a.notices.right>a.notices.left){
            bool any=!notices.empty();
            bool unread=hasUnreadNotices();
            auto noticeColor=unread?color(.88f,.27f,.30f):any?accent():color(.17f,.31f,.44f);
            std::wstring noticeLabel=unread?std::to_wstring(std::min(pendingNoticeCount(),99)):any?std::to_wstring(std::min<size_t>(notices.size(),99)):L"通知";
            s.text(noticeLabel,a.notices,10,noticeColor,unread||any,DWRITE_TEXT_ALIGNMENT_CENTER);
            if(unread){
                // Persistent unread dot: survives closing the toast card with X until
                // the source app is opened/foregrounded, the notice is opened, or it is
                // removed in the notification center.
                auto dot=box(a.notices.right-11.f,2.5f,6.5f,6.5f);
                s.fill(dot,color(.93f,.24f,.31f),3.25f);s.stroke(dot,color(1,1,1,.95f),3.25f,1.f);
            }
        }
        s.line(4,11,9,15,color(.42f,.58f,.70f,.72f),1.4f);s.line(9,15,4,19,color(.42f,.58f,.70f,.72f),1.4f);
        s.line(width-4,11,width-9,15,color(.42f,.58f,.70f,.72f),1.4f);s.line(width-9,15,width-4,19,color(.42f,.58f,.70f,.72f),1.4f);
        SYSTEM_POWER_STATUS power={};GetSystemPowerStatus(&power);
        auto battery=width>=680&&power.BatteryFlag!=128&&power.BatteryLifePercent<=100?std::to_wstring(power.BatteryLifePercent)+L"%":L"";
        label(battery.empty()?L"控制":L"♪  "+battery,a.controls);
        SYSTEMTIME st;GetLocalTime(&st);wchar_t time[45];
        if(width<680)swprintf_s(time,L"%02d:%02d",st.wHour,st.wMinute);
        else swprintf_s(time,L"%02d月%02d日  %02d:%02d",st.wMonth,st.wDay,st.wHour,st.wMinute);
        label(time,a.clock);
    }
    D2D1_RECT_F inputHit(){auto r=topbarAreas(screen().top.surface->width()).input;r.top=3;r.bottom=27;return r;}
    void drawInputIndicator(Surface&s){auto r=inputHit();s.fill(r,accent(.10f),7);s.stroke(r,color(1,1,1,.48f),7);s.text(inputStatus.label,box(r.left+3,r.top,28,24),12,color(.17f,.31f,.44f),true,DWRITE_TEXT_ALIGNMENT_CENTER);s.text(L"⌄",box(r.right-15,r.top,12,23),10,color(.31f,.47f,.59f),false,DWRITE_TEXT_ALIGNMENT_CENTER);}
    void refreshInputStatus(uint64_t n,HWND foreground){
        if(inputBusy||!flag("topbarEnabled")||!screen().topShown||n-lastInputPoll<650)return;
        HWND owner=foreground&&!appWindow(foreground)?foreground:active;if(!IsWindow(owner))return;
        inputBusy=true;lastInputPoll=n;
        worker.add([this,owner]{auto value=readInputStatus(owner);post([this,value]{
            inputBusy=false;HWND foreground=GetForegroundWindow();HWND current=foreground&&!appWindow(foreground)?foreground:active;
            if(current!=value.owner){lastInputPoll=0;return;}
            bool changed=value.label!=inputStatus.label;inputStatus=value;if(changed)paintShells();
        });});
    }
    std::vector<std::pair<std::wstring,std::wstring>> sections(){std::vector<std::pair<std::wstring,std::wstring>> a={{L"全部",L"全部项目"},{L"收藏",L"收藏"},{L"最近",L"最近打开"},{L"应用",L"应用与快捷方式"},{L"文件夹",L"文件夹"},{L"文档",L"文档"},{L"图片",L"图片"},{L"影音",L"影音"},{L"压缩包",L"压缩包"},{L"其他",L"其他"}};for(auto&g:settings["groups"].items())a.emplace_back(wide(g["id"].str()),wide(g["name"].str()));return a;}
    void searchWinShun(){if(!winShunUriInstalled())return;try{launch(winShunSearchUri(query));hidePanel();}catch(const std::exception&e){message(wide(e.what()));}}
    void drawPanel(Surface&s,bool folder){if(!folder&&launchpad){drawLaunchpad(s);return;}float w=s.width(),h=s.height();s.contentGlass((float)settings["panelOpacity"].num(.8),!folder);auto&hits=panelHits[folder?4:2];hits.clear();auto&grid=gridHits[folder?4:2];grid.clear();
        auto button=[&](D2D1_RECT_F r,std::wstring t,std::function<void()>f){s.fill(r,color(.88f,.96f,1,.74f),7);s.text(t,r,11,color(.19f,.36f,.51f),false,DWRITE_TEXT_ALIGNMENT_CENTER);hits.emplace_back(r,std::move(f));};
        float tx=22;for(auto c:{color(1,.42f,.40f),color(1,.76f,.33f),color(.32f,.79f,.51f)}){s.fill(box(tx,23,12,12),c,6);tx+=20;}
        auto closeTitle=[this,folder]{if(folder)ShowWindow(stack.h,SW_HIDE);else hidePanel();};hits.emplace_back(box(17,18,19,23),closeTitle);hits.emplace_back(box(37,18,19,23),closeTitle);hits.emplace_back(box(57,18,19,23),[this]{showOptions();});
        if(!folder){
            // Opaque local backing + fallback text/caret drawn on the DComp surface.
            // In some remote/compositor states the native EDIT child is not painted;
            // previously the translucent .32 fill showed the desktop through this old search bar.
            auto field=box(302,19,std::max(120.f,w-550),32);
            bool focused=GetForegroundWindow()==panel.h;
            s.fill(field,color(.985f,.995f,1,1.f),7);
            s.stroke(field,focused?accent(.85f):color(.60f,.77f,.9f,.8f),7,focused?1.7f:1.1f);
            auto textArea=box(312,19,field.right-field.left-20,32);
            if(query.empty())s.text(L"搜索桌面、书签；> 系统命令 · f 文件索引 · = 计算",box(313,19,field.right-field.left-24,32),12,color(.42f,.55f,.66f,.95f));
            else{
                s.text(query,textArea,12,color(.14f,.26f,.36f));
                if(focused){float tw=s.measureText(query,12,false);float cw=textArea.right-textArea.left;float cx=textArea.left+std::min(std::max(0.f,tw),std::max(0.f,cw-2));s.fill(box(cx,field.top+7,1.6f,field.bottom-field.top-14),color(.14f,.28f,.40f,.95f));}
            }
            hits.emplace_back(field,[this]{if(search)SetFocus(search);});
        }s.text(folder?fs::path(stackPath).filename().wstring():L"桌面仓库",box(94,12,folder?w-350:190,40),17,color(.14f,.28f,.41f),true);
        button(box(w-42,17,26,29),L"×",[this,folder]{if(folder)ShowWindow(stack.h,SW_HIDE);else hidePanel();});
        if(folder){button(box(w-264,17,56,29),L"返回",[this]{if(pathKey(stackPath)!=pathKey(stackRoot))openStack(stackRoot,fs::path(stackPath).parent_path().wstring());});button(box(w-201,17,70,29),L"资源管理器",[this]{launch(stackPath);});button(box(w-123,17,73,29),settings["stackView"].str()=="list"?L"网格视图":L"列表视图",[this]{settings["stackView"]=settings["stackView"].str()=="list"?"grid":"list";save();paint(stack);});s.caption(stackPath,box(22,71,w-44,24),11,DWRITE_TEXT_ALIGNMENT_LEADING);}
        else {if(winShunUriInstalled())button(box(w-317,17,86,29),L"全盘搜索",[this]{searchWinShun();});button(box(w-222,17,48,29),L"刷新",[this]{scan();});button(box(w-165,17,48,29),L"排序",[this]{sortMenu();});button(box(w-108,17,48,29),L"设置",[this]{showOptions();});button(box(14,85,162,33),L"应用启动台",[this]{setPanelMode(true);});float y=126;for(auto&c:sections()){if(y>h-115)break;auto r=box(14,y,162,33);if(c.first==section)s.fill(r,accent(.16f),8);s.text(c.second,box(27,y,145,33),12,c.first==section?color(.10f,.29f,.43f):color(.17f,.32f,.44f),c.first==section);auto id=c.first;hits.emplace_back(r,[this,id]{section=id;filter();});y+=37;}button(box(18,h-105,151,30),L"＋ 新建分组",[this]{createGroup();});button(box(18,h-65,151,30),L"备份与回档",[this]{backupsMenu();});s.line(190,80,190,h-35,color(.6f,.76f,.87f,.3f));}
        auto&entries=folder?folderEntries:visible;float left=folder?20.f:208.f,topY=folder?109.f:86.f;float area=w-left-20-((!folder&&smartPreviewOpen)?342.f:0.f);bool list=folder&&settings["stackView"].str()=="list";float cellW=list?area:104.f,cellH=list?43.f:102.f;if(!folder&&settings["gridSize"].str()=="s"){cellW=89;cellH=91;}if(!folder&&settings["gridSize"].str()=="l"){cellW=124;cellH=116;}int cols=list?1:std::max(1,(int)(area/cellW));cellW=area/cols;int rows=std::max(1,(int)((h-topY-48)/cellH)),capacity=cols*rows;if(folder)stackPageSize=std::min(48,capacity);int offset=folder?stackPage*stackPageSize:panelScroll*cols;int drawCount=folder?std::min(48,capacity):capacity;int&sel=folder?stackSelected:selected;
        for(int j=0;j<drawCount&&offset+j<(int)entries.size();++j){int idx=offset+j;auto&e=entries[idx];float x=left+(j%cols)*cellW,y=topY+(j/cols)*cellH;auto r=box(x+2,y,cellW-4,cellH-5);auto zoomIt=gridZoom.find({folder?4:2,idx});float zoom=zoomIt==gridZoom.end()?0.f:zoomIt->second;grid.push_back({idx,r});if(idx==sel||zoom>0)s.fill(r,accent(.10f+.06f*zoom),9);if(list){float size=30*(1+.16f*zoom);drawIcon(s,e.path,box(x+24-size/2,y+20-size/2,size,size));s.caption(e.name,box(x+49,y+4,cellW-60,32),12,DWRITE_TEXT_ALIGNMENT_LEADING);}else{float size=48*(1+.23f*zoom);drawIcon(s,e.path,box(x+(cellW-size)/2,y+32-size/2,size,size));s.caption(e.name,box(x+4,y+61,cellW-8,29));}hits.emplace_back(r,[this,folder,idx]{if(folder){stackSelected=idx;paint(stack);}else{selected=idx;paint(panel);}});}
        if(entries.empty())s.caption(query.empty()?L"此处没有项目":L"没有找到匹配项目",box(left,topY,area,140),14);
        if(!folder&&smartPreviewOpen)drawSmartPreview(s,(sel>=0&&sel<(int)entries.size())?&entries[sel]:nullptr,w-344,86,324,h-140);
        s.line(20,h-39,w-20,h-39,color(.6f,.76f,.87f,.3f));std::wstring count=std::to_wstring(entries.size())+L" 个项目";if(folder){count+=L"   ·   "+std::to_wstring(stackPage+1)+L" / "+std::to_wstring(std::max(1,(int)((entries.size()+stackPageSize-1)/stackPageSize)));button(box(w-164,h-32,66,24),L"上一页",[this]{if(stackPage>0){--stackPage;paint(stack);}});button(box(w-90,h-32,66,24),L"下一页",[this]{if((stackPage+1)*stackPageSize<(int)folderEntries.size()){++stackPage;paint(stack);}});if(entries.size()>=2048)count+=L" · 更多项目请用资源管理器";}else count+=L"  ·  Ctrl + Alt + Space 呼出";s.text(count,box(23,h-35,w-208,30),10,color(.23f,.38f,.48f));if(now()<toastUntil)s.caption(toast,box(left,h-77,area,30),11,DWRITE_TEXT_ALIGNMENT_LEADING);
    }
#include "overview.inc"
#include "notifications.inc"
#include "toast_notifications.inc"
#include "resource_monitor.inc"
#include "clipboard_history.inc"
#include "notice_center.inc"
#include "corner_actions.inc"
#include "extensions_ui.inc"
#include "plugin_runtime.inc"
#include "plugin_ui.inc"
#include "organize.inc"
#include "organize_ui.inc"
#include "world_clock.inc"
#include "launcher_modules.inc"
#include "local_extensions.inc"
#include "jump_list.inc"
#include "task_progress.inc"
#include "popovers.inc"
#include "shelf.inc"
#include "shell_session.inc"
#include "launch_animation.inc"
#include "launchpad.inc"
#include "interaction.inc"
    void center(Window&w,int width,int height){HMONITOR m=MonitorFromPoint(cursor,MONITOR_DEFAULTTOPRIMARY);MONITORINFO mi={sizeof(mi)};GetMonitorInfoW(m,&mi);float scale=screen().dock.scale;int pw=std::min<int>((int)(width*scale),mi.rcWork.right-mi.rcWork.left-32),ph=std::min<int>((int)(height*scale),mi.rcWork.bottom-mi.rcWork.top-32);SetWindowPos(w.h,HWND_TOPMOST,(mi.rcWork.left+mi.rcWork.right-pw)/2,(mi.rcWork.top+mi.rcWork.bottom-ph)/2,pw,ph,SWP_NOACTIVATE);w.scale=GetDpiForWindow(w.h)/96.f;w.surface->scale=w.scale;w.surface->pw=0;w.surface->resize(pw,ph);}
    void presentPanel(){
        if(!panel.h||!panel.surface||systemSuspended||recoveryInProgress)return;
        HWND previous=GetForegroundWindow();
        if(previous&&!appWindow(previous)&&IsWindowVisible(previous))dialogTarget=previous;
        ShowWindow(panel.h,SW_SHOW);
        SetForegroundWindow(panel.h);
        SetFocus(search);
        paint(panel);
    }
    ComPtr<ID3D11ShaderResourceView> renderPanelFrame(){
        // Render in panel DIPs straight into the texture sampled by the flight.
        // The swap chain remains available for the real window at handoff.
        auto& surface=*panel.surface;
        RECT client={};GetClientRect(panel.h,&client);
        surface.resize(client.right,client.bottom);
        D3D11_TEXTURE2D_DESC desc={};
        desc.Width=surface.pw;desc.Height=surface.ph;desc.MipLevels=desc.ArraySize=1;
        desc.Format=DXGI_FORMAT_B8G8R8A8_UNORM;desc.SampleDesc.Count=1;
        desc.BindFlags=D3D11_BIND_SHADER_RESOURCE|D3D11_BIND_RENDER_TARGET;
        ComPtr<ID3D11Texture2D> texture;
        check(graphics.d3d->CreateTexture2D(&desc,nullptr,&texture));
        ComPtr<IDXGISurface> dxgi;check(texture.As(&dxgi));
        auto dc=surface.dc;
        const float dpi=96*surface.scale;
        auto prop=D2D1::BitmapProperties1(D2D1_BITMAP_OPTIONS_TARGET,
            D2D1::PixelFormat(desc.Format,D2D1_ALPHA_MODE_PREMULTIPLIED),dpi,dpi);
        ComPtr<ID2D1Bitmap1> frame;
        check(dc->CreateBitmapFromDxgiSurface(dxgi.Get(),&prop,&frame));
        dc->SetDpi(dpi,dpi);dc->SetTarget(frame.Get());dc->BeginDraw();
        dc->SetTransform(D2D1::Matrix3x2F::Identity());dc->Clear(color(0,0,0,0));
        try{drawPanel(surface,false);}
        catch(...){dc->EndDraw();dc->SetTarget(nullptr);throw;}
        HRESULT hr=dc->EndDraw();dc->SetTarget(nullptr);check(hr);
        ComPtr<ID3D11ShaderResourceView> view;
        check(graphics.d3d->CreateShaderResourceView(texture.Get(),nullptr,&view));
        return view;
    }
    RECT panelFlightAnchor(bool apps)const{
        auto hit=apps?screen().dockLaunchpadHit:screen().dockPanelHit;
        float scale=screen().dock.scale;
        RECT icon={(LONG)(hit.left*scale),(LONG)(hit.top*scale),(LONG)(hit.right*scale),(LONG)(hit.bottom*scale)};
        MapWindowPoints(screen().dock.h,nullptr,(POINT*)&icon,2);
        return icon;
    }
    // One shutter for the title-bar controls, Escape, Dock toggles and launch
    // hand-off. Capture before hiding: after the first frame the panel is
    // already gone, which used to make a second close look like a hard cut.
    bool hidePanel(bool animated=true){
        if(!panel.h)return false;
        if(animation.active&&animation.target==panel.h&&animation.ownPanel){
            if(!animation.closing)reversePanelFlight();
            return true;
        }
        if(!IsWindowVisible(panel.h)){ShowWindow(panel.h,SW_HIDE);return false;}
        if(animated&&motion()){
            try{
                auto view=renderPanelFrame();
                RECT bounds={};
                if(GetWindowRect(panel.h,&bounds)&&beginPanelCloseAnimation(panel,view.Get(),bounds,panelFlightAnchor(launchpad)))return true;
            }catch(const std::exception&e){
                log(std::string("panel closing: ")+e.what());
                if(animation.active&&animation.ownPanel&&animation.target==panel.h)finishAnimation();
            }
        }
        ShowWindow(panel.h,SW_HIDE);
        return false;
    }
    void togglePanel(bool apps){
        hideOverview();
        if(stack.h)ShowWindow(stack.h,SW_HIDE);
        if(animation.active&&animation.target==panel.h&&animation.ownPanel){
            if(launchpad==apps&&!systemSuspended&&!recoveryInProgress){reversePanelFlight();return;}
            settlePanelFlight();
        }
        if(panel.h&&IsWindowVisible(panel.h)){
            if(launchpad==apps)hidePanel();
            else setPanelMode(apps);
            return;
        }
        if(!panel.h){
            create(panel,1180,700,WS_EX_TOOLWINDOW|WS_EX_TOPMOST);
            search=CreateWindowExW(0,L"EDIT",L"",WS_CHILD|WS_VISIBLE|ES_AUTOHSCROLL,0,0,260,30,panel.h,(HMENU)100,GetModuleHandleW(nullptr),nullptr);
            SendMessageW(search,WM_SETFONT,(WPARAM)font,TRUE);
        }
        center(panel,std::clamp((int)settings["panelWidth"].num(1180),900,1600),710);
        // The native EDIT is only a keyboard/IME input sink kept as a 1x1 pixel inside the field; the visible white field, text and caret are drawn on the DComp surface (drawPanel / drawLaunchpad).
        MoveWindow(search,(int)(310*panel.scale),(int)(27*panel.scale),1,1,TRUE);
        setPanelMode(apps);
        if(motion()){
            try{
                // Prerender into the panel's own size before placement.
                // WM_SETFOCUS may present a frame from presentPanel below.
                auto view=renderPanelFrame();
                RECT bounds={};GetWindowRect(panel.h,&bounds);
                if(beginPanelAnimation(panel,view.Get(),bounds,panelFlightAnchor(apps)))return;
            }catch(const std::exception&e){
                log(std::string("panel opening: ")+e.what());
                if(animation.active&&animation.target==panel.h)finishAnimation();
            }
        }
        presentPanel();
    }
    void showPanel(){togglePanel(false);}
    void openStack(std::wstring rootPath,std::wstring path=L""){hideOverview();if(path.empty())path=rootPath;if(!within(rootPath,path)){message(L"文件夹链接超出堆栈范围，请在资源管理器打开");return;}if(animation.active&&animation.ownPanel)finishAnimation();if(panel.h)ShowWindow(panel.h,SW_HIDE);if(!stack.h)create(stack,860,710,WS_EX_TOOLWINDOW|WS_EX_TOPMOST);stackRoot=rootPath;stackPath=path;stackPage=0;stackSelected=0;folderEntries.clear();center(stack,860,710);ShowWindow(stack.h,SW_SHOW);SetForegroundWindow(stack.h);paint(stack);bool show=flag("showHidden");worker.add([this,path,show]{auto e=scanFolder(path,show);post([this,path,e=std::move(e)]()mutable{if(pathKey(stackPath)!=pathKey(path))return;folderEntries=std::move(e);paint(stack);});});}
    void recordAppLaunch(const std::wstring&path){auto key=utf8(path);settings["lastOpened"][key]=timestamp();settings["appLaunchCounts"][key]=settings["appLaunchCounts"][key].num(0)+1;}
    void openEntry(const Entry&e,bool folder=false){if(e.path.rfind(L"calc:",0)==0){auto text=e.path.substr(5);message(inlinecmd::copyText(text)?L"已复制："+text:L"剪贴板被占用，未能复制");paint(panel);return;}if(e.path.rfind(L"cmd:",0)==0){executeSystemCommand(e.path.substr(4));return;}if(e.path.rfind(L"url:",0)==0){try{launch(e.path.substr(4));hidePanel();}catch(const std::exception&x){message(wide(x.what()));}return;}if(e.path.rfind(L"plugin:",0)==0){togglePlugin(e.path.substr(7));filter();return;}if(e.path.rfind(L"pitem:",0)==0){pluginActivateResult(e.path);return;}if(e.path==L"uiaction:organize"){hidePanel();organizeOpenManager();return;}if(e.path==L"uiaction:plugins"){hidePanel();showOptions();optionsPluginsPage=true;optionsThemePage=false;optionsScroll=0;paint(options);return;}if(e.path.rfind(L"info:",0)==0)return;if(e.path.rfind(L"script:",0)==0){runLocalScript(e.path.substr(7));return;}if(e.path.rfind(L"snippet:",0)==0){runTextSnippet(e.path.substr(8));return;}if(folder&&e.folder){openStack(stackRoot,e.path);return;}if(folder&&!within(stackRoot,e.path)){message(L"该项目已移出堆栈，请刷新");return;}try{launchApplication(e.path);recordAppLaunch(e.path);save();if(flag("hideAfterLaunch",true)){hidePanel();ShowWindow(stack.h,SW_HIDE);}}catch(const std::exception&x){message(wide(x.what()));}}
    void toggleArray(const std::string&key,const std::wstring&p){auto&a=settings[key].items();auto it=std::find_if(a.begin(),a.end(),[&](const Json&x){return pathKey(wide(x.str()))==pathKey(p);});if(it==a.end())a.push_back(utf8(p));else a.erase(it);save();if(key=="dockPins")loadPins();else if(key=="hidden")scan();else filter();}
    bool inArray(const std::string&key,const std::wstring&p){for(auto&x:settings[key].items())if(pathKey(wide(x.str()))==pathKey(p))return true;return false;}
    int popup(Window&w,std::vector<std::pair<std::wstring,int>>rows,POINT p={LONG_MIN,LONG_MIN}){HMENU m=CreatePopupMenu();for(auto&r:rows){if(r.first.empty())AppendMenuW(m,MF_SEPARATOR,0,nullptr);else AppendMenuW(m,MF_STRING|(r.second?0:MF_GRAYED),r.second,r.first.c_str());}if(p.x==LONG_MIN)GetCursorPos(&p);menu=true;menuDisplay=screen().key;SetForegroundWindow(w.h);int id=TrackPopupMenuEx(m,TPM_RETURNCMD|TPM_RIGHTBUTTON,p.x,p.y,w.h,nullptr);DestroyMenu(m);menu=false;menuDisplay.clear();return id;}
    void sortMenu(){int id=popup(panel,{{L"按名称",1},{L"按修改时间",2},{L"按类型",3},{L"按大小",4},{L"",0},{L"小图标",5},{L"中图标",6},{L"大图标",7}});if(id>0&&id<=4){const char*m[]={"name","mtime","kind","size"};settings["sortMode"]=m[id-1];}else if(id>=5){const char*s[]={"s","m","l"};settings["gridSize"]=s[id-5];}if(id){save();filter();}}
    void entryMenu(bool folder){auto&list=folder?folderEntries:visible;int i=folder?stackSelected:selected;if(i<0||i>=(int)list.size())return;Entry e=list[i];if(e.path.rfind(L"pitem:",0)==0){pluginResultMenu(e);return;}std::vector<std::pair<std::wstring,int>> rows={{L"打开",1},{L"在资源管理器中显示",2},{inArray("favorites",e.path)?L"取消收藏":L"加入收藏",3},{inArray("dockPins",e.path)?L"从 Dock 取消固定":L"固定到 Dock",4},{L"重命名",5},{L"属性",6},{L"从整理面板隐藏",7},{L"自定义图标…",8},{hasCustomIcon(e.path)?L"恢复默认图标":L"当前使用默认图标",hasCustomIcon(e.path)?9:0}};int g=100;for(auto&x:settings["groups"].items())rows.emplace_back(L"加入分组 · "+wide(x["name"].str()),g++);int id=popup(folder?stack:panel,rows);if(id==8)chooseCustomIcon(e.path,folder?stack.h:panel.h);if(id==9)restoreCustomIcon(e.path);if(id==1)openEntry(e,folder);if(id==2)launch(L"explorer.exe",L"/select,"+quote(e.path));if(id==3)toggleArray("favorites",e.path);if(id==4)toggleArray("dockPins",e.path);if(id==5)rename(e);if(id==6){SHELLEXECUTEINFOW info={sizeof(info)};info.fMask=SEE_MASK_INVOKEIDLIST;info.lpVerb=L"properties";info.lpFile=e.path.c_str();info.nShow=SW_SHOW;ShellExecuteExW(&info);}if(id==7)toggleArray("hidden",e.path);if(id>=100){auto&groups=settings["groups"].items();if(id-100<(int)groups.size()){auto&a=groups[id-100]["paths"].items();if(std::none_of(a.begin(),a.end(),[&](const Json&p){return pathKey(wide(p.str()))==pathKey(e.path);}))a.push_back(utf8(e.path));save();filter();}}}
    std::wstring ask(std::wstring caption,std::wstring value,HWND owner=nullptr){return textPrompt(caption,value,owner?owner:panel.h?panel.h:screen().dock.h);}
    void createGroup(){auto n=ask(L"新建分组",L"我的分组");if(n.empty())return;Json g=Json::Object{};g["id"]="group-"+std::to_string(timestamp());g["name"]=utf8(n);g["icon"]="📁";g["paths"]=Json::Array{};settings["groups"].items().push_back(g);section=wide(g["id"].str());save();filter();}
    void rename(const Entry&e){auto n=ask(L"重命名",fs::path(e.path).filename().wstring());if(n.empty()||n==L"."||n==L".."||n.find_first_of(L"\\/:*?\"<>|")!=std::wstring::npos)return;auto dest=fs::path(e.path).parent_path()/n;if(!MoveFileW(e.path.c_str(),dest.c_str())){message(L"重命名失败，文件可能正在使用或名称已存在");return;}for(const char*k:{"dockPins","favorites","hidden"})for(auto&x:settings[k].items())if(pathKey(wide(x.str()))==pathKey(e.path))x=utf8(dest.wstring());for(auto&g:settings["groups"].items())for(auto&x:g["paths"].items())if(pathKey(wide(x.str()))==pathKey(e.path))x=utf8(dest.wstring());save();scan();}
    void showOptions(){optionsScroll=0;optionsThemePage=false;optionsPluginsPage=false;optionsOrganizePage=false;settlePanelFlight();if(!options.h)create(options,620,670,WS_EX_TOOLWINDOW|WS_EX_TOPMOST);center(options,650,810);ShowWindow(options.h,SW_SHOW);SetForegroundWindow(options.h);paint(options);}
    void drawOptions(Surface&s){if(optionsThemePage){drawThemeGallery(s);return;}if(optionsPluginsPage){drawPluginManager(s);return;}if(optionsOrganizePage){drawOrganizePage(s);return;}float w=s.width(),h=s.height();s.glass(box(1,1,w-2,h-2),17,.99f);optionHits.clear();auto organizeTop=box(w-356,16,76,30);s.fill(organizeTop,accent(.14f),8);s.text(L"整理 ›",organizeTop,11,color(.2f,.37f,.52f),true,DWRITE_TEXT_ALIGNMENT_CENTER);auto pluginTop=box(w-272,16,76,30);s.fill(pluginTop,accent(.14f),8);s.text(L"插件 ›",pluginTop,11,color(.2f,.37f,.52f),true,DWRITE_TEXT_ALIGNMENT_CENTER);auto themeTop=box(w-188,16,132,30);s.fill(themeTop,accent(.14f),8);s.text(L"主题 ›",themeTop,11,color(.2f,.37f,.52f),true,DWRITE_TEXT_ALIGNMENT_CENTER);s.text(L"桌面仓库 · 设置",box(25,15,w-80,40),20,color(.14f,.28f,.41f),true);s.text(L"×",box(w-45,16,30,30),20);optionHits.emplace_back(box(w-50,12,40,40),[this]{ShowWindow(options.h,SW_HIDE);});s.dc->PushAxisAlignedClip(box(18,68,w-36,std::max(1.f,h-139)),D2D1_ANTIALIAS_MODE_PER_PRIMITIVE);s.dc->SetTransform(D2D1::Matrix3x2F::Translation(0,(float)-optionsScroll));float y=72;auto toggle=[&](std::wstring label,std::string k,std::function<void()>change={}){auto r=box(22,y,w-44,31);s.text(label,box(28,y,w-110,31),12);auto x=box(w-77,y+6,40,20);s.fill(x,flag(k)?accent():color(.67f,.76f,.83f),10);s.fillRaw(box(flag(k)?w-58:w-75,y+8,16,16),color(1,1,1),8);optionHits.emplace_back(r,[this,k,change]{settings[k]=!flag(k);save();if(change)change();paint(options);});y+=37;};
        toggle(L"开机启动", "autoLaunch",[this]{autoLaunch();});toggle(L"隐藏 Windows 任务栏", "dockReplaceTaskbar",[this]{syncSystem();chooseMonitor(true);});toggle(L"Dock 自动隐藏", "dockAutoHide");toggle(L"远程兼容模式（常驻 Dock，暂停动画）", "remoteCompatibility",[this]{lastRemoteCheck=0;updateRemoteMode(now());});toggle(L"有窗口遮挡时智能隐藏", "dockSmartHide");toggle(L"图标悬停放大", "dockMagnify");toggle(L"Dock 显示任务进度", "dockTaskProgress",[this]{clearTaskProgress();paintShells();});toggle(L"显示其他虚拟桌面的窗口", "showAllVirtualDesktops",[this]{refreshTasks();});toggle(L"顶部栏显示资源占用（CPU / 内存）", "topbarResources",[this]{sampleResources(now(),true);paintShells();});toggle(L"记录剪贴板历史（顶部栏按钮 / Ctrl+Alt+V）", "clipboardHistoryEnabled",[this]{syncClipboardListener();paintShells();paint(panel);});toggle(L"窗口打开、收起与恢复的神奇效果", "dockGenie");toggle(L"显示顶部菜单栏", "topbarEnabled",[this]{for(auto*d:shellDisplays())ShowWindow(d->top.h,flag("topbarEnabled")?SW_SHOWNOACTIVATE:SW_HIDE);syncSystem();});toggle(L"多屏独立 Dock 与顶栏", "multiDisplayShell",[this]{reconcileDisplays();merge();syncSystem();});toggle(L"运行窗口只显示在所属屏幕", "dockLocalWindows",[this]{merge();});if(!flag("multiDisplayShell",true))toggle(L"Dock 跟随鼠标所在屏幕", "dockFollowCursor");toggle(L"隐藏系统桌面图标", "hideDesktopIcons",[this]{if(!safe)helper(flag("hideDesktopIcons")&&!remoteMode?L"hide":L"show");});toggle(L"退出时恢复桌面图标", "restoreIconsOnQuit");toggle(L"显示隐藏项目", "showHidden",[this]{scan();});
        y+=3;s.text(L"图标大小",box(28,y,100,30),12);for(int j=0;j<5;++j){int size=32+j*8;auto r=box(144+j*65.f,y,57,29);s.fill(r,iconSize()==size?accent(.20f):color(.8f,.9f,.98f,.5f),7);s.text(std::to_wstring(size),r,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);optionHits.emplace_back(r,[this,size]{settings["dockIconSize"]=size;save();paintShells();paint(options);});}y+=39;s.text(L"主题与外观",box(28,y,100,30),12);auto themeBtn=box(w-272,y+2,236,28);s.fill(themeBtn,accent(.16f),8);s.text(wide(dvtheme::active().name)+L"  ›",themeBtn,11,color(.20f,.37f,.52f),true,DWRITE_TEXT_ALIGNMENT_CENTER);optionHits.emplace_back(themeBtn,[this]{optionsThemePage=true;optionsPluginsPage=false;optionsOrganizePage=false;optionsScroll=0;paint(options);});y+=39;
        s.text(L"托盘方式",box(28,y,90,30),12);const char*modes[]={"host","native","custom"};const wchar_t*labels[]={L"独立宿主",L"系统托盘",L"兼容托盘"};for(int i=0;i<3;++i){auto r=box(144+i*125.f,y,115,29);s.fill(r,settings["trayPanel"].str()==modes[i]?accent(.20f):color(.8f,.9f,.98f,.5f),7);s.text(labels[i],r,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);auto m=std::string(modes[i]);optionHits.emplace_back(r,[this,m]{settings["trayPanel"]=m;save();syncSystem();paint(options);});}
        y+=39;s.text(L"快捷操作与配置",box(28,y,w-80,26),13,color(.17f,.32f,.45f),true);y+=32;
        auto settingRow=[&](const std::wstring& title,const std::wstring& value,std::function<void()>fn){
            auto r=box(22,y,w-44,32);s.fill(r,color(.8f,.9f,.98f,.32f),7);s.text(title,box(32,y,260,32),12,color(.2f,.37f,.52f));
            s.text(value,box(w-330,y,294,32),11,accent(),true,DWRITE_TEXT_ALIGNMENT_TRAILING);
            optionHits.emplace_back(r,std::move(fn));y+=37;
        };
        settingRow(L"主搜索热键（点击切换）",wide(settings["hotkey"].str("Control+Alt+Space")),[this]{cycleHotkeyPreset();});
        settingRow(L"左上角动作（点击切换）",cornerActionLabel(settings["cornerLeftAction"].str("launcher")),[this]{cycleCornerAction(true);});
        settingRow(L"右上角动作（点击切换）",cornerActionLabel(settings["cornerRightAction"].str("desktop")),[this]{cycleCornerAction(false);});
        toggle(L"顶部栏显示「显示桌面」模块", "topbarShowDesktop",[this]{paintShells();});
        toggle(L"顶部栏显示通知入口", "topbarShowNotices",[this]{paintShells();});
        toggle(L"顶部栏显示 Wi-Fi / 蓝牙快捷图标", "topbarShowConnectivity",[this]{paintShells();});
        toggle(L"不记录密码管理器复制的剪贴板（KeePass / 1Password / Bitwarden 等）", "clipboardSkipPasswordManagers",[this]{paint(options);});
        y+=6;s.text(L"Profile / 诊断",box(28,y,w-80,24),12,color(.2f,.37f,.52f),true);y+=30;
        {float bw=(w-44-16)/3;for(int i=0;i<3;++i){auto r=box(22+i*(bw+8),y,bw,31);s.fill(r,color(.8f,.9f,.98f,.55f),7);s.text(i==0?L"Profile / 主题包…":i==1?L"复制诊断信息":L"生成诊断报告",r,11,color(.2f,.37f,.52f),false,DWRITE_TEXT_ALIGNMENT_CENTER);auto fn=[this,i]{if(i==0)profilesMenu();else showDiagnostics();};optionHits.emplace_back(r,fn);}y+=39;}
        optionsMaxScroll=std::max(0,(int)(y+36-(h-71)));for(size_t i=1;i<optionHits.size();++i){optionHits[i].first.top-=optionsScroll;optionHits[i].first.bottom-=optionsScroll;if(optionHits[i].first.bottom<=68||optionHits[i].first.top>=h-71)optionHits[i].first={};}s.dc->SetTransform(D2D1::Matrix3x2F::Identity());s.dc->PopAxisAlignedClip();optionHits.emplace_back(themeTop,[this]{optionsThemePage=true;optionsPluginsPage=false;optionsOrganizePage=false;optionsScroll=0;paint(options);});optionHits.emplace_back(pluginTop,[this]{optionsPluginsPage=true;optionsThemePage=false;optionsOrganizePage=false;optionsScroll=0;paint(options);});optionHits.emplace_back(organizeTop,[this]{organizeOpenManager();});
        s.text(L"Ctrl + Alt + Space 呼出面板   ·   右键 Dock 可固定、排列和打开窗口",box(26,h-62,w-52,23),10,color(.42f,.56f,.66f));s.text(L"诊断日志",box(26,h-36,110,25),11,accent());optionHits.emplace_back(box(20,h-40,120,32),[this]{launch((root/L"logs"/L"native.log").wstring());});s.text(L"退出并恢复桌面",box(w-170,h-36,146,25),11,accent());optionHits.emplace_back(box(w-175,h-40,155,32),[this]{shutdown(true);});}
    fs::path backup(std::wstring label){auto id=std::to_wstring(timestamp())+L"-native";fs::path dir=root/L"backups"/id;fs::create_directories(dir);atomicWrite(dir/L"settings.json",settings.dump()+"\n");Json meta=Json::Object{};meta["id"]=utf8(id);meta["label"]=utf8(label);meta["kind"]="manual";meta["createdAt"]=timestamp();meta["native"]=true;meta["hasDesktopLayout"]=false;atomicWrite(dir/L"meta.json",meta.dump());Json manifest=Json::Array{};for(auto&e:catalog){Json x=Json::Object{};x["path"]=utf8(e.path);x["name"]=utf8(e.name);x["kind"]=e.folder?"folder":"file";manifest.items().push_back(x);}atomicWrite(dir/L"desktop-manifest.json",manifest.dump());return dir;}
    void backupsMenu(){std::vector<fs::path> dirs;std::error_code ec;for(auto&i:fs::directory_iterator(root/L"backups",ec))if(i.is_directory()&&fs::exists(i.path()/L"settings.json"))dirs.push_back(i.path());std::sort(dirs.rbegin(),dirs.rend());std::vector<std::pair<std::wstring,int>> rows={{L"立即创建设置快照",1},{L"打开备份目录",2},{L"",0}};for(int i=0;i<std::min(20,(int)dirs.size());++i)rows.emplace_back(L"恢复 · "+dirs[i].filename().wstring(),100+i);int id=popup(panel,rows);if(id==1){try{backup(L"原生版手动备份");message(L"设置快照已保存");}catch(const std::exception&e){message(wide(e.what()));}}if(id==2)launch((root/L"backups").wstring());if(id>=100&&id-100<(int)dirs.size()){if(MessageBoxW(panel.h,L"恢复此快照的设置、收藏、固定项和启动台布局？恢复前会自动备份当前设置。",L"恢复设置快照",MB_OKCANCEL|MB_ICONQUESTION)!=IDOK)return;try{auto next=Json::parse(readFile(dirs[id-100]/L"settings.json"));if(!next.object())throw std::runtime_error("Invalid snapshot");backup(L"回档前设置备份");cancelAppDrag(false);settings=std::move(next);themeSyncFromSettings();refreshCustomIcons();reconcileDisplays();appLayout.read(static_cast<const Json&>(settings)["launchpadLayout"]);appFolder.clear();save();scan();autoLaunch();registerHotkey();syncSystem();ShowWindow(screen().top.h,flag("topbarEnabled")?SW_SHOWNOACTIVATE:SW_HIDE);paint(options);message(L"已恢复设置，桌面文件保持原位");}catch(const std::exception&e){message(wide(e.what()));}}}
    void focus(HWND h){
        if(!IsWindow(h)||IsHungAppWindow(h)||!IsWindowVisible(h)&&!IsIconic(h))return;
        if(IsIconic(h))ShowWindowAsync(h,SW_RESTORE);
        if(GetForegroundWindow()==h)return;
        // WS_EX_NOACTIVATE Dock windows do not necessarily receive the Windows
        // foreground lock on click. Attach to the current/target input threads for
        // the SetForegroundWindow call, then detach immediately; this mirrors the
        // proven C# helper FocusWindow fallback. Previously SetForegroundWindow could
        // be ignored, leaving a restored page behind the current app until timeout.
        HWND fg=GetForegroundWindow();DWORD fgThread=fg?GetWindowThreadProcessId(fg,nullptr):0,targetThread=GetWindowThreadProcessId(h,nullptr),cur=GetCurrentThreadId();
        bool attachFg=fgThread&&fgThread!=cur&&AttachThreadInput(cur,fgThread,TRUE)!=FALSE;
        bool attachTarget=targetThread&&targetThread!=cur&&targetThread!=fgThread&&AttachThreadInput(cur,targetThread,TRUE)!=FALSE;
        SetWindowPos(h,HWND_TOP,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE);
        SetForegroundWindow(h);
        if(attachTarget)AttachThreadInput(cur,targetThread,FALSE);
        if(attachFg)AttachThreadInput(cur,fgThread,FALSE);
        if(GetForegroundWindow()!=h){
            // Still blocked (busy owner, UAC-adjacent app, ...): fall back to the
            // C# helper's focus mode asynchronously on the existing worker.
            uint64_t n=now();
            if(focusFallbackHwnd!=h||n<focusFallbackAt||n-focusFallbackAt>400){
                focusFallbackHwnd=h;focusFallbackAt=n;AllowSetForegroundWindow(bridge.pid);long long handle=(long long)(intptr_t)h;
                worker.add([this,handle]{auto r=bridge.request(L"focus "+std::to_wstring(handle));if(r!="OK")log("focus fallback hwnd="+std::to_string(handle)+" result="+r);post([this]{refreshTasks();});},true);
            }
        }
    }
    // Minimized-window frames are the source images for the restore genie. They
    // must not compete with the single foreground "warm" frame for space: a warm
    // frame is replaced on every foreground change, while minimized frames are
    // kept until consumed or invalidated. Total memory stays bounded (<=32 MiB).
    static constexpr size_t snapshotBudget=32*1024*1024;
    static constexpr size_t snapshotMaxEntries=8;
    size_t snapshotsBytes()const{
        size_t bytes=0;
        for(auto& shot:snapshots)bytes+=shot.pixels.capacity();
        return bytes;
    }
    size_t snapshotBytes()const{return snapshotsBytes();}
    void trimSnapshots(uint64_t n=now()){
        // snapshots is newest-first. Evict only the OLDEST entries (back), and
        // never the entry that was just stored: every minimized window keeps its
        // restore frame, older ones go first when the 8-frame / 16 MiB cap is hit.
        while(snapshots.size()>snapshotMaxEntries||snapshotsBytes()>snapshotBudget){
            if(snapshots.size()<=1)break;
            auto& old=snapshots.back();wchar_t title[96]={};if(old.hwnd)GetWindowTextW(old.hwnd,title,96);
            if(n-lastSnapshotEvictLog>30000){lastSnapshotEvictLog=n;log("snapshot evicted (cap) bytes="+std::to_string(old.pixels.capacity())+" title="+utf8(title));}
            ++snapshotEvictions;snapshots.pop_back();
        }
    }
    Screenshot* snapshot(HWND h){
        if(warmShot.fresh(h))return &warmShot;
        if(IsIconic(h))for(auto&s:snapshots)if(s.valid(h))return &s;
        return nullptr;
    }
    void remember(Screenshot s){
        if(!s.valid(s.hwnd)||IsIconic(s.hwnd)||s.pixels.capacity()>snapshotBudget)return;
        // The warm frame is a single slot outside the minimized-frame budget;
        // replacing it releases the previous frame. A minimized frame is a different
        // kind of entry (valid() requires pixels; warmShot.fresh() has its own age
        // limit) so storing a warm frame never invalidates a minimized snapshot.
        warmShot=std::move(s);
    }
    RECT targetRect(HWND h){DisplayScope displayScope(*this,displayForHwnd(h));for(auto&i:screen().items)if(std::any_of(i.windows.begin(),i.windows.end(),[&](const Task&t){return t.h==h;})){auto r=i.hit;float size=(float)iconSize();int cx=(int)((r.left+r.right)/2*screen().dock.scale)+windowX(screen().dock);int y=screen().monitor.rcMonitor.bottom-(int)(size*screen().dock.scale)-20;return RECT{cx-(int)(size*screen().dock.scale/2),y,cx+(int)(size*screen().dock.scale/2),y+(int)(size*screen().dock.scale)};}int cx=(screen().monitor.rcMonitor.left+screen().monitor.rcMonitor.right)/2,y=screen().monitor.rcMonitor.bottom-65;return RECT{cx-24,y,cx+24,y+48};}
    bool motion(){return flag("dockGenie")&&!remoteMode&&!systemSuspended&&!recoveryInProgress;}
#include "animation.inc"
    void close(HWND h){if(!IsWindow(h))return;auto e=lower(fs::path(exeOf(h)).filename().wstring());if(e==L"wechat.exe"||e==L"weixin.exe"||e==L"wechatappex.exe"){minimize(h);return;}PostMessageW(h,WM_CLOSE,0,0);}
    void activateApplication(std::wstring exe,std::wstring launchPath,DWORD pid=0,std::wstring oldKey=L"",bool toggle=false){
        if(systemSuspended||recoveryInProgress)return;auto serial=recoverySerial;auto displayKey=screen().key;auto identity=pathKey(exe);if(exe.empty()||!activatingApps.insert(identity).second)return;
        AllowSetForegroundWindow(bridge.pid);
        worker.add([this,exe,launchPath,pid,oldKey,toggle,identity,serial,displayKey]{
            auto command=L"app-activate "+quote(exe)+L" "+std::to_wstring(pid)+L" "+quote(oldKey);
            auto result=parseOr(bridge.request(command+L" --dry"));
            if(result["ok"].boolean()&&result["how"].str()!="WOULD_FOCUS")result=parseOr(bridge.request(command));
            post([this,exe,launchPath,toggle,identity,result,serial,displayKey]{
                DisplayScope displayScope(*this,displayByKey(displayKey));activatingApps.erase(identity);if(serial!=recoverySerial||systemSuspended||recoveryInProgress)return;auto how=result["how"].str();log("app activation "+utf8(exe)+" "+how);
                if(result["ok"].boolean()){
                    HWND h=(HWND)(intptr_t)result["hwnd"].num();
                    if(IsWindow(h)&&pathKey(exeOf(h))==identity){
                        if(how=="WOULD_FOCUS"){
                            if(toggle&&!IsIconic(h)&&GetForegroundWindow()==h)minimize(h);else restore(h);
                        }
                    }
                    refreshTasks();return;
                }
                auto name=lower(fs::path(exe).filename().wstring());bool chat=name==L"weixin.exe"||name==L"wechat.exe"||name==L"qq.exe"||name==L"tim.exe";if(!launchPath.empty()&&(how=="NOT_RUNNING"||!chat&&(how=="NO_LIVE_TRAY"||how=="RESTORE_NOT_CONFIRMED"||how.empty()))){
                    try{launchApplication(launchPath);recordAppLaunch(launchPath);save();}catch(const std::exception&e){message(wide(e.what()));}
                }else message(L"应用仍在运行，但未能唤回主窗口。请在托盘中打开应用后重试。");
            });
        });
    }
    void openDock(int idx,bool forceNew=false){if(idx<0||idx>=(int)screen().items.size())return;DockItem i=screen().items[idx];i.windows.erase(std::remove_if(i.windows.begin(),i.windows.end(),[&](const Task&t){return !IsWindow(t.h)||!i.target.exe.empty()&&pathKey(exeOf(t.h))!=pathKey(i.target.exe);}),i.windows.end());if(i.target.folder){openStack(i.target.exe);return;}auto name=lower(fs::path(i.target.exe).filename().wstring());bool chat=name==L"weixin.exe"||name==L"wechat.exe"||name==L"qq.exe"||name==L"tim.exe";if(!forceNew&&!i.target.exe.empty()&&(chat||i.windows.empty())&&lower(fs::path(i.target.exe).extension().wstring())==L".exe"){pressDockIcon(i.path);activateApplication(i.target.exe,i.path,0,L"",true);return;}if(!forceNew&&!i.windows.empty()){if(i.windows.size()>1){std::vector<std::pair<std::wstring,int>> rows;for(size_t j=0;j<i.windows.size();++j)rows.emplace_back((i.windows[j].minimized?L"▱  ":L"▣  ")+i.windows[j].title,(int)j+1);int id=popup(screen().dock,rows);if(id>0){Task t=i.windows[id-1];restore(t.h);}return;}auto t=i.windows[0];if(IsIconic(t.h))restore(t.h);else if(GetForegroundWindow()==t.h)minimize(t.h);else restore(t.h);return;}pressDockIcon(i.path);try{launchApplication(i.path);recordAppLaunch(i.path);save();}catch(const std::exception&e){message(wide(e.what()));}}
#include "shell_actions.inc"
    void dockMenu(int idx){if(idx<0||idx>=(int)screen().items.size()){int id=popup(screen().dock,{{L"打开桌面仓库",1},{L"应用启动台",6},{L"窗口总览\tCtrl+Alt+Shift+W",8},{L"天气",9},{L"窗口预览延迟…",10},{L"Windows 开始菜单",7},{L"设置",2},{L"任务管理器",3},{L"显示桌面",4},{L"退出并恢复系统桌面",5}});if(id==1)showPanel();if(id==6)showLaunchpad();if(id==9)showWeather();if(id==10){int delay=popup(screen().dock,{{L"快速 · 75 毫秒",75},{L"标准 · 150 毫秒",150},{L"舒缓 · 400 毫秒",400}});if(delay){settings["previewDelayMs"]=delay;save();}}if(id==8)showOverview();if(id==7&&!safe)helper(L"start-menu");if(id==2)showOptions();if(id==3)launch(L"taskmgr.exe");if(id==4)showDesktop();if(id==5)shutdown(true);return;}auto item=screen().items[idx];std::vector<std::pair<std::wstring,int>> rows={{item.name,0},{L"打开 / 新窗口",1},{item.pinned?L"取消固定到 Dock":L"固定到 Dock",2},{L"在资源管理器中显示",3},{L"自定义图标…",7},{hasCustomIcon(item.path)?L"恢复默认图标":L"当前使用默认图标",hasCustomIcon(item.path)?8:0},{L"",0}};if(!item.target.folder&&(!item.target.appId.empty()||lower(fs::path(item.target.exe).extension().wstring())==L".exe"))rows.emplace_back(L"使用此应用时的 Dock 显示方式…",9);for(size_t j=0;j<item.windows.size();++j)rows.emplace_back(item.windows[j].title,100+(int)j);if(!item.windows.empty()){rows.emplace_back(L"总览此应用的窗口",6);rows.emplace_back(L"最小化窗口",4);rows.emplace_back(L"关闭窗口",5);}std::vector<RecentFileInfo> recent;if(!item.target.folder&&(!item.target.appId.empty()||!item.target.exe.empty()))recent=recentFilesForApp(item.target.appId,item.target.exe,item.path);int id=popupWithRecent(screen().dock,rows,L"最近文件",recent);if(id>=20000&&id-20000<(int)recent.size()){openRecentFile(recent[id-20000]);return;}if(id==9)chooseDockRule(item);if(id==7)chooseCustomIcon(item.path,screen().dock.h);if(id==8)restoreCustomIcon(item.path);if(id==1)openDock(idx,true);if(id==2)toggleArray("dockPins",item.path);if(id==3)launch(L"explorer.exe",L"/select,"+quote(item.path));if(id==6&&!item.windows.empty())showOverview(true,&item.windows.front());if(id==4)minimize(item.windows.front().h);if(id==5)close(item.windows.front().h);if(id>=100&&id-100<(int)item.windows.size()){auto h=item.windows[id-100].h;if(IsIconic(h))restore(h);else focus(h);}}
    void recycleMenu(){int clearId=recycleQueryOk&&recycleItems>0&&!recycleBusy?2:0;int id=popup(screen().dock,{{L"打开回收站",1},{recycleBusy?L"正在处理…":L"清空回收站",clearId}});if(id==1)openRecycleBin();if(id==2)emptyRecycleBin();}
    bool previewTargetLive(const Task& target)const{
        DWORD pid=0,cloaked=0;
        return target.pid&&GetWindowThreadProcessId(target.h,&pid)&&pid==target.pid&&IsWindowVisible(target.h)&&
            (FAILED(DwmGetWindowAttribute(target.h,DWMWA_CLOAKED,&cloaked,sizeof(cloaked)))||!cloaked);
    }
    bool previewContains(HWND h)const{
        return preview.h&&std::any_of(previewTasks.begin(),previewTasks.end(),[h](const Task& t){return t.h==h;});
    }
    static bool previewContentProtected(HWND h){
        DWORD affinity=WDA_NONE;
        return GetWindowDisplayAffinity(h,&affinity)&&affinity!=WDA_NONE;
    }
    void validatePreview(){
        if(!preview.h)return;
        auto* display=displayByKey(previewDisplay);
        if(display->key!=previewDisplay||previewIndex<0||previewIndex>=(int)display->items.size()){hidePreview();return;}
        auto& windows=display->items[previewIndex].windows;
        if((size_t)std::count_if(windows.begin(),windows.end(),[this](const Task& t){return previewTargetLive(t);})!=previewTotal){hidePreview();return;}
        bool changed=false;
        for(size_t i=0;i<previewTasks.size();++i){
            auto& t=previewTasks[i];
            // EnumWindows follows z-order. A foreground change can reorder the same group.
            auto match=std::find_if(windows.begin(),windows.end(),[&](const Task& w){return w.h==t.h&&w.pid==t.pid;});
            if(match==windows.end()||!previewTargetLive(t)||t.minimized!=(IsIconic(t.h)!=FALSE)||
               previewImages[i].protectedContent!=previewContentProtected(t.h)){
                hidePreview();return;
            }
            if(t.title!=match->title){t.title=match->title;changed=true;}
        }
        if(changed)paint(preview);
    }
    void hidePreview(){
        HWND h=preview.h;preview.h=nullptr;
        if(h)ShowWindow(h,SW_HIDE);
        for(auto thumb:thumbnails)DwmUnregisterThumbnail(thumb);
        thumbnails.clear();previewImages.clear();previewTasks.clear();previewIndex=-1;previewTotal=0;previewDisplay.clear();previewLeaveAt=0;
        preview.surface.reset();
        if(h)DestroyWindow(h);
    }
    static D2D1_RECT_F previewCloseButton(int index){return box((float)index*230+200,1,28,30);}
    static D2D1_RECT_F previewMinButton(int index){return box((float)index*230+152,1,24,30);}
    static D2D1_RECT_F previewMaxButton(int index){return box((float)index*230+176,1,24,30);}
    struct PreviewImage {
        ComPtr<ID2D1Bitmap1> bitmap;
        bool live=false,protectedContent=false;
    };
    std::vector<PreviewImage> previewImages;
    static D2D1_RECT_F previewImageBounds(size_t index,float width,float height){
        float fit=std::min(208.f/width,123.f/height);
        return box((float)index*230+115-width*fit/2,101.5f-height*fit/2,width*fit,height*fit);
    }
    bool setPreviewBitmap(size_t index,const Screenshot& shot){
        if(!shot.valid(previewTasks[index].h)||shot.w<=0||shot.h<=0)return false;
        auto properties=D2D1::BitmapProperties1(D2D1_BITMAP_OPTIONS_NONE,D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM,D2D1_ALPHA_MODE_PREMULTIPLIED));
        ComPtr<ID2D1Bitmap1> bitmap;
        if(FAILED(graphics.context->CreateBitmap(D2D1::SizeU(shot.w,shot.h),shot.pixels.data(),shot.w*4,&properties,&bitmap)))return false;
        previewImages[index].bitmap=std::move(bitmap);return true;
    }
    bool registerPreviewThumbnail(size_t index){
        HTHUMBNAIL thumb=nullptr;
        if(FAILED(DwmRegisterThumbnail(preview.h,previewTasks[index].h,&thumb)))return false;
        SIZE source={};
        if(SUCCEEDED(DwmQueryThumbnailSourceSize(thumb,&source))&&source.cx>0&&source.cy>0){
            auto bounds=previewImageBounds(index,(float)source.cx,(float)source.cy);
            auto px=[this](float dip){return (LONG)std::lround(dip*preview.scale);};
            DWM_THUMBNAIL_PROPERTIES props={};
            props.dwFlags=DWM_TNP_RECTDESTINATION|DWM_TNP_VISIBLE|DWM_TNP_OPACITY|DWM_TNP_SOURCECLIENTAREAONLY;
            props.rcDestination={px(bounds.left),px(bounds.top),px(bounds.right),px(bounds.bottom)};
            props.fVisible=TRUE;props.opacity=255;props.fSourceClientAreaOnly=FALSE;
            if(SUCCEEDED(DwmUpdateThumbnailProperties(thumb,&props))){thumbnails.push_back(thumb);return true;}
        }
        DwmUnregisterThumbnail(thumb);return false;
    }
    void showPreview(int index,int offset=0){
        if(index<0||index>=(int)screen().items.size())return;
        hidePreview();
        float scale=screen().dock.scale;
        size_t capacity=(size_t)std::clamp((int)((screen().monitor.rcMonitor.right-screen().monitor.rcMonitor.left-16)/(230*scale)),1,4);
        auto& item=screen().items[index];
        std::vector<Task> live;for(auto&t:item.windows)if(previewTargetLive(t))live.push_back(t);
        previewTotal=live.size();
        if(previewTotal){
            previewOffset=((offset%(int)previewTotal)+(int)previewTotal)%(int)previewTotal;
            for(size_t k=0;k<live.size()&&previewTasks.size()<capacity;++k){
                auto t=live[(k+(size_t)previewOffset)%live.size()];
                previewTasks.push_back(t);previewTasks.back().minimized=IsIconic(t.h)!=FALSE;
            }
        }
        if(previewTasks.empty())return;
        previewDisplay=screen().key;previewIndex=index;
        int width=(int)(previewTasks.size()*230*scale),height=(int)((190+(previewTotal>previewTasks.size()?28:0))*scale);
        create(preview,width,height,WS_EX_TOOLWINDOW|WS_EX_TOPMOST|WS_EX_NOACTIVATE);
        auto r=item.hit;int cx=(int)((r.left+r.right)/2*scale)+windowX(screen().dock);
        int x=std::clamp(cx-width/2,(int)screen().monitor.rcMonitor.left+8,std::max((int)screen().monitor.rcMonitor.left+8,(int)screen().monitor.rcMonitor.right-width-8));
        int dockBottom=flag("dockReplaceTaskbar")?screen().monitor.rcMonitor.bottom:screen().monitor.rcWork.bottom;
        int y=std::max((int)screen().monitor.rcMonitor.top,dockBottom-(int)((iconSize()+25+8)*scale)-height-12);
        SetWindowPos(preview.h,HWND_TOPMOST,x,y,width,height,SWP_NOACTIVATE);
        preview.scale=GetDpiForWindow(preview.h)/96.f;preview.surface->scale=preview.scale;
        previewImages.resize(previewTasks.size());
        ShowWindow(preview.h,SW_SHOWNOACTIVATE);
        for(size_t i=0;i<previewTasks.size();++i){
            const auto target=previewTasks[i];auto& image=previewImages[i];
            image.protectedContent=previewContentProtected(target.h);
            if(image.protectedContent)continue;
            auto cached=snapshot(target.h);
            if(target.minimized&&cached&&setPreviewBitmap(i,*cached))continue;
            image.live=registerPreviewThumbnail(i);
            if(image.live)continue;
            if(cached)setPreviewBitmap(i,*cached);
            if(!target.minimized)requestCapture(target.h,[this,host=preview.h,i,target](Screenshot shot){
                if(preview.h!=host||i>=previewTasks.size()||previewTasks[i].h!=target.h||
                   previewTasks[i].pid!=target.pid||!previewTargetLive(target)||previewContentProtected(target.h))return;
                if(setPreviewBitmap(i,shot))paint(preview);
            });
        }
        paint(preview);
    }
    size_t previewTotal=0;
    void drawPreview(Surface&s){
        s.glass(box(1,1,s.width()-2,s.height()-2),13,.98f);
        if(previewTotal>previewTasks.size())s.text(L"查看全部 "+std::to_wstring(previewTotal)+L" 个窗口  ›",box(12,190,s.width()-24,26),11,accent(),true,DWRITE_TEXT_ALIGNMENT_CENTER);
        for(size_t i=0;i<previewImages.size();++i){
            float x=(float)i*230;auto& t=previewTasks[i];auto& image=previewImages[i];
            s.text(t.title,box(x+12,4,137,26),11,color(.19f,.35f,.48f));
            s.text(L"–",previewMinButton((int)i),15,color(.35f,.50f,.62f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
            s.text(IsZoomed(t.h)?L"▣":L"□",previewMaxButton((int)i),13,color(.35f,.50f,.62f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
            s.text(L"×",previewCloseButton((int)i),17,color(.35f,.50f,.62f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
            s.fill(box(x+10,35,210,132),color(.95f,.985f,1,.96f),8);
            if(image.bitmap){
                auto size=image.bitmap->GetPixelSize();s.image(image.bitmap.Get(),previewImageBounds(i,(float)size.width,(float)size.height));
            }else if(!image.live){
                drawIcon(s,t.exe,box(x+93,60,44,44));
                s.text(image.protectedContent?L"窗口内容受保护":L"窗口画面暂不可用",box(x+12,108,206,24),10,color(.35f,.50f,.62f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
            }
            s.text(t.minimized?L"点击恢复窗口":L"点击切换窗口",box(x+10,167,210,20),10,color(.4f,.55f,.65f),false,DWRITE_TEXT_ALIGNMENT_CENTER);
        }
    }
    void topMenu(float x){auto areas=topbarAreas(screen().top.surface->width());if(contains(areas.weather,x,15)){showWeather();return;}if(x>=44&&contains(inputHit(),x,15)){chord(VK_SPACE,false,true);lastInputPoll=0;return;}HWND h=screenActive();int id=0;if(x<44){id=popup(screen().top,{{L"桌面仓库",1},{L"应用启动台",7},{L"窗口总览\tCtrl+Alt+Shift+W",9},{L"Windows 开始菜单",8},{L"设置…",2},{L"任务管理器",3},{L"文件资源管理器",4},{L"",0},{L"锁定屏幕",5},{L"退出并恢复系统桌面",6}});if(id==1)showPanel();if(id==7)showLaunchpad();if(id==9)showOverview();if(id==8&&!safe)helper(L"start-menu");if(id==2)showOptions();if(id==3)launch(L"taskmgr.exe");if(id==4)launch(L"explorer.exe");if(id==5)LockWorkStation();if(id==6)shutdown(true);return;}if(contains(areas.tray,x,15)){trayMenu(false);return;}
        if(contains(areas.clock,x,15)){showCalendar();return;}
        if(contains(areas.manager,x,15)){launch(L"taskmgr.exe");return;}
        if(contains(areas.controls,x,15)){controls();return;}if(x>=areas.weather.left)return;if(areas.weather.left>370&&x>=200&&x<251){id=popup(screen().top,{{L"打开桌面",1},{L"打开下载",2},{L"新建资源管理器窗口",3},{L"关闭窗口",4}});if(id==1)launch(known(FOLDERID_Desktop));if(id==2)launch(known(FOLDERID_Downloads));if(id==3)launch(L"explorer.exe");if(id==4)close(h);}else if(areas.weather.left>370&&x>=251&&x<300){id=popup(screen().top,{{L"撤销\tCtrl+Z",1},{L"重做\tCtrl+Y",2},{L"剪切\tCtrl+X",3},{L"复制\tCtrl+C",4},{L"粘贴\tCtrl+V",5},{L"全选\tCtrl+A",6}});if(id){focus(h);WORD keys[]={'Z','Y','X','C','V','A'};chord(keys[id-1],true);}}else{std::vector<std::pair<std::wstring,int>>rows={{h?titleOf(h):L"访达",0},{L"关闭窗口",1},{L"最小化 · 神奇效果",2},{L"最大化 / 还原",3},{L"靠左排列",4},{L"靠右排列",5},{L"窗口总览\tCtrl+Alt+Shift+W",8},{L"总览当前应用",9},{L"Windows 任务视图",6},{L"任务管理器",7},{L"",0}};for(size_t i=0;i<tasks.size();++i)rows.emplace_back(tasks[i].title,100+(int)i);id=popup(screen().top,rows);if(id==1)close(h);if(id==2)minimize(h);if(id==3&&IsWindow(h)){focus(h);ShowWindowAsync(h,IsZoomed(h)?SW_RESTORE:SW_MAXIMIZE);}if(id==4||id==5){focus(h);chord(id==4?VK_LEFT:VK_RIGHT,false,true);}if(id==8)showOverview();if(id==9)showOverview(true);if(id==6)chord(VK_TAB,false,true);if(id==7)launch(L"taskmgr.exe");if(id>=100&&id-100<(int)tasks.size()){auto w=tasks[id-100].h;if(IsIconic(w))restore(w);else focus(w);}}}

    void click(Window&w,float x,float y,bool dbl=false){
        if(w.kind==7){notificationClick(x,y);return;}
        if(w.kind==14){notificationCenterClick(x,y);return;}
        if(w.kind==15){shelfClick(x,y);return;}
        if(w.kind==10){trayClick(x,y,false,dbl);return;}if(w.kind==13){clipboardClick(x,y,dbl);return;}if(w.kind==8||w.kind==9||w.kind==11||w.kind==12){auto hits=panelHits[w.kind];for(auto&hit:hits)if(contains(hit.first,x,y)){hit.second();return;}return;}
        if(w.kind==0){auto r=dockRect();auto input=r;input.top-=35;if(!contains(input,x,y))return;if(contains(screen().dockStartHit,x,y)){if(!safe)helper(L"start-menu");return;}if(contains(screen().dockPanelHit,x,y)){showPanel();return;}if(contains(screen().dockLaunchpadHit,x,y)){showLaunchpad();return;}if(contains(screen().dockWeatherHit,x,y)){showWeather();return;}if(contains(screen().dockRecycleHit,x,y)){openRecycleBin();return;}if(contains(screen().dockDesktopHit,x,y)){showDesktop();return;}for(size_t i=0;i<screen().items.size();++i)if(contains(screen().items[i].hit,x,y)){openDock((int)i,(GetKeyState(VK_SHIFT)&0x8000)!=0);return;}if(contains(screen().dockTrayHit,x,y))trayMenu(true);return;}
        if(w.kind==6){
            if(y>=190&&previewTotal>previewTasks.size()){auto origin=previewTasks.front();hidePreview();showOverview(true,&origin);return;}
            int i=(int)(x/230);
            if(x<0||i>=(int)previewTasks.size())return;
            auto target=previewTasks[i];
            bool closing=contains(previewCloseButton(i),x,y),minimizing=contains(previewMinButton(i),x,y),maximizing=contains(previewMaxButton(i),x,y);
            hidePreview();
            if(!previewTargetLive(target)){refreshTasks();return;}
            if(!closing&&!minimizing&&!maximizing){restore(target.h);return;}
            if(!IsWindowEnabled(target.h)){
                HWND popup=GetLastActivePopup(target.h);
                if(popup!=target.h&&IsWindowVisible(popup))focus(popup);
                return;
            }
            if(minimizing){if(!IsIconic(target.h))ShowWindowAsync(target.h,SW_MINIMIZE);refreshTasks();return;}
            if(maximizing){focus(target.h);ShowWindowAsync(target.h,IsZoomed(target.h)?SW_RESTORE:SW_MAXIMIZE);refreshTasks();return;}
            if(!PostMessageW(target.h,WM_SYSCOMMAND,SC_CLOSE,0))message(L"无法向此窗口发送关闭请求");
            return;
        }
        if(w.kind==1){
            auto ta=topbarAreas(w.surface->width());
            if(contains(ta.resources,x,y)){resourcePopover();return;}
            if(contains(ta.clipboard,x,y)){toggleClipboardPanel();return;}
            if(ta.desktop.right>ta.desktop.left&&contains(ta.desktop,x,y)){showDesktop();return;}
            if(ta.notices.right>ta.notices.left&&contains(ta.notices,x,y)){toggleNotificationCenter();return;}
            if(ta.shelf.right>ta.shelf.left&&contains(ta.shelf,x,y)){toggleShelf();return;}
            if(ta.wifi.right>ta.wifi.left&&contains(ta.wifi,x,y)){controlPageFromBar("wifi");return;}
            if(ta.bluetooth.right>ta.bluetooth.left&&contains(ta.bluetooth,x,y)){controlPageFromBar("bluetooth");return;}
            if(x<ta.cornerLeft.right){runCornerAction(settings["cornerLeftAction"].str("launcher"));return;}
            if(x>=ta.cornerRight.left){runCornerAction(settings["cornerRightAction"].str("desktop"));return;}
            topMenu(x);return;
        }
        if(w.kind==2||w.kind==4){if(w.kind==2&&launchpad&&dbl)return;auto h=panelHits[w.kind];for(auto&pair:h)if(contains(pair.first,x,y)){pair.second();if(dbl&&!launchpad){auto&list=w.kind==4?folderEntries:visible;int sel=w.kind==4?stackSelected:selected;if(sel>=0&&sel<(int)list.size()&&y>75)openEntry(list[sel],w.kind==4);}break;}return;}
        if(w.kind==5){auto copy=optionHits;for(auto&h:copy)if(contains(h.first,x,y)){h.second();break;}}
    }
    // Middle-click a Dock app: launch a new instance, or close its front window
    // when it is already the active application. Preview cards support
    // middle-click close just like browser tabs.
    void middleClick(Window&w,float x,float y){
        if(w.kind==0){
            auto r=dockRect();auto input=r;input.top-=35;if(!contains(input,x,y))return;
            for(size_t i=0;i<screen().items.size();++i)if(contains(screen().items[i].hit,x,y)){
                auto&item=screen().items[i];if(item.target.folder){return;}
                if(item.pinned&&item.windows.empty()){openDock((int)i,true);return;}
                if(!item.windows.empty()){
                    HWND fg=GetForegroundWindow();
                    bool front=std::any_of(item.windows.begin(),item.windows.end(),[&](const Task&t){return t.h==fg;});
                    if(front){HWND h=fg;if(GetWindow(h,GW_OWNER)&&!IsIconic(h))h=GetAncestor(h,GA_ROOTOWNER);close(h);}
                    else openDock((int)i,true);
                }else openDock((int)i,true);
                return;
            }
            return;
        }
        if(w.kind==6&&x>=0&&x<previewTasks.size()*230.f&&y>=190&&previewTasks.size()>0){
            int i=(int)(x/230);if(i<(int)previewTasks.size()){auto target=previewTasks[i];if(previewTargetLive(target))close(target.h);}
        }
    }
    void context(Window&w,float x,float y){if(w.kind==15){shelfContext(x,y);return;}if(w.kind==13){clipboardContext(x,y);return;}if(w.kind==12){resourcePopover();return;}if(w.kind==9){wifiContext(x,y);return;}if(w.kind==10){trayClick(x,y,true);return;}if(w.kind==0){if(contains(screen().dockRecycleHit,x,y)){recycleMenu();return;}int idx=-1;for(size_t i=0;i<screen().items.size();++i)if(contains(screen().items[i].hit,x,y)){idx=(int)i;break;}dockMenu(idx);}else if(w.kind==2&&launchpad)applicationMenu(x,y);else if(w.kind==2||w.kind==4){click(w,x,y);entryMenu(w.kind==4);}else if(w.kind==1)topContext(x);}
    void scroll(Window&w,int delta){
        if(w.kind==0||w.kind==6){
            int idx=(preview.h&&IsWindowVisible(preview.h)&&previewDisplay==screen().key)?previewIndex:-1;
            if(idx>=0&&idx<(int)screen().items.size()){
                auto&item=screen().items[idx];int live=0;for(auto&t:item.windows)if(previewTargetLive(t))++live;
                if(live>1){showPreview(idx,previewOffset+(delta<0?1:-1));return;}
            }
            if(w.kind==6)return;
        }
        if(w.kind==5){optionsScroll=std::clamp(optionsScroll+(delta<0?74:-74),0,optionsMaxScroll);paint(options);return;}if(w.kind==11){overviewPageStep(delta<0?1:-1);return;}
        if(w.kind==14){notificationCenterScroll=std::clamp(notificationCenterScroll+(delta<0?1:-1),0,std::max(0,(int)notices.size()-NoticeCenterRows));paint(notificationCenterWindow);return;}if(w.kind==15){shelfWheel(delta);return;}if(w.kind==7){notificationScroll=std::clamp(notificationScroll+(delta<0?1:-1),0,std::max(0,liveNoticeCards()-NoticePage));paint(notifications);}else if(w.kind==8){calendarStep(delta<0?1:-1);}else if(w.kind==9){controlScrollStep(delta<0?1:-1);}else if(w.kind==10){trayPageStep(delta<0?1:-1);}else if(w.kind==4){int pages=(int)((folderEntries.size()+stackPageSize-1)/stackPageSize);stackPage=std::clamp(stackPage+(delta<0?1:-1),0,std::max(0,pages-1));paint(stack);}else if(w.kind==2&&launchpad){appPageStep(delta<0?1:-1);}else if(w.kind==2){int cols=std::max(1,(int)((panel.surface->width()-228)/104));int rows=std::max(1,(int)((panel.surface->height()-134)/102));int maxRows=std::max(0,(int)((visible.size()+cols-1)/cols)-rows);panelScroll=std::clamp(panelScroll+(delta<0?2:-2),0,maxRows);paint(panel);}}
    void key(Window&w,WPARAM k){if(w.kind==15){shelfKey(k);return;}if(w.kind==14){notificationCenterKey(k);return;}if(w.kind==13){clipboardKey(k);return;}if(w.kind==2&&!launchpad){if(k==VK_F1){smartPreviewOpen=!smartPreviewOpen;paint(panel);return;}if(k==VK_F12&&(GetKeyState(VK_CONTROL)&0x8000)){toggleGameMode();return;}if((k=='G'||k=='g')&&(GetKeyState(VK_MENU)&0x8000)){dialogJump();return;}}if(w.kind==11){overviewKey(k);return;}if(w.kind==9){controlKey(k);return;}if(w.kind==10&&(k==VK_PRIOR||k==VK_NEXT||k==VK_LEFT||k==VK_RIGHT)){trayPageStep(k==VK_PRIOR||k==VK_LEFT?-1:1);return;}if(w.kind==2&&launchpad){appKey(k);return;}if(k==VK_ESCAPE){if(w.kind==6){hidePreview();return;}if(w.kind==7)return;if(w.kind==2){hidePanel();return;}ShowWindow(w.h,SW_HIDE);return;}if(w.kind!=2&&w.kind!=4)return;if(w.kind==2&&launchpad){appKey(k);return;}bool folder=w.kind==4;auto&list=folder?folderEntries:visible;int&sel=folder?stackSelected:selected;if(k==VK_F5){if(folder)openStack(stackRoot,stackPath);else scan();return;}if(k==VK_RETURN&&sel>=0&&sel<(int)list.size()){openEntry(list[sel],folder);return;}if(k==VK_BACK&&folder&&pathKey(stackRoot)!=pathKey(stackPath)){openStack(stackRoot,fs::path(stackPath).parent_path().wstring());return;}if(k==VK_F2&&sel>=0&&sel<(int)list.size()){rename(list[sel]);return;}if(k==VK_LEFT||k==VK_RIGHT||k==VK_UP||k==VK_DOWN){int cols=std::max(1,(int)((w.surface->width()-(folder?40:228))/104));if(folder&&settings["stackView"].str()=="list")cols=1;int delta=k==VK_LEFT?-1:k==VK_RIGHT?1:k==VK_UP?-cols:cols;sel=std::clamp(sel+delta,0,std::max(0,(int)list.size()-1));if(folder)stackPage=sel/stackPageSize;else{int rows=std::max(1,(int)((w.surface->height()-134)/102));if(sel/cols<panelScroll)panelScroll=sel/cols;if(sel/cols>=panelScroll+rows)panelScroll=sel/cols-rows+1;}paint(w);}}
    void tick(){if(quitting)return;uint64_t n=now();float frameDtSeconds=std::clamp((float)(lastAnimationClockAt?std::min<uint64_t>(n>lastAnimationClockAt?n-lastAnimationClockAt:1,120):16),4.f,120.f)/1000.f;lastAnimationClockAt=n;updateLaunching(n);serviceTaskRefresh(n);serviceSmartLocalSearch(n);servicePluginQuery(n);if(recoveryPending&&n>=recoveryAt)finishDisplayRecovery();if(!systemSuspended&&recoveryInProgress&&!recoveryPending&&recoveryWaitingSince&&n-recoveryWaitingSince>6000){log("display recovery completion timed out; restoring windows");completeDisplayRecovery(recoverySerial);}if(systemSuspended||recoveryInProgress){if(!systemSuspended&&recoveryInProgress)shellSessionTick(n);pacing(false);return;}GetCursorPos(&cursor);chooseMonitor();trayContextTick();shellSessionTick(n);HWND foreground=GetForegroundWindow();
        // Only query GetWindowText when the foreground HWND actually changes. The
        // previous ordering called titleOf() on every tick even for an unchanged app.
        if(foreground&&!appWindow(foreground)&&foreground!=lastForeground){
            if(safe||titleOf(foreground).rfind(L"Vault shell fixture",0)!=0){
                if(lastForeground)initialForeground=nullptr;
                lastForeground=foreground;foregroundAt=n;
                if(IsWindowVisible(foreground)&&!IsIconic(foreground))trackActive(foreground);
                acknowledgeBadge(exeOf(foreground));paint(screen().top);
            }
        }
        if(overview.h&&!menu&&n-overviewOpenedAt>250&&foreground&&!appWindow(foreground))hideOverview();
        refreshInputStatus(n,foreground);taskProgressTick(n);sampleResources(n);sampleCpu(n);
        bool moved=cursor.x!=oldCursor.x||cursor.y!=oldCursor.y;oldCursor=cursor;updateGridHover(frameDtSeconds);appDragTick(n);bool fast=appDragging||gridAnimating||animation.active||nativeTraySession()||taskProgressAnimating();
        for(auto*d:shellDisplays()){DisplayScope scope(*this,d);chooseMonitor();
        HWND localActive=screenActive();
        screen().fullscreen=isRealFullscreen(localActive,screen().monitor.rcMonitor);const bool appFullscreen=screen().fullscreen;if(remoteMode)screen().fullscreen=false;
        bool pointerOnScreen=PtInRect(&screen().monitor.rcMonitor,cursor)!=FALSE;bool screenMenu=menu&&menuDisplay==screen().key;
        bool showTop=flag("topbarEnabled")&&(!screen().fullscreen||pointerOnScreen&&(cursor.y<=windowY(screen().top)+3||cursor.y<=windowY(screen().top)+30&&screen().topShown)||screenMenu);if(showTop!=screen().topShown){screen().topShown=showTop;ShowWindow(screen().top.h,showTop?SW_SHOWNOACTIVATE:SW_HIDE);if(showTop)paint(screen().top);}
        auto dr=dockRect();float mx=(cursor.x-windowX(d->dock))/d->dock.scale,my=(cursor.y-windowY(d->dock))/d->dock.scale;auto input=dr;input.top-=35;
        bool over=pointerOnScreen&&!shellDockSuppressed&&contains(input,mx,my)&&d->reveal>.05f;bool previewOver=false;if(preview.h&&previewDisplay==d->key){RECT pr={};GetWindowRect(preview.h,&pr);previewOver=PtInRect(&pr,cursor)!=FALSE;}
        int edge=dockBottom(d->monitor);bool bottom=pointerOnScreen&&!shellDockSuppressed&&cursor.y>=edge-edgeDepth(d->dock.scale)&&cursor.y<edge;bool inGap=pointerOnScreen&&d->revealTarget>0&&mx>=dr.left&&mx<dr.right&&my>=dr.bottom&&cursor.y<edge;
        if(over||inGap)d->lastDockOver=n;if(bottom){if(!d->edgeAt)d->edgeAt=n;if(n==d->edgeAt)d->dockRaisedAt=0;}else d->edgeAt=0;bool edgeRecent=d->edgeAt&&n-d->edgeAt<1600;
        bool occluded=false;if(flag("dockSmartHide"))for(auto&t:tasks)if(!t.minimized&&t.rect.right>screen().monitor.rcMonitor.left&&t.rect.left<screen().monitor.rcMonitor.right&&t.rect.bottom>windowY(screen().dock)+(dr.top*screen().dock.scale)&&t.rect.top<screen().monitor.rcMonitor.bottom){occluded=true;break;}
        bool popoverOpen=popoverDock&&displayForHwnd(IsWindowVisible(controlWindow.h)?controlWindow.h:IsWindowVisible(trayWindow.h)?trayWindow.h:calendarWindow.h)==&screen()&&(IsWindowVisible(controlWindow.h)||IsWindowVisible(trayWindow.h)||IsWindowVisible(calendarWindow.h));auto rule=activeDockRule(localActive);bool hide=rule=="auto"||(rule!="show"&&(flag("dockAutoHide")||flag("dockSmartHide")&&occluded||screen().fullscreen));bool suppress=rule=="fullscreen"&&appFullscreen&&!screenMenu;if(suppress){if(previewDisplay==screen().key)hidePreview();ShowWindow(screen().dock.h,SW_HIDE);}
        screen().revealTarget=!suppress&&!shellDockSuppressed&&(n<screen().tapRevealUntil||shellFileOver&&pointerOnScreen||screenMenu||popoverOpen||over||previewOver||bottom&&n-screen().edgeAt>90||edgeRecent||n-screen().lastDockOver<500||!hide)?1.f:0.f;if(!suppress&&!shellDockSuppressed&&!IsWindowVisible(screen().dock.h))ShowWindow(screen().dock.h,SW_SHOWNOACTIVATE);if(!suppress&&!shellDockSuppressed&&screen().revealTarget>0&&!menu&&!popoverOpen&&!previewOver)repairDockOrder(screen(),n);
        // Idle reveal/hover run on the 80 ms timer (0.44 / 0.45 per 80 ms tick in the original
        // formulation), so their time constants are ~138 / 134 ms. Using dt keeps the
        // same wall-clock pace regardless of 16/80 ms timer intervals or system load.
        float revealBlend=1.f-std::exp(-frameDtSeconds/0.138f),hoverBlend=1.f-std::exp(-frameDtSeconds/0.134f);float previous=screen().reveal;screen().reveal+=(screen().revealTarget-screen().reveal)*revealBlend;if(std::abs(screen().reveal-screen().revealTarget)<.01f)screen().reveal=screen().revealTarget;float hm=screen().hoverMix;screen().hoverMix+=(over?1.f-screen().hoverMix:-screen().hoverMix)*hoverBlend;if(std::abs(screen().hoverMix)<.01f)screen().hoverMix=0;int previousHover=screen().hover;bool previousRecycleHovered=screen().recycleHovered;screen().hover=-1;screen().recycleHovered=over&&contains(screen().dockRecycleHit,mx,my);if(over)for(size_t i=0;i<screen().items.size();++i)if(contains(screen().items[i].hit,mx,my)){screen().hover=(int)i;break;}if(screen().hover!=previousHover)screen().hoverAt=n;if(!shellFileOver&&!overview.h&&!menu&&!IsWindowVisible(controlWindow.h)&&!IsWindowVisible(trayWindow.h)&&!IsWindowVisible(calendarWindow.h)&&!animation.active&&screen().hover>=0&&n-screen().hoverAt>=(uint64_t)std::clamp((int)settings["previewDelayMs"].num(150),50,600)&&!screen().items[screen().hover].windows.empty()&&(previewIndex!=screen().hover||previewDisplay!=screen().key))showPreview(screen().hover);if(previewDisplay==screen().key){if(!over&&!previewOver){if(!previewLeaveAt)previewLeaveAt=n;if(n-previewLeaveAt>250)hidePreview();}else previewLeaveAt=0;}bool pressChanged=!screen().pressedPath.empty();
        if(pressChanged&&(!motion()||n-screen().pressStarted>=dockPressDuration))screen().pressedPath.clear();
        // High-rate pacing is only needed while something is actually moving:
        // hover reveal/hoverMix convergence, pointer over the Dock/preview, or a
        // held icon. A settled, visible Dock now falls back to the 80 ms idle timer
        // instead of requesting timeBeginPeriod(1) forever.
        bool dockAnimating=std::abs(screen().reveal-screen().revealTarget)>.001f||std::abs(screen().hoverMix-(over?1.f:0.f))>.002f;
        fast=fast||over||previewOver||dockAnimating||!screen().pressedPath.empty();
        if(pressChanged||previous!=screen().reveal||std::abs(hm-screen().hoverMix)>.005f||over&&moved||screen().hover!=previousHover||screen().recycleHovered!=previousRecycleHovered)paint(screen().dock);
        }pacing(fast);
        // Prewarm the foreground window's frame (the source image for minimize).
        // Throttled by its own lastWarmAttempt: background recapture retries must
        // never starve this (they reset lastCaptureAttempt, so the warm frame was
        // sometimes never taken and an externally minimized maximized window had
        // no frame to animate with).
        if(!animation.active&&!captureBusy&&n-lastWarmAttempt>1500&&motion()&&active==foreground&&n-foregroundAt>180&&IsWindowVisible(active)&&!IsIconic(active)){
            RECT r;GetWindowRect(active,&r);
            bool title=cursor.x>=r.left&&cursor.x<r.right&&cursor.y>=r.top&&cursor.y<r.top+(int)(38*screen().dock.scale);
            auto s=snapshot(active);
            // Refresh while hovering the title bar, and whenever the active foreground
            // window has no fresh warm frame (first 2.5s after focus, or after the 30s
            // warm expiry). One capture per 1.5s at most; only the single warm slot is
            // rewritten, so the minimized-frame budget is untouched.
            bool stale=!warmShot.fresh(active);
            if((title&&(!s||moved&&n-s->at>1500))||stale){
                lastWarmAttempt=n;HWND h=active;
                requestCapture(h,[this,h](Screenshot shot){
                    if(GetForegroundWindow()==h&&!animation.active){
                        if(shot.valid(h)){++warmCaptures;remember(std::move(shot));}else ++warmCaptureFailures;
                    }
                });
            }
        }
        recaptureMinimized(n);
        if(!captureBusy&&!captureTrimPending&&captureDeviceHeld&&!animation.active&&n-lastCaptureAttempt>5500){
            captureTrimPending=true;captureWorker.add([this]{windowCapture.release();post([this]{captureTrimPending=false;captureDeviceHeld=false;});});
        }
        if(!warmShot.pixels.empty()&&(!warmShot.fresh(warmShot.hwnd)||!IsWindowVisible(warmShot.hwnd)||n-warmShot.at>30000||(warmShot.hwnd!=active&&n-warmShot.at>4000)))warmShot=Screenshot{};
        // Keep a minimized window's restore frame until it is actually restored
        // (or its handle dies). A window that is briefly not "visible" to
        // IsWindowVisible (owner minimized, desktop switch, DWM transition) must
        // not silently lose its cached frame: that was another source of the
        // genie not triggering after some time. Only destroy the frame when the
        // window is gone, or when it has been restored and the animation is over.
        snapshots.erase(std::remove_if(snapshots.begin(),snapshots.end(),[&](const Screenshot&s){
            if(!s.valid(s.hwnd))return true;
            // Keep the frame while its window is minimized, and during the
            // animation that is minimizing it. A window restored by other means
            // (taskbar, Alt+Tab) no longer needs its minimized frame; drop it
            // after a short grace period so it cannot occupy the budget forever.
            if(IsIconic(s.hwnd))return false;
            if(animation.active&&animation.target==s.hwnd)return false;
            if(n-s.at<1500)return false;
            return true;
        }),snapshots.end());
        if(!safe&&flag("topbarEnabled")&&!settings["weatherLocation"].str().empty()&&n>=weatherUpdatedAt&&!weatherBusy){weatherUpdatedAt=n+600000;refreshWeather();}
        if(IsWindowVisible(controlWindow.h)&&((wifiScanRefreshAt&&n>=wifiScanRefreshAt)||n-lastQuick>4000)){wifiScanRefreshAt=0;refreshQuick();}if(awakeUntil&&n>=awakeUntil){if(!safe)SetThreadExecutionState(ES_CONTINUOUS);awakeUntil=0;paint(controlWindow);}if(IsWindowVisible(trayWindow.h)&&n-lastTray>5000)refreshTray();if(IsWindowVisible(calendarWindow.h)&&n-lastCalendar>1000){lastCalendar=n;paint(calendarWindow);}if(n-lastStatus>15000){lastStatus=n;paintShells();}if(n-lastRecyclePoll>5000)refreshRecycleState();if(iconPaintPending&&n>=iconPaintAt)flushPendingIconPaints();if((safe||diagnosticPeriodic)&&n-lastDump>5000){lastDump=n;dump();}
        updateSystemToasts(n);         if(!safe&&initialized&&flag("notificationsEnabled")&&n-notificationPollAt>800&&!noticeBusy){
            notificationPollAt=n;noticeBusy=true;auto after=notificationCursor;
            worker.add([this,after]{auto parsed=parseOr(bridge.request(L"notification-monitor notifications "+std::to_wstring(after)));post([this,parsed]{noticeBusy=false;if(!parsed["ok"].boolean()){++notificationErrors;return;}notificationMonitor=parsed["monitor"];acceptNotifications(parsed["notices"],(uint64_t)parsed["next"].num());});});
        }
        if(!(animation.active&&animation.ownPanel)&&!IsWindowVisible(panel.h)&&!IsWindowVisible(stack.h)&&!IsWindowVisible(options.h)){if(!hiddenSince)hiddenSince=n;if(n-hiddenSince>10000){if(!animation.active&&n-lastCaptureAttempt>15000)genie.reset();if(!weatherBusy)weatherWorker.reset();if(!IsWindowVisible(controlWindow.h)){if(!quickBusy)controlWorker.reset();if(!quickWrite)controlWriteWorker.reset();}for(Window*window:{&panel,&stack,&options,&calendarWindow,&controlWindow,&trayWindow,&notifications,&resourcesWindow,&clipboardWindow})if(window->h&&!IsWindowVisible(window->h)){if(window==&trayWindow)trayBitmaps.clear();if(window==&panel)search=nullptr;if(window==&clipboardWindow){clipEdit=nullptr;clipThumbs.clear();}window->surface.reset();DestroyWindow(window->h);window->h=nullptr;}hiddenSince=0;graphics.d2->ClearResources(0);ComPtr<IDXGIDevice3>idleDevice;if(SUCCEEDED(graphics.dxgi.As(&idleDevice)))idleDevice->Trim();}}else hiddenSince=0;if(!IsWindowVisible(panel.h)&&!IsWindowVisible(stack.h)&&n-lastIconClear>15000){lastIconClear=n;/* icons persist (bounded by iconCacheLimit) so reopening the warehouse or launchpad is instant; trimIcons evicts the least recently displayed entries when the limit is reached */}
    }
    void event(DWORD e,HWND h){DisplayScope displayScope(*this,displayForHwnd(h));
        if(e==EVENT_OBJECT_SHOW||e==EVENT_SYSTEM_FOREGROUND||e==EVENT_SYSTEM_MINIMIZESTART)noticeLaunchWindow(h);
        if(systemSuspended||recoveryInProgress)return;if(previewContains(h)){
            if(e==EVENT_OBJECT_DESTROY||e==EVENT_OBJECT_HIDE||e==EVENT_SYSTEM_MINIMIZESTART||e==EVENT_SYSTEM_MINIMIZEEND)
                hidePreview();
        }
        if(!IsWindow(h)||appWindow(h)||quitting||!safe&&titleOf(h).rfind(L"Vault shell fixture",0)==0)return;if(e==EVENT_SYSTEM_FOREGROUND){lastForeground=h;foregroundAt=now();trackActive(h);acknowledgeBadge(exeOf(h));paint(screen().top);refreshTasks();}if(e==EVENT_SYSTEM_MINIMIZESTART){if(!animation.active)minimize(h,true);refreshTasks();}if(e==EVENT_SYSTEM_MINIMIZEEND)refreshTasks();if(e==EVENT_OBJECT_DESTROY||e==EVENT_OBJECT_HIDE||e==EVENT_OBJECT_SHOW)refreshTasks();}
    void dump(){DisplayScope dumpScope(*this,&primary);Json j=Json::Object{};j["version"]=DESKTOP_VAULT_VERSION;j["runtime"]="native-win32-directcomposition";j["theme"]=dvtheme::active().id;j["themeName"]=dvtheme::active().name;j["themeDark"]=dvtheme::active().dark;j["themeCatalog"]=(int)themeCatalog.size();j["themeErrors"]=themeLoadErrors;j["themeGallery"]=optionsThemePage;
    Json pcat=Json::Array{};for(auto&pp:pluginCatalog){Json x=Json::Object{};x["id"]=pp.id;x["name"]=pp.name;x["enabled"]=pp.enabled;x["valid"]=pp.valid;x["error"]=pp.error;x["conflict"]=pp.conflict;Json prs=Json::Array{};for(auto&pr:pp.prefixes)prs.items().push_back(pr);x["prefixes"]=std::move(prs);pcat.items().push_back(std::move(x));}
    j["pluginCatalog"]=std::move(pcat);j["pluginCount"]=(int)pluginCatalog.size();j["pluginScanErrors"]=pluginScanErrors;j["pluginVersion"]=(long long)pluginVersion;j["pluginBusy"]=pluginBusy;j["pluginActionBusy"]=pluginActionBusy;j["pluginAppliedKey"]=utf8(pluginAppliedKey);j["pluginPendingKey"]=utf8(pluginPendingKey);j["pluginRunningKey"]=utf8(pluginRunningKey);j["pluginQueryCount"]=pluginQueryCount;j["pluginActionCount"]=pluginActionCount;j["pluginLastEffect"]=pluginLastEffect;j["pluginLastAction"]=pluginLastAction;j["pluginLastError"]=pluginLastError;j["pluginQueryOk"]=pluginOutcome.ok;j["pluginQueryError"]=pluginOutcome.error;j["pluginQueryTerm"]=utf8(pluginOutcome.term);j["pluginQueryRaw"]=utf8(pluginOutcome.rawQuery);j["pluginQueryPlugin"]=pluginOutcome.pluginId;j["pluginManagerOpen"]=optionsPluginsPage;
    Json pitems=Json::Array{};for(auto&ri:pluginOutcome.items){Json x=Json::Object{};x["id"]=utf8(ri.id);x["title"]=utf8(ri.title);x["subtitle"]=utf8(ri.subtitle);x["preview"]=utf8(ri.preview);x["score"]=ri.score;Json acts=Json::Array{};for(auto&ac:ri.actions)acts.items().push_back(utf8(ac.label));x["actions"]=std::move(acts);pitems.items().push_back(std::move(x));}
    j["pluginResults"]=std::move(pitems);Json lplug=Json::Array{};for(auto&lp:legacyPlugins){Json x=Json::Object{};x["id"]=utf8(lp.id);x["title"]=utf8(lp.title);x["enabled"]=lp.enabled;x["prefix"]=utf8(lp.prefix);lplug.items().push_back(std::move(x));}j["legacyPlugins"]=std::move(lplug);
    j["organizeRuleCount"]=(int)organizeRules.size();j["organizeRuleErrors"]=organizeRuleErrors;j["organizeStage"]=organizeStage;j["organizeManagerOpen"]=optionsOrganizePage;j["organizeBusy"]=organizeBusy;j["organizePlanName"]=organizePlan.ruleName;j["organizePlanOk"]=organizePlan.ok;j["organizePlanError"]=utf8(organizePlan.error);j["organizePlanPlanned"]=organizePlan.planned;j["organizePlanSkipped"]=organizePlan.skipped;
    Json orgPlan=Json::Array{};for(auto&it:organizePlan.items){Json x=Json::Object{};x["from"]=utf8(it.from);x["to"]=utf8(it.to);x["status"]=utf8(it.status);x["skipped"]=it.skipped;x["skipped"]=it.skipped;orgPlan.items().push_back(std::move(x));}j["organizePlanItems"]=std::move(orgPlan);
    j["organizeReportTitle"]=utf8(organizeReportTitle);j["organizeReportSummary"]=utf8(organizeReportSummary);Json orgRep=Json::Array{};for(auto&it:organizeReport){Json x=Json::Object{};x["from"]=utf8(it.from);x["to"]=utf8(it.to);x["status"]=utf8(it.status);x["skipped"]=it.skipped;orgRep.items().push_back(std::move(x));}j["organizeReportItems"]=std::move(orgRep);
    j["organizeLastOpId"]=organizeLastOp.opId;j["organizeLastUndoable"]=organizeLastOp.pending>0;j["organizeLastPending"]=organizeLastOp.pending;j["organizeLastStatusText"]=utf8(organizeLastOp.statusText);j["organizeLastRuleName"]=utf8(organizeLastOp.ruleName);j["organizeLastOpPath"]=utf8(organizeLastOp.logPath);j["organizeActionSerial"]=(long long)organizeActionSerial;j["pid"]=(int)GetCurrentProcessId();j["helperPid"]=(int)bridge.pid;j["safe"]=safe;j["initialized"]=initialized;j["pins"]=(int)settings["dockPins"].items().size();j["items"]=(int)screen().items.size();j["catalog"]=(int)catalog.size();j["filtered"]=(int)visible.size();j["query"]=utf8(query);j["search"]=(long long)(intptr_t)search;if(search){RECT er;GetWindowRect(search,&er);j["searchX"]=(int)er.left;j["searchY"]=(int)er.top;}j["dockVisible"]=IsWindowVisible(screen().dock.h)&&screen().reveal>.5;j["nativeTrayPhase"]=nativeTrayPhase==NativeTrayPhase::Opening?"opening":nativeTrayPhase==NativeTrayPhase::Open?"open":nativeTrayPhase==NativeTrayPhase::Closing?"closing":"idle";j["shellDockSuppressed"]=shellDockSuppressed;j["taskbarRepairPending"]=taskbarRepairPending;j["taskbarRepairDegraded"]=taskbarRepairDegraded;j["taskbarRepairFailures"]=taskbarRepairFailures;j["taskbarOnscreen"]=refreshTaskbarPresence(now(),true);j["taskbarArmed"]=taskbarPresenceArmed;j["taskbarRepairAfter"]=(long long)(taskbarRepairAfter>now()?taskbarRepairAfter-now():0);j["dockYieldMs"]=(long long)taskbarYieldRemaining(now());j["captureBackoff"]=(long long)(captureBackoffUntil>now()?captureBackoffUntil-now():0);j["captureBackoffFailures"]=captureBackoffFailures;j["fullscreen"]=screen().fullscreen;j["animations"]=(long long)animationCount;j["animationFramesLast"]=animationFramesLast;j["animationDurationMs"]=animation.restore?430:480;j["notificationCount"]=(int)notices.size();j["notificationCards"]=liveNoticeCards();j["notificationDismissed"]=(int)notices.size()-liveNoticeCards();j["notificationUnread"]=hasUnreadNotices();j["notificationUnreadCount"]=pendingNoticeCount();j["notificationsEnabled"]=flag("notificationsEnabled");j["notificationLatestSource"]=notices.empty()?"":utf8(notices.back().source);j["notificationMonitor"]=notificationMonitor;j["notificationReceived"]=(long long)notificationReceived;j["notificationErrors"]=(long long)notificationErrors;j["toastAccess"]=toastAccess;j["toastWatcher"]=toastWatcherActive;j["toastReadErrors"]=(long long)toastReadErrors;j["toastError"]=toastError;j["toastSeen"]=(long long)toastSeen.size();j["notificationWindow"]=(long long)(intptr_t)notifications.h;j["inputIndicator"]=utf8(inputStatus.label);j["inputModeKnown"]=inputStatus.modeKnown;j["inputLayout"]=(long long)(intptr_t)inputStatus.layout;j["inputOwner"]=(long long)(intptr_t)inputStatus.owner;j["dockGlass"]=screen().dock.glassBackend;j["panelGlass"]=panel.glassBackend;j["notificationGlass"]=notifications.glassBackend;j["animationTarget"]=(long long)(intptr_t)animation.target;j["animationDirection"]=animation.direction==GenieDirection::Left?"left":animation.direction==GenieDirection::Right?"right":"down";j["captureDeviceResident"]=captureDeviceHeld;j["snapshotBytes"]=(long long)snapshotBytes();j["snapshotBudget"]=(long long)snapshotBudget;j["snapshotRecaptures"]=(long long)snapshotRecaptures;j["warmCaptures"]=(long long)warmCaptures;j["warmCaptureFailures"]=(long long)warmCaptureFailures;j["snapshotEvictions"]=(long long)snapshotEvictions;Json snapshotList=Json::Array{};for(auto&s:snapshots){Json x=Json::Object{};x["hwnd"]=(long long)(intptr_t)s.hwnd;x["bytes"]=(long long)s.pixels.capacity();x["at"]=(long long)s.at;snapshotList.items().push_back(x);}j["snapshotList"]=snapshotList;j["warmSnapshotBytes"]=(long long)warmShot.pixels.size();long long iconPathBitmapBytes=0;for(auto&kv:icons){auto bk=iconBitmapKeys.find(kv.first);if(bk==iconBitmapKeys.end())continue;auto sh=iconShared.find(bk->second);if(sh==iconShared.end()||!sh->second)continue;D2D1_SIZE_U px=sh->second->GetPixelSize();iconPathBitmapBytes+=(long long)px.width*px.height*4;}j["iconPathBitmapBytes"]=iconPathBitmapBytes;j["iconCacheCount"]=(int)icons.size();j["iconRequests"]=(long long)iconRequests;j["iconEvictions"]=(long long)iconEvictions;j["iconSharedCount"]=(int)iconShared.size();j["iconBitmapBytes"]=(long long)iconBitmapBytes;j["iconSharedEvictions"]=(long long)iconSharedEvictions;j["iconReuseHits"]=(long long)iconReuseHits;j["iconPaintPending"]=iconPaintPending;j["resourceSamples"]=(long long)resourceState.sampleCount;j["resourceDiskSamples"]=(long long)resourceState.diskSampleCount;j["diagnosticPeriodic"]=diagnosticPeriodic;j["iconPendingCount"]=(int)iconPending.size();j["animationActive"]=animation.active;j["captureBackend"]="windows-graphics-capture-hwnd";j["animationRenderer"]="continuous-gpu-coverage";j["windowCaptures"]=(long long)windowCaptures;j["snapshotCount"]=(int)snapshots.size();j["topbar"]=(long long)(intptr_t)screen().top.h;j["dock"]=(long long)(intptr_t)screen().dock.h;j["panel"]=(long long)(intptr_t)panel.h;j["options"]=(long long)(intptr_t)options.h;j["stack"]=(long long)(intptr_t)stack.h;j["preview"]=(long long)(intptr_t)preview.h;j["calendar"]=(long long)(intptr_t)calendarWindow.h;j["controls"]=(long long)(intptr_t)controlWindow.h;j["trayPanel"]=(long long)(intptr_t)trayWindow.h;j["trayIcons"]=(int)trayBitmaps.size();j["trayPage"]=trayPage;j["trayPages"]=std::max(1,((int)trayItems["items"].items().size()+14)/15);j["taskProgressWindows"]=(int)taskProgress.size();j["taskProgressVersion"]=taskProgressVersion;j["dockTaskProgress"]=flag("dockTaskProgress",true);j["trayDirectIcons"]=trayDirectIcons;j["topWeatherText"]=utf8(topWeatherText());j["cpuSamples"]=cpuCount;j["cpuPercent"]=cpuCount?cpuSamples[cpuCount-1]:-1;j["resourcesWindow"]=(long long)(intptr_t)resourcesWindow.h;j["resourceCpu"]=resourceState.cpuPercent;j["resourceMem"]=resourceState.memPercent;j["resourceDisk"]=resourceState.diskPercent;j["resourceRx"]=resourceState.rxPerSec;j["resourceTx"]=resourceState.txPerSec;j["resourceNetValid"]=resourceState.netValid;j["topbarResources"]=flag("topbarResources");dumpSmart(j);dumpWorldClocks(j);dumpShelf(j);dumpLocalExtensions(j);j["cornerLeftAction"]=settings["cornerLeftAction"].str("launcher");j["cornerRightAction"]=settings["cornerRightAction"].str("desktop");j["notificationCenterWindow"]=(long long)(intptr_t)notificationCenterWindow.h;j["notificationCenterOpen"]=notificationCenterWindow.h&&IsWindowVisible(notificationCenterWindow.h);j["notificationCenterCount"]=(int)notices.size();j["fastPacing"]=fastPacing;j["taskProgressAnimating"]=taskProgressAnimating();j["taskEnumCalls"]=(long long)g_taskEnumCalls.load();j["taskEnumPidChecks"]=(long long)g_taskEnumPidChecks.load();j["taskEnumPidCacheHits"]=(long long)g_taskEnumPidCacheHits.load();j["taskCacheSize"]=(int)g_taskPidCache.size();j["notificationCenterScroll"]=notificationCenterScroll;{auto ta=topbarAreas(screen().top.surface?screen().top.surface->width():1000.f);j["clipboardWindow"]=(long long)(intptr_t)clipboardWindow.h;j["clipboardOpen"]=clipboardWindow.h&&IsWindowVisible(clipboardWindow.h);j["clipboardCount"]=(int)clipItems.size();j["clipboardPinned"]=(int)std::count_if(clipItems.begin(),clipItems.end(),[](const cliphist::Entry&e){return e.pinned;});j["clipboardBytes"]=(long long)cliphist::totalBytes(clipItems);j["clipboardPage"]=clipPage;j["clipboardQuery"]=utf8(clipQuery);j["clipboardReceived"]=(long long)clipboardReceived;j["clipboardEvicted"]=(long long)clipboardEvicted;j["clipboardEnabled"]=flag("clipboardHistoryEnabled");j["clipboardHotkey"]=settings["clipboardHotkey"].str();j["clipboardListener"]=clipboardListener;j["clipboardHotkeyRegistered"]=clipboardHotkeyRegistered;j["clipboardEdit"]=(long long)(intptr_t)clipEdit;j["clipboardError"]=utf8(clipError);{auto ta=topbarAreas(screen().top.surface?screen().top.surface->width():1000.f);j["clipboardHitX"]=(int)((ta.clipboard.left+ta.clipboard.right)/2);j["clipboardHitY"]=15;j["noticeHitX"]=(int)((ta.notices.left+ta.notices.right)/2);j["noticeHitY"]=15;}
        j["resourceHitX"]=(int)((ta.resources.left+ta.resources.right)/2);j["resourceHitY"]=15;j["resourceAreaLeft"]=(int)ta.resources.left;j["resourceAreaRight"]=(int)ta.resources.right;}j["trayContext"]=trayContext;j["trayClicks"]=(long long)trayClickCount;j["trayLastButton"]=trayLastButton;j["wifi"]=wifi;j["quick"]=quick;j["quickBusy"]=quickBusy;dumpControls(j);j["animationWindow"]=(long long)(intptr_t)flight.h;j["animationOutline"]=false;j["capturePending"]=captureBusy;j["calendarYear"]=calendarYear;j["calendarMonth"]=calendarMonth;j["gridZoomCount"]=(int)gridZoom.size();float maxZoom=0;for(auto&z:gridZoom)maxZoom=std::max(maxZoom,z.second);j["gridHoverMix"]=maxZoom;if(!gridHits[2].empty()){auto r=gridHits[2].front().rect;j["gridFirstX"]=(int)((r.left+r.right)/2*panel.scale);j["gridFirstY"]=(int)((r.top+r.bottom)/2*panel.scale);}j["thumbnails"]=(int)thumbnails.size();size_t bytes=0;for(auto&s:snapshots)bytes+=s.pixels.size();j["snapshotBytes"]=(long long)bytes;PROCESS_MEMORY_COUNTERS_EX pm={sizeof(pm)};GetProcessMemoryInfo(GetCurrentProcess(),(PROCESS_MEMORY_COUNTERS*)&pm,sizeof(pm));j["workingSetBytes"]=(long long)pm.WorkingSetSize;j["privateBytes"]=(long long)pm.PrivateUsage;dumpDisplay(j);dumpDisplays(j);dumpCustomIcons(j);Json a=Json::Array{};for(auto&i:screen().items){Json x=Json::Object{};x["path"]=utf8(i.path);x["name"]=utf8(i.name);x["windows"]=(int)i.windows.size();x["pinned"]=i.pinned;auto badge=dockBadge(i);x["badge"]=badge.visible;x["unreadCount"]=badge.count;writeDockProgress(x,i);x["hitX"]=(int)((i.hit.left+i.hit.right)/2*screen().dock.scale);x["hitY"]=(int)((i.hit.top+i.hit.bottom)/2*screen().dock.scale);a.items().push_back(x);}j["recycleQueryOk"]=recycleQueryOk;j["recycleItems"]=(long long)recycleItems;j["recycleFull"]=recycleFull;j["recycleBusy"]=recycleBusy;j["recycleHovered"]=screen().recycleHovered;j["recycleHitX"]=(int)((screen().dockRecycleHit.left+screen().dockRecycleHit.right)/2*screen().dock.scale);j["recycleHitY"]=(int)((screen().dockRecycleHit.top+screen().dockRecycleHit.bottom)/2*screen().dock.scale);j["launchpad"]=launchpad;j["appsLoaded"]=appsLoaded;j["appsBusy"]=appsBusy;j["appCount"]=(int)applications.size();j["appFiltered"]=(int)appVisible.size();j["appSection"]=utf8(appSection);j["appPage"]=appPage;j["appPages"]=appPages();j["appPageSize"]=appPageSize;j["appCols"]=appCols;j["appSelected"]=appSelected;j["appScanMs"]=appScanMs;j["appFirstX"]=(int)((appFirstHit.left+appFirstHit.right)/2*panel.scale);j["appFirstY"]=(int)((appFirstHit.top+appFirstHit.bottom)/2*panel.scale);j["appDockHitX"]=(int)((screen().dockLaunchpadHit.left+screen().dockLaunchpadHit.right)/2*screen().dock.scale);j["appDockHitY"]=(int)((screen().dockLaunchpadHit.top+screen().dockLaunchpadHit.bottom)/2*screen().dock.scale);int shellApps=0;for(auto&app:applications)if(lower(app.entry.path).rfind(L"shell:",0)==0)++shellApps;j["appShellCount"]=shellApps;dumpLaunchpad(j);j["dockItems"]=a;dumpOverview(j);try{atomicWrite(data/L"tmp"/(safe?L"native-safe-state.json":L"native-state.json"),j.dump()+"\n");}catch(...){} }
    void shutdown(bool visibleTaskbar=false){if(quitting.exchange(true))return;updateLaunching(now(),true);hideOverview();if(awakeUntil){if(!safe)SetThreadExecutionState(ES_CONTINUOUS);awakeUntil=0;}for(auto*w:{&controlWorker,&controlWriteWorker,&weatherWorker})if(*w){std::lock_guard<std::mutex> lock((*w)->m);(*w)->q.clear();}if(fastPacing){timeEndPeriod(1);fastPacing=false;}if(sessionRegistered)WTSUnRegisterSessionNotification(primary.dock.h);KillTimer(primary.dock.h,1);KillTimer(primary.dock.h,2);if(foregroundHook)UnhookWinEvent(foregroundHook);if(minimizeHook)UnhookWinEvent(minimizeHook);if(createHook)UnhookWinEvent(createHook);if(taskbarShowHook)UnhookWinEvent(taskbarShowHook);if(windowShowHook)UnhookWinEvent(windowShowHook);stopSystemToastWatcher();toastWatcherActive=false;if(animation.active)finishAnimation();hidePreview();if(notifications.h){notifications.surface.reset();DestroyWindow(notifications.h);notifications.h=nullptr;}if(notificationCenterWindow.h){notificationCenterWindow.surface.reset();DestroyWindow(notificationCenterWindow.h);notificationCenterWindow.h=nullptr;}if(shelfWindow.h){shelfWindow.surface.reset();DestroyWindow(shelfWindow.h);shelfWindow.h=nullptr;}if(clipboardListener&&primary.dock.h){RemoveClipboardFormatListener(primary.dock.h);clipboardListener=false;}if(clipboardWindow.h){clipboardWindow.surface.reset();DestroyWindow(clipboardWindow.h);clipboardWindow.h=nullptr;}clipEdit=nullptr;clipThumbs.clear();if(resourcesWindow.h){resourcesWindow.surface.reset();DestroyWindow(resourcesWindow.h);resourcesWindow.h=nullptr;}if(calendarWindow.h){calendarWindow.surface.reset();DestroyWindow(calendarWindow.h);calendarWindow.h=nullptr;}for(Window*w:{&controlWindow,&trayWindow})if(w->h){w->surface.reset();DestroyWindow(w->h);w->h=nullptr;}trayBitmaps.clear();UnregisterHotKey(primary.dock.h,1);UnregisterHotKey(primary.dock.h,2);if(tray.cbSize)Shell_NotifyIconW(NIM_DELETE,&tray);bool restoreIcons=flag("restoreIconsOnQuit",true);{std::lock_guard<std::mutex>lock(worker.m);worker.q.clear();}worker.add([this,restoreIcons,visibleTaskbar]{bool restored=safe;if(!safe){bridge.request(L"notification-monitor stop");if(nativeTraySession()||fs::exists(data/L"tmp"/L"native-tray-state.txt"))bridge.request(L"native-tray close");bridge.request(L"tray-host stop");bridge.request(L"topbar-release");auto command=visibleTaskbar?L"taskbar-restore-visible":L"taskbar-show";auto result=bridge.request(command);restored=result=="SHOWN";if(!restored){Child recovery;if(recovery.start(helperPath(),L"serve",true))restored=recovery.request(command)=="SHOWN";}log(restored?"Explorer taskbar restored":"Explorer taskbar restoration failed");if(restoreIcons)bridge.request(L"show");}bridge.stop();PostMessageW(primary.dock.h,WM_APP+5,restored,0);});for(auto&d:displays)destroyDisplay(*d);log("shutdown requested");}
};

static void CALLBACK taskbarShowEvent(HWINEVENTHOOK,DWORD e,HWND h,LONG object,LONG child,DWORD,DWORD){
    if(!instance||object!=OBJID_WINDOW||child!=CHILDID_SELF||!h)return;
    if(e!=EVENT_OBJECT_SHOW&&e!=EVENT_OBJECT_HIDE&&e!=EVENT_OBJECT_LOCATIONCHANGE)return;
    // React to Explorer showing/hiding/moving its taskbar at once; polling alone can miss the slide-in start.
    if(!isExplorerTaskbarWindow(h))return;
    PostMessageW(instance->primary.dock.h,WM_TASKBAR_SHOW,(WPARAM)h,0);
}
static void CALLBACK winEvent(HWINEVENTHOOK,DWORD e,HWND h,LONG object,LONG child,DWORD,DWORD){
    if(!instance||!instance->primary.dock.h||!h||object!=OBJID_WINDOW||child!=CHILDID_SELF)return;
    if(e>=EVENT_OBJECT_DESTROY&&GetAncestor(h,GA_ROOT)!=h&&!(e==EVENT_OBJECT_DESTROY&&instance->previewContains(h)))return;
    PostMessageW(instance->primary.dock.h,WM_EVENT,e,(LPARAM)h);
}
static LRESULT CALLBACK procedure(HWND h,UINT m,WPARAM w,LPARAM l){Window*p=(Window*)GetWindowLongPtrW(h,GWLP_USERDATA);if(m==WM_NCCREATE){p=(Window*)((CREATESTRUCTW*)l)->lpCreateParams;SetWindowLongPtrW(h,GWLP_USERDATA,(LONG_PTR)p);p->h=h;}if(!p||!p->app)return DefWindowProcW(h,m,w,l);App&a=*p->app;App::DisplayScope displayScope(a,a.displayFor(*p));try{switch(m){
    case WM_PAINT:{PAINTSTRUCT ps;BeginPaint(h,&ps);EndPaint(h,&ps);a.paint(*p);return 0;}
    case WM_ERASEBKGND:return 1;
    case WM_MOUSEACTIVATE:return p->kind<2||p->kind==3||p->kind==6||p->kind==7||p->kind==12?MA_NOACTIVATE:MA_ACTIVATE;
    case WM_DESTROY:if(p->kind==0)RevokeDragDrop(h);break;
    case WM_NCHITTEST:{
        if(p->kind==3)return HTTRANSPARENT;
        if(p->kind==2||p->kind==4||p->kind==5){
            POINT pt={GET_X_LPARAM(l),GET_Y_LPARAM(l)};
            ScreenToClient(h,&pt);
            float x=pt.x/p->scale,y=pt.y/p->scale;
            if(y<60&&x>85&&x<280)return HTCAPTION;
        }
        if(p->kind==0){POINT pt={GET_X_LPARAM(l),GET_Y_LPARAM(l)};ScreenToClient(h,&pt);auto input=a.dockRect();input.top-=35;if(a.screen().reveal<=.12f&&contains(a.dockRevealHandle(),pt.x/p->scale,pt.y/p->scale))return HTCLIENT;if(a.screen().reveal<.01f||!contains(input,pt.x/p->scale,pt.y/p->scale))return HTTRANSPARENT;}
        return HTCLIENT;
    }
    case WM_DONE:{std::unique_ptr<std::function<void()>>f((std::function<void()>*)l);if(!a.quitting)(*f)();return 0;}
    case WM_TIMER:if(w==5){a.dragTick();return 0;}if(w==1){a.updateRemoteMode(now());a.tick();}else if(w==2)a.refreshTasks();else if(w==3)a.animationTick();return 0;
    case WM_EVENT:a.event((DWORD)w,(HWND)l);return 0;   case WM_TASKBAR_SHOW:a.externalTaskbarShown();return 0;
    case WM_TOAST:a.onSystemToastChanged();return 0;
    case WM_CLIPBOARDUPDATE:a.onClipboardUpdate();return 0;
    case WM_HOTKEY:if(w==2)a.showOverview();else if(w==3)a.toggleClipboardPanel();else{if(a.flag("gameMode")){a.log("launcher hotkey ignored: game mode enabled");return 0;}a.showPanel();}return 0;
    case WM_TRAY:if(l==WM_LBUTTONUP)a.showPanel();else if(l==WM_RBUTTONUP)a.dockMenu(-1);return 0;
    case WM_POINTERDOWN:case WM_POINTERUPDATE:case WM_POINTERUP:case WM_POINTERCAPTURECHANGED:
        if(a.handleShellTouch(*p,m,w,l))return 0;break;
    case WM_LBUTTONDOWN: {a.noteInput();a.ignoreDoubleRelease=false;
        float x=GET_X_LPARAM(l)/p->scale;
        float y=GET_Y_LPARAM(l)/p->scale;
        if(p->kind==2&&a.launchpad&&a.appDragBegin(x,y))return 0;
        if(p->kind==4||(p->kind==2&&!a.launchpad)){a.startFileDrag(*p,x,y);if(!a.fileDragPath.empty())return 0;}
        if(p->kind==9&&a.sliderBegin(x,y)){SetCapture(h);return 0;}
        if(p->kind==0){
            a.screen().drag=-1;
            a.screen().dragging=false;
            for(size_t i=0;i<a.screen().items.size();++i){
                if(contains(a.screen().items[i].hit,x,y)){
                    a.screen().drag=(int)i;
                    a.screen().dragX=x;
                    a.screen().dragY=y;
                    a.screen().dragMix=0;
                    a.screen().recycleHovered=false;
                    a.screen().dragPanelHovered=false;
                    SetCapture(h);
                    break;
                }
            }
        }
        return 0;
    }
    case WM_MOUSEMOVE: {
        a.noteInput();
        float x=GET_X_LPARAM(l)/p->scale;
        float y=GET_Y_LPARAM(l)/p->scale;
        if(p->kind==0&&a.screen().reveal>.5f&&!a.screen().dragging){
            for(size_t i=0;i<a.screen().items.size();++i)if(contains(a.screen().items[i].hit,x,y)){
                if(a.screen().hover!=(int)i){a.screen().hover=(int)i;a.screen().hoverAt=now();a.paint(*p);}
                a.pacing(true);break;
            }
        }
        if(!a.fileDragPath.empty()&&(p->kind==2||p->kind==4)&&(w&MK_LBUTTON)){a.moveFileDrag(*p,x,y);return 0;}
        if(p->kind==2&&a.launchpad&&!a.appDragKey.empty()){a.appDragMove(x,y);return 0;}
        if(p->kind==9&&a.sliderDrag){a.sliderMove(x);return 0;}
        if(p->kind==0&&a.screen().drag>=0&&a.screen().drag<(int)a.screen().items.size()&&(w&MK_LBUTTON)){
            auto&r=a.screen().items[a.screen().drag].hit;
            if(x<r.left-8||x>r.right+8||y<r.top-8||y>r.bottom+8){
                if(!a.screen().dragging){
                    a.hidePreview();
                    a.screen().dragging=true;
                    SetTimer(h,5,16,nullptr);
                }
                a.screen().dragX=x;
                a.screen().dragY=y;
                a.screen().recycleHovered=contains(a.screen().dockRecycleHit,x,y);
                a.screen().dragPanelHovered=contains(a.screen().dockPanelHit,x,y);
                a.screen().lastDockOver=now();
                a.paint(a.screen().dock);
            }
        }
        return 0;
    }
    case WM_LBUTTONUP: {
        if(a.ignoreDoubleRelease){a.ignoreDoubleRelease=false;return 0;}
        float x=GET_X_LPARAM(l)/p->scale;
        float y=GET_Y_LPARAM(l)/p->scale;
        if((p->kind==2||p->kind==4)&&!a.fileDragPath.empty()){a.fileDragPath.clear();if(GetCapture()==h)ReleaseCapture();}
        if(p->kind==0&&a.revealDockAt(x,y))return 0;
        if(p->kind==2&&a.launchpad&&a.appDragEnd(x,y))return 0;
        if(p->kind==9&&a.sliderDrag){
            a.sliderMove(x);
            a.sliderEnd();
            ReleaseCapture();
            return 0;
        }
        if(p->kind==0&&a.screen().drag>=0){
            int dragged=a.screen().drag;
            bool wasDragging=a.screen().dragging;
            ReleaseCapture();
            KillTimer(h,5);
            if(dragged>=(int)a.screen().items.size()){
                a.screen().drag=-1;
                a.screen().dragging=false;
                a.screen().recycleHovered=false;
                a.screen().dragPanelHovered=false;
                a.screen().dragMix=0;
                return 0;
            }
            if(wasDragging){
                if(contains(a.screen().dockRecycleHit,x,y)){
                    a.recycleDockItem(dragged);
                }else if(contains(a.screen().dockPanelHit,x,y)){
                    a.archiveDockItem(dragged);
                }else{
                    int end=-1;
                    for(size_t i=0;i<a.screen().items.size();++i){
                        if(a.screen().items[i].pinned&&contains(a.screen().items[i].hit,x,y)){
                            end=(int)i;
                            break;
                        }
                    }
                    auto&pins=a.settings["dockPins"].items();
                    if(end>=0&&end!=dragged&&dragged<(int)pins.size()&&end<(int)pins.size()){
                        auto entry=pins[dragged];
                        pins.erase(pins.begin()+dragged);
                        pins.insert(pins.begin()+end,entry);
                        a.save();
                        a.loadPins();
                    }
                }
                a.screen().drag=-1;
                a.screen().dragging=false;
                a.screen().recycleHovered=false;
                a.screen().dragPanelHovered=false;
                a.screen().dragMix=0;
                return 0;
            }
            a.screen().drag=-1;
        }
        a.click(*p,x,y);
        return 0;
    }
    case WM_LBUTTONDBLCLK:
        if(p->kind==2&&a.launchpad){a.appIgnoreRelease=true;return 0;}
        if(p->kind==2||p->kind==4||p->kind==10){a.click(*p,GET_X_LPARAM(l)/p->scale,GET_Y_LPARAM(l)/p->scale,true);return 0;}
        // Dock/topbar/popovers: the first WM_LBUTTONUP already handled this gesture. Ignore
        // the CS_DBLCLKS click and swallow its matching button-up so one double click cannot
        // toggle a Dock icon 2-3 times (open -> minimize -> open) or dismiss two cards.
        a.ignoreDoubleRelease=true;return 0;

    case WM_MBUTTONUP:a.noteInput();a.middleClick(*p,GET_X_LPARAM(l)/p->scale,GET_Y_LPARAM(l)/p->scale);return 0;
    case WM_RBUTTONUP:a.noteInput();a.context(*p,GET_X_LPARAM(l)/p->scale,GET_Y_LPARAM(l)/p->scale);return 0;
    case WM_MOUSEWHEEL:a.noteInput();a.scroll(*p,GET_WHEEL_DELTA_WPARAM(w));return 0;
    case WM_SYSKEYDOWN:if(p->kind==2&&!a.launchpad&&(w=='G'||w=='g')){a.dialogJump();return 0;}break;
    case WM_KEYDOWN:a.key(*p,w);return 0;
    case WM_CHAR:if(p->kind==13){a.clipboardChar(w);return 0;}if(p->kind==2&&a.launchpad&&w>=32&&!(GetKeyState(VK_CONTROL)&0x8000)){SetFocus(a.search);PostMessageW(a.search,WM_CHAR,w,l);return 0;}break;
    case WM_COMMAND:if(p->kind==2&&LOWORD(w)==100&&HIWORD(w)==EN_CHANGE){wchar_t s[500];GetWindowTextW(a.search,s,500);a.query=s;a.filter();}return 0;
    case WM_CTLCOLOREDIT:SetTextColor((HDC)w,RGB(36,67,93));SetBkColor((HDC)w,RGB(242,250,255));return (LRESULT)a.editBrush;
    case WM_DROPFILES:if(p->kind==15){a.addShelfDrop((HDROP)w);DragFinish((HDROP)w);return 0;}a.receiveFiles(*p,(HDROP)w);return 0;
    case WM_WTSSESSION_CHANGE:if(p==&a.primary.dock){a.lastRemoteCheck=0;a.updateRemoteMode(now());if(w==WTS_SESSION_UNLOCK||w==WTS_REMOTE_CONNECT||w==WTS_REMOTE_DISCONNECT||w==WTS_SESSION_REMOTE_CONTROL)a.scheduleDisplayRecovery(true);}return 0;
    case WM_POWERBROADCAST:if(p==&a.primary.dock){if(w==PBT_APMSUSPEND_VALUE)a.suspendDisplay();else if(w==PBT_APMRESUMESUSPEND_VALUE||w==PBT_APMRESUMECRITICAL_VALUE||w==PBT_APMRESUMEAUTOMATIC_VALUE)a.scheduleDisplayRecovery(true);}return TRUE;
    case WM_DWMCOMPOSITIONCHANGED:if(p==&a.primary.dock)a.scheduleDisplayRecovery(true);return 0;
    case WM_DISPLAYCHANGE:if(p==&a.primary.dock)a.scheduleDisplayRecovery(false);return 0;
    case WM_DPICHANGED:{
        RECT suggested=l?*(RECT*)l:RECT{};
        p->scale=HIWORD(w)/96.f;
        if(p->kind==9&&l){
            MONITORINFO mi={sizeof(mi)};
            if(GetMonitorInfoW(MonitorFromRect(&suggested,MONITOR_DEFAULTTONEAREST),&mi)){
                p->scale=a.controlScale(p->scale,mi.rcWork);
                int width=(int)(a.ControlWidth*p->scale),height=(int)(a.ControlHeight*p->scale);
                suggested.left=std::clamp(suggested.left,mi.rcWork.left,mi.rcWork.right-width);
                suggested.top=std::clamp(suggested.top,mi.rcWork.top,mi.rcWork.bottom-height);
                suggested.right=suggested.left+width;suggested.bottom=suggested.top+height;
            }
        }
        if(p->surface){p->surface->scale=p->scale;p->surface->pw=p->surface->ph=0;}
        if(p->kind==0||p->kind==1){a.screen().dockRegionRect={-1,-1,-1,-1};if(!a.placingAnchors&&!a.systemSuspended)a.scheduleDisplayRecovery(false);return 0;}
        if(l)SetWindowPos(h,nullptr,suggested.left,suggested.top,suggested.right-suggested.left,suggested.bottom-suggested.top,SWP_NOACTIVATE|SWP_NOZORDER);a.paint(*p);if(p->kind==11)a.layoutOverview();return 0;}
    case WM_CAPTURECHANGED:if(p->kind==2||p->kind==4)a.fileDragPath.clear();if(p->kind==2&&!a.appDragKey.empty())a.cancelAppDrag();if(p->kind==9&&a.sliderDrag){a.sliderDrag=0;a.sliderValue=-1;a.paint(*p);}if(p->kind==0&&a.screen().drag>=0){KillTimer(h,5);a.screen().drag=-1;a.screen().dragging=false;a.screen().recycleHovered=false;a.screen().dragPanelHovered=false;a.screen().dragMix=0;a.paint(*p);}return 0;
    case WM_CANCELMODE:if(p->kind==2)a.cancelAppDrag();if(GetCapture()==h)ReleaseCapture();break;
    case WM_SHOWWINDOW:if(p->kind==9&&!w){a.sliderDrag=0;a.sliderValue=-1;if(GetCapture()==h)ReleaseCapture();}if(p->kind==2&&!w)a.cancelAppDrag(false);break;
    case WM_ACTIVATE:if(p->kind==11&&LOWORD(w)==WA_INACTIVE&&!a.menu){a.hideOverview();return 0;}if(LOWORD(w)==WA_INACTIVE&&(p->kind==8||p->kind==9||p->kind==13||p->kind==10||p->kind==14||p->kind==15)&&!(p->kind==10&&a.trayContext)&&!a.menu&&!a.sliderDrag)ShowWindow(h,SW_HIDE);return 0;
    case WM_CLOSE:if(p->kind==6){a.hidePreview();return 0;}if(p->kind==11){a.hideOverview();return 0;}if(p->kind==0||p->kind==1)a.shutdown();else if(p->kind==2)a.hidePanel();else if(p->kind!=7)ShowWindow(h,SW_HIDE);return 0;
    case WM_QUERYENDSESSION:return TRUE;
    case WM_ENDSESSION:if(w)a.shutdown();return 0;
    case WM_APP+6:a.framePosted=false;a.animationTick();return 0;
    case WM_APP+5:if(w&&a.cleanEvent)SetEvent(a.cleanEvent);PostQuitMessage(0);return 0;
    case WM_INSPECT:if(w==37&&a.safe){a.acceptTaskProgress(parseOr(readFile(a.data/L"tmp"/L"native-task-progress-fixture.json")));a.dump();return 1;}if(w==38&&a.safe){a.trayFixture=true;a.refreshTray();a.dump();return 1;}if(w==39&&a.safe){auto read=readSystemToasts();a.applySystemToasts(read.ok,read.access,read.error,read.items);a.dump();return 1;}if(w==40&&a.safe){a.resourcePopover();a.dump();return 1;}if(w==41&&a.safe){a.settings["topbarResources"]=l!=0;a.dump();return 1;}if(w==42&&a.safe){a.toggleClipboardPanel();a.dump();return 1;}if(w==43&&a.safe){a.settings["clipboardHistoryEnabled"]=l!=0;a.dump();return 1;}if(w==44&&a.safe){a.clipQuery=l?L"关键词":L"";a.clipVisible=cliphist::buildVisible(a.clipItems,a.clipQuery);a.clipPage=0;a.paint(a.clipboardWindow);a.dump();return 1;}if(w==36&&a.safe){a.settings["multiDisplayShell"]=l!=0;a.reconcileDisplays();a.merge();a.dump();return 1;}if((w==34||w==35)&&a.safe){auto fixture=parseOr(readFile(a.data/L"tmp"/L"native-custom-icon-fixture.json"));auto path=wide(fixture["path"].str());if(w==34)a.setCustomIcon(path,wide(fixture["source"].str()));else a.restoreCustomIcon(path);a.dump();return 1;}if(w==33&&a.safe){a.fixtureDisplays=l!=0;a.reconcileDisplays();a.merge();a.dump();return 1;}if(w==30&&l==2){atomicWrite(a.data/L"tmp"/L"native-tray-panel-items.json",a.trayItems.dump());return 1;}if(w==30){bool raw=l!=0;a.helper(raw?L"tray-host raw":L"tray-host list --native",[&a,raw](std::string result){atomicWrite(a.data/L"tmp"/(raw?L"native-tray-raw.json":L"native-tray-diagnostics.json"),result);});return 1;}if(w==32&&a.safe){a.forceGraphicsReset=true;a.scheduleDisplayRecovery(true);return 1;}if(w==31&&a.safe){a.scheduleDisplayRecovery(true);return 1;}if(w==0){a.dump();return 1;}if(!a.safe&&w>=21&&w<=25&&GetEnvironmentVariableW(L"DESKTOP_VAULT_SHELL_FIXTURES",nullptr,0)){if(w==21)a.openNativeTray();if(w==22)a.closeNativeTray();if(w==23||w==24){a.settings["dockReplaceTaskbar"]=w==24;a.syncSystem();a.chooseMonitor(true);}if(w==25){a.remoteFixture=l?1:0;a.lastRemoteCheck=0;a.updateRemoteMode(now());}return 1;}if(a.safe){if(w==1)a.showPanel();if(w==25)a.showLaunchpad();if(w==26){auto extra=std::vector<InstalledApp>{};scanAppShortcuts(a.data/L"tmp"/L"native-launchpad-fixtures",L"测试夹具",extra);a.applications.insert(a.applications.end(),extra.begin(),extra.end());mergeInstalledApps(a.applications);a.filterApps();}if(w==2)a.showOptions();if(w==3)a.refreshTasks();if(w==4)a.openStack(a.root.wstring());if(w==7){for(size_t i=0;i<a.screen().items.size();++i)for(auto&t:a.screen().items[i].windows)if(t.h==(HWND)l){a.showPreview((int)i);break;}}if(w==10)a.controls();if(w==11)a.showCalendar();if(w==12)a.trayMenu(false);if(w==13)a.controlView("wifi");if(w==27)a.loadControlFixture();if(w==28)a.showOverview();if(w==29){Task origin;for(auto&t:a.tasks)if(t.h==(HWND)l)origin=t;a.showOverview(true,&origin);}if(w==14)a.calendarStep(1);if(w==15)a.calendarStep(-1);if(w==16)a.launchApplication((a.data/L"tmp"/(l==1?L"NativeOpeningPrintable.exe":L"NativeOpening.exe")).wstring());if(w==17)a.launchApplication((a.data/L"tmp"/L"NativeLaunchWrapper.exe").wstring());if(w==18){a.snapshots.clear();a.warmShot=Screenshot{};}if(w==20){auto fixture=Json::parse(readFile(a.data/L"tmp"/L"native-notification-fixture.json"));a.acceptNotifications(fixture["notices"],(uint64_t)fixture["next"].num());}if(w==19){a.trayItems["items"]=Json::Array{};Json entry=Json::Object{};entry["key"]="fixture";entry["n"]="Temporary icon";a.trayItems["items"].items().push_back(entry);a.paint(a.trayWindow);}if(w==9)a.shutdown();a.dump();return 1;}return 0;
    case WM_APP+41:if(!a.safe)return 0;if(w==1){a.remoteFixture=l?1:0;a.lastRemoteCheck=0;a.updateRemoteMode(now());}if(w==2)a.showDesktop();if(w==3)a.showWeather();a.dump();return 1;
    case WM_ACTION:if(a.safe&&IsWindow((HWND)l)&&titleOf((HWND)l).find(L"Vault shell fixture")==0){if(w==1){a.focus((HWND)l);a.active=(HWND)l;a.minimize((HWND)l);}if(w==2)a.restore((HWND)l);if(w==3)a.close((HWND)l);return 1;}return 0;
    }}catch(const std::exception&e){a.log(std::string("window message: ")+e.what());}return DefWindowProcW(h,m,w,l);}

static std::wstring mutexName(const fs::path&root){return L"Local\\DesktopVault.Native."+std::to_wstring(std::hash<std::wstring>{}(lower(root.wstring())));}
static void releaseOpening(const fs::path&root,DWORD owner){auto file=root/L"data"/L"tmp"/(L"native-opening-"+std::to_wstring(owner)+L".json");try{auto j=Json::parse(readFile(file));HWND h=(HWND)(intptr_t)j["hwnd"].num();DWORD pid=0;GetWindowThreadProcessId(h,&pid);if(IsWindow(h)&&pid==(DWORD)j["pid"].num()){LONG_PTR oldEx=(LONG_PTR)j["ex"].num();if(oldEx&WS_EX_LAYERED)SetLayeredWindowAttributes(h,(COLORREF)j["color"].num(),(BYTE)j["alpha"].num(255),(DWORD)j["alphaFlags"].num());else SetWindowLongPtrW(h,GWL_EXSTYLE,GetWindowLongPtrW(h,GWL_EXSTYLE)&~WS_EX_LAYERED);BOOL transition=j["transition"].boolean();DwmSetWindowAttribute(h,DWMWA_TRANSITIONS_FORCEDISABLED,&transition,sizeof(transition));RedrawWindow(h,nullptr,nullptr,RDW_INVALIDATE|RDW_FRAME);}DeleteFileW(file.c_str());}catch(...){} }
static int watchdog(const fs::path&root,DWORD pid){HANDLE clean=OpenEventW(SYNCHRONIZE,FALSE,(L"Local\\DesktopVault.Native.Clean."+std::to_wstring(pid)).c_str());HANDLE parent=OpenProcess(SYNCHRONIZE,FALSE,pid);if(parent){WaitForSingleObject(parent,INFINITE);CloseHandle(parent);}releaseOpening(root,pid);Sleep(1800);bool done=clean&&WaitForSingleObject(clean,0)==WAIT_OBJECT_0;if(clean)CloseHandle(clean);if(done){App::finishStarting(root,pid);return 0;}HANDLE active=OpenMutexW(SYNCHRONIZE,FALSE,mutexName(root).c_str());if(active){CloseHandle(active);App::finishStarting(root,pid);return 0;}Child helper;if(helper.start(root/L"app"/L"bin"/L"DesktopIcons.exe",L"serve",true)){helper.request(L"tray-host stop");helper.request(L"topbar-release");helper.request(L"taskbar-show");helper.request(L"show");}App::finishStarting(root,pid);return 0;}
static bool workerPrioritySelfTest(){
    HANDLE entered=CreateEventW(nullptr,TRUE,FALSE,nullptr),release=CreateEventW(nullptr,TRUE,FALSE,nullptr),done=CreateEventW(nullptr,TRUE,FALSE,nullptr);
    if(!entered||!release||!done){if(entered)CloseHandle(entered);if(release)CloseHandle(release);if(done)CloseHandle(done);return false;}
    std::vector<int> order;bool completed=false;
    {Worker worker;worker.add([&]{SetEvent(entered);WaitForSingleObject(release,3000);});
    bool started=WaitForSingleObject(entered,3000)==WAIT_OBJECT_0;
    worker.add([&]{order.push_back(3);SetEvent(done);});worker.add([&]{order.push_back(1);},true);worker.add([&]{order.push_back(2);},true);
    SetEvent(release);completed=started&&WaitForSingleObject(done,3000)==WAIT_OBJECT_0;}
    CloseHandle(entered);CloseHandle(release);CloseHandle(done);return completed&&order==std::vector<int>({1,2,3});
}
static int selftest(const fs::path&root){int count=0;auto test=[&](bool b){if(!b)throw std::runtime_error("Native test "+std::to_string(count+1)+" failed");++count;};Json j=Json::parse("{\"a\":[true,3,\"\\u6d45\\u6c34\\ud83c\\udf0a\"],\"unknown\":{\"keep\":17}}");test(j["a"].items().size()==3);test(j["a"].items()[2].str()==utf8(L"浅水🌊"));test(Json::parse(j.dump())["unknown"]["keep"].num()==17);j["new"]=true;test(Json::parse(j.dump())["unknown"]["keep"].num()==17);for(auto&s:{"{\"x\":1,}","[01]","[1e]","\"\\ud800\"","{\"x\":true}junk"}){bool bad=false;try{Json::parse(s);}catch(...){bad=true;}test(bad);}test(wide(utf8(L"C:\\用户\\浅水蓝 🐳.lnk"))==L"C:\\用户\\浅水蓝 🐳.lnk");test(winShunSearchUri(L"合同 A&B%")==L"winshun://search?q=%E5%90%88%E5%90%8C%20A%26B%25");test(winShunSearchUri(L"文件+路径/")==L"winshun://search?q=%E6%96%87%E4%BB%B6%2B%E8%B7%AF%E5%BE%84%2F");test(quote(L"C:\\a b\\")==L"\"C:\\a b\\\\\"");fs::path temp=root/L"data"/L"tmp"/(L"native-tests-"+std::to_wstring(GetCurrentProcessId()));fs::create_directories(temp/L"root"/L"folder2");fs::create_directories(temp/L"root"/L"folder10");atomicWrite(temp/L"root"/L"hello.txt","test");atomicWrite(temp/L"root"/L"desktop.ini","ignore");atomicWrite(temp/L"root"/L".hidden","ignore");atomicWrite(temp/L"root"/L"file10.txt","10");atomicWrite(temp/L"root"/L"file2.txt","2");auto entries=scanFolder(temp/L"root");test(entries.size()==5);test(entries[0].name==L"folder2"&&entries[1].name==L"folder10");test(entries[2].name==L"file2.txt");test(within(temp/L"root",temp/L"root"/L"hello.txt"));test(!within(temp/L"root",temp));test(!within(temp/L"root",temp/L"root-other"));atomicWrite(temp/L"settings.json",j.dump());test(Json::parse(readFile(temp/L"settings.json"))["new"].boolean());atomicWrite(temp/L"settings.json",Json("replacement").dump());test(Json::parse(readFile(temp/L"settings.json")).str()=="replacement");test(!fs::exists(temp/L"settings.json.native-tmp"));std::vector<BYTE>whiteIcon(32*32*4,255);test(opaqueWhiteIconPixels(whiteIcon.data(),1024));for(size_t i=3;i<whiteIcon.size();i+=4)whiteIcon[i]=0;test(!opaqueWhiteIconPixels(whiteIcon.data(),1024));for(int y=8;y<24;++y)for(int x=8;x<24;++x){auto offset=((size_t)y*32+x)*4;whiteIcon[offset]=whiteIcon[offset+1]=whiteIcon[offset+2]=whiteIcon[offset+3]=255;}test(!opaqueWhiteIconPixels(whiteIcon.data(),1024));test(weatherSearch(L"山西省太原市").terms.front()==L"太原");test(weatherSearch(L" 太原市 ").terms.front()==L"太原");test(weatherSearch(L"广西壮族自治区南宁市").terms.front()==L"南宁");test(weatherSearch(L"太原市小店区").terms.front()==L"太原");test(weatherSearch(L"New York").terms.front()==L"New York");Json region=Json::parse("{\"admin1\":\"山西\",\"country_code\":\"CN\"}");test(weatherRegionMatches(weatherSearch(L"山西省太原市"),region));region["admin1"]="福建省";test(!weatherRegionMatches(weatherSearch(L"山西省太原市"),region));double lat=0,lon=0;test(weatherCoordinates(L"37.87，112.56",lat,lon)&&lat>37&&lon>112);for(auto&invalid:{L"nan,112",L"37.8,112oops",L"91,112"}){bool bad=false;try{weatherCoordinates(invalid,lat,lon);}catch(...){bad=true;}test(bad);}Json fallback=Json::parse("{\"current_condition\":[{\"temp_C\":\"8\",\"FeelsLikeC\":\"7\",\"humidity\":\"49\",\"windspeedKmph\":\"5\",\"weatherCode\":\"152\"}],\"weather\":[{\"mintempC\":\"4\",\"maxtempC\":\"16\"}]}");auto weatherData=weatherFallbackData(fallback);test(weatherData["temperature"].num()==8&&weatherData["low"].num()==4&&weatherData["high"].num()==16);test(weatherData["description"].str()=="霾");bool badWeather=false;try{weatherFallbackData(Json::Object{});}catch(...){badWeather=true;}test(badWeather);test(dockMustYieldToTaskbar(true,false,false)&&dockMustYieldToTaskbar(false,true,true)&&!dockMustYieldToTaskbar(false,true,false)&&!dockMustYieldToTaskbar(false,false,true));test(taskbarRepairSucceeded("HIDDEN")&&taskbarRepairSucceeded(" HIDDEN\r\n")&&taskbarRepairSucceeded("{\"ok\":true}")&&!taskbarRepairSucceeded("FAILED")&&!taskbarRepairSucceeded("")&&!taskbarRepairSucceeded("{\"ok\":false}")&&!taskbarRepairSucceeded("NOTFOUND"));test(taskbarRepairRetryDelay(1)==800&&taskbarRepairRetryDelay(2)==1600&&taskbarRepairRetryDelay(5)==8000&&taskbarRepairRetryDelay(99)==8000);test(workerPrioritySelfTest());
        {double v=0;test(inlinecmd::evaluate(L"=1+2*3",v)&&std::abs(v-7)<1e-9);test(inlinecmd::evaluate(L"calc (2+3)^2/5",v)&&std::abs(v-5)<1e-9);test(inlinecmd::evaluate(L"=-4+2^3",v)&&std::abs(v-4)<1e-9);test(!inlinecmd::evaluate(L"=1/0",v));test(inlinecmd::evaluate(L"1+2",v)&&std::abs(v-3)<1e-9);test(inlinecmd::evaluate(L"12*(3+4)",v)&&std::abs(v-84)<1e-9);test(inlinecmd::evaluate(L"2^10",v)&&std::abs(v-1024)<1e-9);test(!inlinecmd::evaluate(L"chrome",v));{std::wstring cvt;test(smartlauncher::convertUnits(L"convert 10 km to mi",cvt)&&cvt.find(L"6.21371")!=std::wstring::npos);test(smartlauncher::convertUnits(L"换算 100 c to f",cvt)&&cvt.find(L"212")!=std::wstring::npos);test(smartlauncher::convertUnits(L"convert 1024 mb to gb",cvt)&&cvt.find(L"= 1 gb")!=std::wstring::npos);test(!smartlauncher::convertUnits(L"convert 10 km to kg",cvt));test(smartlauncher::looksLikeArithmetic(L"12*3+1")&&!smartlauncher::looksLikeArithmetic(L"lock"));std::wstring enc;test(smartlauncher::base64Encode(L"hello 世界",enc)&&enc==L"aGVsbG8g5LiW55WM");std::wstring dec;test(smartlauncher::base64Decode(enc,dec)&&dec==L"hello 世界");test(smartlauncher::urlEncode(L"a b/中")==L"a%20b%2F%E4%B8%AD");test(smartlauncher::urlDecode(L"a%20b%2F%E4%B8%AD")==L"a b/中");}test(!inlinecmd::evaluate(L"=chrome",v));test(inlinecmd::evaluate(L"=2^10-1",v)&&std::abs(v-1023)<1e-9);test(inlinecmd::format(123456789.0)==L"123456789");}test(vaultres::resourceDetailHeight(1)==468&&vaultres::resourceDetailHeight(3)==576);test(vaultmeta::frequentScore(10,static_cast<double>(timestamp()),static_cast<double>(timestamp()))>vaultmeta::frequentScore(10,static_cast<double>(timestamp())-20.0*86400000.0,static_cast<double>(timestamp())));test(vaultmeta::frequentScore(10,static_cast<double>(timestamp()),static_cast<double>(timestamp()))>vaultmeta::frequentScore(1,static_cast<double>(timestamp()),static_cast<double>(timestamp())));test(!worldCityCatalog().empty()&&findWorldCity(L"Asia/Tokyo")!=nullptr&&findWorldCity(L"no/such")==nullptr);{SYSTEMTIME z={},local={};GetLocalTime(&local);test(currentTimeInZone(L"Tokyo Standard Time",z)&&z.wHour>=0&&z.wHour<24);test(worldDayLabel(local,local)==L"今天");}test(vaultres::usedPercent(0,0)==-1);test(vaultres::usedPercent(100,25)==75);test(vaultres::usedPercent(100,200)==-1);test(vaultres::clampPercent(150)==100&&vaultres::clampPercent(-3)==0);test(vaultres::alarm(85,85)&&!vaultres::alarm(84,85));test(vaultres::formatRateShort(0)==L"0B"&&vaultres::formatRateShort(512)==L"512B");test(vaultres::formatRateShort(1536)==L"1.5K");test(vaultres::formatRateShort(1024.0*1024*3.5)==L"3.5M");test(vaultres::formatBytes(25ULL*1024*1024*1024)==L"25.0 GB");test(vaultres::percentText(-1)==L"–"&&vaultres::percentText(42)==L"42%");test(vaultres::formatRate(1280.0).find(L"KB/s")!=std::wstring::npos);test(cliphist::singleLine(L"a\nb\tc")==L"a b c");test(cliphist::singleLine(L"xyz",2)==L"xy…");test(cliphist::pageCount(0)==1&&cliphist::pageCount(5)==1&&cliphist::pageCount(6)==2);test(cliphist::clampPage(9,11)==2&&cliphist::clampPage(-3,11)==0);unsigned char dib[64]={};int32_t w=640,h=-480;uint16_t bpp=32;memcpy(dib+4,&w,4);memcpy(dib+8,&h,4);memcpy(dib+14,&bpp,2);auto di=cliphist::parseDib(dib,64);test(di.ok&&di.width==640&&di.height==480&&di.bits==32&&di.topDown);test(!cliphist::parseDib(dib,30).ok);int32_t badW=-1;memcpy(dib+4,&badW,4);test(!cliphist::parseDib(dib,64).ok);{uint32_t hs=40;memcpy(dib,&hs,4);test(cliphist::bmpPixelOffset(dib,64)==54);}cliphist::Entry pe;pe.id=1;pe.kind=cliphist::Text;pe.text=L"hello";pe.pinned=true;cliphist::Entry u1;u1.id=2;u1.text=L"u1";cliphist::Entry u2;u2.id=3;u2.text=L"u2";std::vector<cliphist::Entry> ev{pe,u1,u2};cliphist::evictOverflow(ev,1,200);test(ev.size()==2&&ev[0].pinned&&ev[1].id==2);auto vis=cliphist::buildVisible(ev,L"");test(vis.size()==2&&vis[0]==0&&vis[1]==1);vis=cliphist::buildVisible(ev,L"HELLO");test(vis.size()==1&&vis[0]==0);test(cliphist::findDuplicate(ev,pe)==0&&cliphist::findDuplicate(ev,u1)==1);cliphist::Entry im;im.kind=cliphist::Image;im.hash=42;im.dibBytes=100;cliphist::Entry im2=im;cliphist::Entry txt=u1;test(cliphist::findDuplicate({im,txt},im2)==0);int hist[4]={0},nHist=0;for(int v=1;v<=6;++v)vaultres::pushHistory(hist,nHist,v);test(nHist==4&&hist[0]==3&&hist[3]==6);test(!vaultres::netRates({1,2,false},{5,6,true},1.0).valid);test(!vaultres::netRates({10,20,true},{5,25,true},1.0).valid);auto nr=vaultres::netRates({1000,2000,true},{5000,8000,true},2.0);test(nr.valid&&std::abs(nr.rx-2000)<1e-6&&std::abs(nr.tx-3000)<1e-6);auto zeroRate=vaultres::netRates({10,10,true},{20,30,true},0.0);test(!zeroRate.valid);
        test(vaultmeta::matchScore(L"微信",L"wx")>50);test(vaultmeta::matchScore(L"微信",L"weixin")>50);test(vaultmeta::matchScore(L"腾讯会议",L"txhy")>0);test(vaultmeta::matchScore(L"Google Chrome",L"chrome")>50);test(vaultmeta::matchScore(L"Google Chrome",L"chrme")>0);test(vaultmeta::matchScore(L"记事本",L"jsb")>0);test(vaultmeta::matchScore(L"微信",L"weixin")>50);test(vaultmeta::matchScore(L"企业微信",L"qywx")>0||vaultmeta::matchScore(L"企业微信",L"weixin")>0);test(vaultmeta::matchScore(L"Google Chrome",L"chrme")>0);test(vaultmeta::matchScore(L"Google Chrome",L"chrome")>50);test(vaultmeta::matchScore(L"微信",L"zzz")==0);test(vaultmeta::frequentScore(10,0,1e12)>vaultmeta::frequentScore(1,0,1e12));test(vaultmeta::frequentScore(30,1e12-60.0*86400000.0,1e12)<vaultmeta::frequentScore(3,1e12,1e12));{std::wstring t,b;test(notificationTexts(L"WeChat",L"WeChat",L"WeChat",{L"WeChat",L"Alice",L"hello"},t,b)&&t==L"Alice"&&b==L"hello");test(notificationTexts(L"WeChat",L"WeChat",L"WeChat",{L"Alice",L"hello"},t,b)&&t==L"Alice"&&b==L"hello");test(notificationTexts(L"WeChat",L"WeChat",L"WeChat",{L"WeChat"},t,b)&&t==L"WeChat"&&b.empty());test(notificationTexts(L"WeChat",L"WeChat",L"WeChat",{L"Alice"},t,b)&&t==L"WeChat"&&b==L"Alice");test(!notificationTexts(L"WeChat",L"WeChat",L"WeChat",{},t,b));}dvtheme::selfTest(test,temp/L"themes-test");dvplugin::selfTest(test);dvorganize::selfTest(test);std::error_code ec;fs::remove_all(temp,ec);atomicWrite(root/L"data"/L"tmp"/L"native-test-results.json",std::string("{\"passed\":")+std::to_string(count)+",\"failed\":0}\n");return 0;}
int WINAPI wWinMain(HINSTANCE,HINSTANCE,LPWSTR,int){SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);OleInitialize(nullptr);PROCESS_POWER_THROTTLING_STATE power={};power.Version=PROCESS_POWER_THROTTLING_CURRENT_VERSION;power.ControlMask=PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION;power.StateMask=0;SetProcessInformation(GetCurrentProcess(),ProcessPowerThrottling,&power,sizeof(power));int argc=0;LPWSTR*argv=CommandLineToArgvW(GetCommandLineW(),&argc);wchar_t exe[32768];GetModuleFileNameW(nullptr,exe,32768);fs::path root=fs::path(exe).parent_path().parent_path().parent_path();bool safe=false,diagnosticState=false;fs::path requested;for(int i=1;i<argc;++i){if(std::wstring(argv[i])==L"--safe")safe=true;if(std::wstring(argv[i])==L"--diagnostic-state")diagnosticState=true;if(std::wstring(argv[i])==L"--root"&&i+1<argc)requested=argv[++i];}if(!requested.empty())root=fs::absolute(requested);try{if(argc>2&&std::wstring(argv[1])==L"--watchdog")return watchdog(root,(DWORD)_wtoi(argv[2]));if(argc>1&&std::wstring(argv[1])==L"--self-test")return selftest(root);HANDLE mutex=CreateMutexW(nullptr,FALSE,(mutexName(root)+(safe?L".safe":L"")).c_str());if(GetLastError()==ERROR_ALREADY_EXISTS){HWND existing=FindWindowW(L"DesktopVault.Native",L"桌面仓库 · Dock");if(existing)PostMessageW(existing,WM_HOTKEY,1,0);CloseHandle(mutex);return 0;}INITCOMMONCONTROLSEX ic={sizeof(ic),ICC_STANDARD_CLASSES};InitCommonControlsEx(&ic);App app(root,safe,diagnosticState);app.mutex=mutex;instance=&app;app.init();Child guard;if(!safe){std::wstring args=L"--watchdog "+std::to_wstring(GetCurrentProcessId())+L" --root "+quote(root.wstring());guard.start(exe,args);if(guard.process){CloseHandle(guard.process);guard.process=nullptr;}}MSG msg;while(GetMessageW(&msg,nullptr,0,0)>0){if(app.routeSearchKey(msg))continue;TranslateMessage(&msg);DispatchMessageW(&msg);}for(Window*w:{&app.overview,&app.controlWindow,&app.trayWindow,&app.calendarWindow,&app.notifications,&app.preview,&app.options,&app.stack,&app.panel,&app.flight,&app.screen().top,&app.screen().dock})if(w->h)DestroyWindow(w->h);instance=nullptr;OleUninitialize();return 0;}catch(const std::exception&e){try{atomicWrite(root/L"data"/L"tmp"/L"native-error.txt",e.what());}catch(...){}MessageBoxW(nullptr,wide(e.what()).c_str(),L"桌面仓库原生版启动失败",MB_OK|MB_ICONERROR);return 1;}}
