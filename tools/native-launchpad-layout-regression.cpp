#include "../native/launchpad_layout.h"
#include <iostream>

int wmain(int argc,wchar_t**argv){
    int passed=0;auto check=[&](bool ok,const char*label){if(!ok)throw std::runtime_error(label);++passed;std::cout<<"PASS "<<label<<"\n";};
    try{
        const std::wstring a=L"target:c:\\app.exe|--profile a",b=L"target:c:\\app.exe|--profile A",c=L"id:store!app",d=L"path:c:\\portable.lnk";
        LaunchpadLayout l;l.read(Json{});l.sync({a,b,c,a});check(l.order==std::vector<std::wstring>{a,b,c},"new catalog retains case-sensitive launch arguments and removes duplicate identities");
        check(l.move(c,{},a)&&l.order==std::vector<std::wstring>{c,a,b},"root order moves an application before its anchor");
        check(!l.move(a,{},L"missing")&&l.order==std::vector<std::wstring>{c,a,b},"invalid anchor cannot lose a dragged application");
        auto f=l.group(b,a);check(!f.empty()&&l.order==std::vector<std::wstring>{c,f},"grouping replaces the target at its saved root position");
        check(l.folder(f)->apps==std::vector<std::wstring>{a,b}&&l.owner(b)==f,"grouping owns each application once");
        check(l.rename(f,L"  开发工具 🐳  ")&&l.folder(f)->name==L"开发工具 🐳","folder names support Chinese and emoji and trim whitespace");
        check(!l.rename(f,L" \n ")&&l.folder(f)->name==L"开发工具 🐳","empty rename preserves the original folder name");
        auto second=l.create(L"第二组");check(!second.empty()&&!l.move(f,second),"folder nesting is rejected without modifying membership");
        check(l.move(b,second)&&l.folder(f)->apps==std::vector<std::wstring>{a}&&l.owner(b)==second,"moving between folders removes the old membership");
        check(l.move(c,second,b)&&l.folder(second)->apps==std::vector<std::wstring>{c,b},"folder contents support ordering");
        check(l.move(b,second,c)&&l.folder(second)->apps==std::vector<std::wstring>{b,c},"reordering within the same folder preserves both items");
        auto before=l.json().dump();check(!l.move(second,second)&&l.json().dump()==before,"self drop cannot corrupt a folder");
        l.sync({c,d});check(l.owner(a)==f&&l.owner(b)==second&&l.order.back()==d,"rescan retains missing apps and appends newly installed apps");
        fs::path file=fs::path(argv[1])/L"layout-roundtrip.json";atomicWrite(file,l.json().dump());LaunchpadLayout restored;restored.read(Json::parse(readFile(file)));
        check(restored.json().dump()==l.json().dump(),"disk roundtrip restores exact folder names, membership, and ordering");
        restored.sync({a,b,c,d});check(restored.json().dump()==l.json().dump(),"reinstalled application returns to its previous folder");
        check(restored.move(a,{},f,true)&&restored.owner(a).empty(),"moving out of a folder restores the app beside its folder");
        check(restored.folder(f)&&restored.folder(f)->apps.empty(),"empty named folders remain available for later use");
        check(restored.dissolve(second)&&!restored.folder(second)&&restored.contains(b)&&restored.contains(c),"dissolving preserves every contained application");
        check(std::find(restored.order.begin(),restored.order.end(),b)<std::find(restored.order.begin(),restored.order.end(),c),"dissolving retains the folder's internal order");
        Json broken=Json::parse(R"({"order":["id:a","id:a","folder:missing",null,"folder:x","folder:x"],"folders":[{"id":"folder:x","name":" ","apps":["id:a","id:a","id:b"]},{"id":"folder:y","name":"Y","apps":["id:b","id:c"]},{"id":"folder:x","name":"duplicate","apps":["id:d"]}]})");
        LaunchpadLayout repaired;repaired.read(broken);check(repaired.order==std::vector<std::wstring>{L"folder:x",L"folder:y"},"malformed root entries, duplicates, and orphan references are normalized");
        check(repaired.folder(L"folder:x")->apps==std::vector<std::wstring>{L"id:a",L"id:b"}&&repaired.folder(L"folder:y")->apps==std::vector<std::wstring>{L"id:c"},"duplicate folder ownership is repaired deterministically");
        check(repaired.folder(L"folder:x")->name==L"未命名文件夹","damaged folder name receives a usable fallback");
        check(!repaired.dissolve(L"folder:missing")&&!repaired.move(L"id:unknown"),"stale actions fail without inserting ghost applications");
        auto snapshot=repaired.json().dump();check(repaired.group(L"id:a",L"id:a").empty()&&repaired.json().dump()==snapshot,"self grouping is a safe no-op");
        for(int n=0;n<200;n++)repaired.create(L"文件夹");check(repaired.folders.size()==128,"folder metadata has a fixed capacity");
        check(LaunchpadLayout::name(std::wstring(100,L'字')).size()==40,"long folder names are bounded");
        std::cout<<"{\"passed\":"<<passed<<",\"failed\":0}\n";return 0;
    }catch(const std::exception&e){std::cerr<<"FAIL "<<e.what()<<"\n";return 1;}
}
