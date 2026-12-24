#pragma once
// DesktopVault Theme Engine 2.0
// A theme is a small, local, data-only document. It never executes code.
// Built-in themes are materialised under data/themes/*.theme.json so users can
// copy, edit and share them. Rendering reads the active token set from here.
#include "core.h"
#include <set>

namespace dvtheme {

struct Rgba { float r=0,g=0,b=0,a=1; };

struct Theme {
    std::string id,name,description,author,version;
    bool dark=false,builtin=false,valid=false;
    Rgba accent{0.290196f,0.639216f,1.f,1.f};
    Rgba surface{0.80f,0.92f,0.985f,1.f};
    Rgba text{0.14f,0.26f,0.36f,1.f};
    Rgba textMuted{0.42f,0.55f,0.66f,1.f};
    float glassDensity=1.f;
    float radiusScale=1.f;
    std::wstring source;
};

struct LoadResult { std::vector<Theme> themes; std::vector<std::string> errors; };

inline float clamp01(float v){return std::clamp(v,0.f,1.f);}
inline float luma(const Rgba&c){return 0.2126f*c.r+0.7152f*c.g+0.0722f*c.b;}
inline Rgba mix(const Rgba&a,const Rgba&b,float t){t=clamp01(t);return {a.r+(b.r-a.r)*t,a.g+(b.g-a.g)*t,a.b+(b.b-a.b)*t,a.a+(b.a-a.a)*t};}
inline Rgba opaque(const Rgba&c){Rgba o=c;o.a=1.f;return o;}

inline std::string hex(const Rgba&c){
    static const char*digits="0123456789abcdef";
    auto byte=[](float v){return (unsigned)std::lround(std::clamp(v,0.f,1.f)*255.f);};
    unsigned r=byte(c.r),g=byte(c.g),b=byte(c.b);char out[8]={'#',digits[(r>>4)&15],digits[r&15],digits[(g>>4)&15],digits[g&15],digits[(b>>4)&15],digits[b&15],0};
    return std::string(out);
}

inline bool parseColorHex(std::string s,Rgba&out){
    while(!s.empty()&&(s.front()==' '||s.front()=='\t'||s.front()=='\r'||s.front()=='\n'))s.erase(s.begin());
    while(!s.empty()&&(s.back()==' '||s.back()=='\t'||s.back()=='\r'||s.back()=='\n'))s.pop_back();
    if(s.size()==6)s.insert(s.begin(),'#');
    if(s.size()!=7||s[0]!='#')return false;
    unsigned n=0;
    for(size_t i=1;i<s.size();++i){
        char c=s[i];n<<=4;
        if(c>='0'&&c<='9')n+=(unsigned)(c-'0');
        else if(c>='a'&&c<='f')n+=(unsigned)(c-'a'+10);
        else if(c>='A'&&c<='F')n+=(unsigned)(c-'A'+10);
        else return false;
    }
    out.r=((n>>16)&255)/255.f;out.g=((n>>8)&255)/255.f;out.b=(n&255)/255.f;out.a=1.f;return true;
}

inline bool validId(const std::string&id){
    if(id.empty()||id.size()>48)return false;
    for(unsigned char c:id)if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='-'||c=='_'))return false;
    return true;
}

inline Theme makeAqua(){
    Theme t;t.id="aqua";t.name="浅水蓝";t.description="默认主题：清透的浅水蓝玻璃与柔和圆角";t.author="DesktopVault";t.version="1.0.0";t.builtin=true;t.valid=true;t.dark=false;
    parseColorHex("#4aa3ff",t.accent);t.surface=Rgba{0.80f,0.92f,0.985f,1.f};t.text=Rgba{0.14f,0.26f,0.36f,1.f};t.textMuted=Rgba{0.42f,0.55f,0.66f,1.f};t.glassDensity=1.f;t.radiusScale=1.f;return t;
}
inline Theme makeMidnight(){
    Theme t=makeAqua();t.id="midnight";t.name="深海夜色";t.description="深蓝墨色玻璃、冷调高亮，适合夜间与长时间使用";t.dark=true;
    parseColorHex("#5aa7ff",t.accent);t.surface=Rgba{0.070f,0.098f,0.155f,1.f};t.text=Rgba{0.93f,0.96f,1.f,1.f};t.textMuted=Rgba{0.64f,0.73f,0.85f,1.f};t.glassDensity=3.f;t.radiusScale=1.f;return t;
}
inline Theme makeAmber(){
    Theme t=makeAqua();t.id="amber";t.name="琥珀夜";t.description="暖橙强调色搭配墨褐底色，圆润柔和的夜间氛围";t.dark=true;
    parseColorHex("#f5a35c",t.accent);t.surface=Rgba{0.112f,0.086f,0.094f,1.f};t.text=Rgba{1.f,0.95f,0.90f,1.f};t.textMuted=Rgba{0.80f,0.69f,0.62f,1.f};t.glassDensity=3.f;t.radiusScale=1.2f;return t;
}
inline Theme makeDawn(){
    Theme t=makeAqua();t.id="dawn";t.name="晨光";t.description="暖纸色浅色主题，给桌面添一点温度与更柔和的圆角";t.dark=false;
    parseColorHex("#a9581f",t.accent);t.surface=Rgba{0.962f,0.935f,0.886f,1.f};t.text=Rgba{0.22f,0.16f,0.12f,1.f};t.textMuted=Rgba{0.47f,0.39f,0.33f,1.f};t.glassDensity=1.f;t.radiusScale=1.25f;return t;
}
inline Theme makeNebula(){
    Theme t=makeAqua();t.id="nebula";t.name="星云";t.description="紫罗兰光晕与深空底色，圆润、柔和的夜间风格";t.dark=true;
    parseColorHex("#c7a4ff",t.accent);t.surface=Rgba{0.095f,0.078f,0.150f,1.f};t.text=Rgba{0.96f,0.94f,1.f,1.f};t.textMuted=Rgba{0.72f,0.67f,0.84f,1.f};t.glassDensity=3.f;t.radiusScale=1.35f;return t;
}
inline Theme makeContrast(){
    Theme t=makeAqua();t.id="contrast";t.name="高对比";t.description="近黑底板、利落小圆角与高可见度蓝色，适合长时间辨读";t.dark=true;
    parseColorHex("#2f7fe6",t.accent);t.surface=Rgba{0.015f,0.018f,0.025f,1.f};t.text=Rgba{1.f,1.f,1.f,1.f};t.textMuted=Rgba{0.82f,0.84f,0.88f,1.f};t.glassDensity=5.5f;t.radiusScale=0.35f;return t;
}
inline std::vector<Theme> builtinThemes(){return {makeAqua(),makeMidnight(),makeAmber(),makeDawn(),makeNebula(),makeContrast()};}
inline bool isBuiltinId(const std::string&id){for(auto&t:builtinThemes())if(t.id==id)return true;return false;}

inline Json themeToJson(const Theme&t){
    Json tokens=Json::Object{};
    tokens["accent"]=hex(t.accent);tokens["surface"]=hex(t.surface);tokens["text"]=hex(t.text);tokens["textMuted"]=hex(t.textMuted);
    tokens["glassDensity"]=(double)t.glassDensity;tokens["radiusScale"]=(double)t.radiusScale;
    Json j=Json::Object{};j["schema"]=1;j["id"]=t.id;j["name"]=t.name;j["description"]=t.description;j["author"]=t.author;j["version"]=t.version;j["dark"]=t.dark;j["tokens"]=std::move(tokens);return j;
}

inline bool parseThemeJson(const Json&j,Theme&out,std::string&err){
    try{
        if(!j.object()){err="主题文件顶层需为 JSON 对象";return false;}
        Theme t=makeAqua();t.builtin=false;t.source.clear();
        t.id=j["id"].str();t.name=j["name"].str();
        if(!validId(t.id)){err="id 需为 1–48 个字母、数字、- 或 _";return false;}
        if(t.name.empty()){err="缺少 name";return false;}
        if(t.name.size()>60){err="name 长度需在 60 字节以内";return false;}
        if(j.has("description"))t.description=j["description"].str(t.description);
        if(j.has("author"))t.author=j["author"].str(t.author);
        if(j.has("version"))t.version=j["version"].str(t.version);
        if(j.has("dark")){if(!std::holds_alternative<bool>(j["dark"].v)){err="dark 需为布尔值";return false;}t.dark=j["dark"].boolean();}
        if(j.has("tokens")&&!j["tokens"].object()){err="tokens 需为对象";return false;}
        const Json&tk=j.has("tokens")?j["tokens"]:j;
        auto readColor=[&](const char*key,Rgba&dst)->bool{if(!tk.has(key))return true;if(!std::holds_alternative<std::string>(tk[key].v)||!parseColorHex(tk[key].str(),dst)){err=std::string("颜色 ")+key+" 需为 #RRGGBB";return false;}return true;};
        if(!readColor("accent",t.accent)||!readColor("surface",t.surface)||!readColor("text",t.text)||!readColor("textMuted",t.textMuted))return false;
        if(tk.has("glassDensity")){
            if(!std::holds_alternative<double>(tk["glassDensity"].v)){err="glassDensity 需为数字";return false;}
            t.glassDensity=std::clamp((float)tk["glassDensity"].num(1.0),0.5f,6.f);
        }else t.glassDensity=t.dark?3.f:1.f;
        if(tk.has("radiusScale")){
            if(!std::holds_alternative<double>(tk["radiusScale"].v)){err="radiusScale 需为数字";return false;}
            t.radiusScale=std::clamp((float)tk["radiusScale"].num(1.0),0.3f,2.f);
        }
        t.valid=true;out=t;return true;
    }catch(const std::exception&e){err=e.what();return false;}
}

inline void ensureBuiltinThemeFiles(const fs::path&dir){
    fs::create_directories(dir);
    for(auto&t:builtinThemes()){
        fs::path target=dir/(wide(t.id)+L".theme.json");
        std::error_code ec;if(!fs::exists(target,ec))atomicWrite(target,themeToJson(t).dump()+"\n");
    }
}

inline bool endsWithThemeJson(const fs::path&p){
    auto n=lower(p.filename().wstring());return n.size()>11&&n.compare(n.size()-11,11,L".theme.json")==0;
}

inline LoadResult loadThemes(const fs::path&dir){
    LoadResult r;std::map<std::string,Theme> loaded;std::vector<fs::path> files;std::error_code ec;
    for(fs::directory_iterator it(dir,ec),end;it!=end;it.increment(ec)){
        if(ec){r.errors.push_back("themes directory unreadable");break;}
        std::error_code fe;if(it->is_regular_file(fe)&&endsWithThemeJson(it->path()))files.push_back(it->path());
    }
    std::sort(files.begin(),files.end());
    for(auto&file:files){
        try{
            Json j=Json::parse(readFile(file));Theme t;std::string err;
            if(!parseThemeJson(j,t,err)){r.errors.push_back(utf8(file.filename().wstring())+": "+err);continue;}
            if(loaded.count(t.id)){r.errors.push_back(utf8(file.filename().wstring())+": duplicate id "+t.id);continue;}
            t.source=file.wstring();t.builtin=isBuiltinId(t.id);loaded[t.id]=t;
        }catch(const std::exception&e){r.errors.push_back(utf8(file.filename().wstring())+": "+e.what());}
    }
    for(auto&b:builtinThemes()){
        auto it=loaded.find(b.id);
        if(it!=loaded.end()){Theme t=it->second;t.builtin=true;r.themes.push_back(t);loaded.erase(it);}
        else r.themes.push_back(b);
    }
    std::vector<Theme> custom;for(auto&kv:loaded)custom.push_back(kv.second);
    std::sort(custom.begin(),custom.end(),[](const Theme&a,const Theme&b){return a.name==b.name?a.id<b.id:a.name<b.name;});
    for(auto&t:custom)r.themes.push_back(t);
    return r;
}

// Global active token set read by the Direct2D surface layer.
inline Theme& active(){static Theme current=makeAqua();return current;}
inline void setActive(const Theme&t){active()=t;}

// HSL helpers are used by the wallpaper palette generator and by tests.
struct Hsl { float h=0,s=0,l=0; };
inline Hsl rgbToHsl(const Rgba&c){
    float mx=std::max({c.r,c.g,c.b}),mn=std::min({c.r,c.g,c.b}),l=(mx+mn)/2.f,d=mx-mn;Hsl o;o.l=l;
    if(d<1e-6f){o.h=0;o.s=0;return o;}
    o.s=d/(1.f-std::abs(2.f*l-1.f));
    if(mx==c.r)o.h=std::fmod((c.g-c.b)/d+6.f,6.f);else if(mx==c.g)o.h=(c.b-c.r)/d+2.f;else o.h=(c.r-c.g)/d+4.f;
    o.h*=60.f;return o;
}
inline float hue2rgb(float p,float q,float t){
    if(t<0)++t;if(t>1)--t;if(t<1.f/6.f)return p+(q-p)*6.f*t;if(t<1.f/2.f)return q;if(t<2.f/3.f)return p+(q-p)*(2.f/3.f-t)*6.f;return p;
}
inline Rgba hslToRgb(float h,float s,float l){
    h=std::fmod(std::fmod(h,360.f)+360.f,360.f)/360.f;float q=l<0.5f?l*(1+s):l+s-l*s,p=2*l-q;
    return {hue2rgb(p,q,h+1.f/3.f),hue2rgb(p,q,h),hue2rgb(p,q,h-1.f/3.f),1.f};
}

// Deterministic palette extraction from a small (<=96x96) BGRA wallpaper sample.
// Large flat areas decide light/dark; the most vivid frequent clustered colour
// becomes the accent and is clamped into a readable lightness range.
inline Theme makeWallpaperTheme(const std::vector<unsigned char>&pixels,int w,int h,bool*ok=nullptr){
    if(ok)*ok=false;
    Theme t=makeAqua();t.id="wallpaper";t.name="壁纸取色";t.description="由当前桌面壁纸自动取色生成，可再次点击更新";t.builtin=false;t.valid=false;
    if(w<=0||h<=0||w>512||h>512||pixels.size()<(size_t)w*(size_t)h*4)return t;
    struct Bucket{double r=0,g=0,b=0;int n=0;};std::vector<Bucket>buckets(4096);
    double sumL=0;long long count=0;
    for(size_t i=0;i<(size_t)w*(size_t)h;++i){
        const unsigned char*p=&pixels[i*4];if(p[3]<128)continue;
        Rgba c{p[2]/255.f,p[1]/255.f,p[0]/255.f,1.f};sumL+=luma(c);++count;
        int r=(int)std::clamp(c.r*16.f,0.f,15.f),g=(int)std::clamp(c.g*16.f,0.f,15.f),b=(int)std::clamp(c.b*16.f,0.f,15.f);
        Bucket&k=buckets[(r*16+g)*16+b];k.r+=c.r;k.g+=c.g;k.b+=c.b;++k.n;
    }
    if(count<16)return t;
    bool dark=sumL/count<0.56f;
    double best=-1;Rgba chosen{0.29f,0.64f,1.f,1.f};
    for(auto&k:buckets){
        if(!k.n)continue;Rgba c{(float)(k.r/k.n),(float)(k.g/k.n),(float)(k.b/k.n),1.f};
        float mx=std::max({c.r,c.g,c.b}),mn=std::min({c.r,c.g,c.b}),chroma=mx-mn;Hsl hsl=rgbToHsl(c);
        double score=k.n*(0.18+chroma*1.45)*(hsl.l>0.10f?1.0:0.18)*(hsl.l<0.95f?1.0:0.30);
        if(score>best){best=score;chosen=c;}
    }
    Hsl ah=rgbToHsl(chosen);
    if(ah.s<0.10f){Rgba fb;parseColorHex(dark?"#5aa7ff":"#2f7fe6",fb);ah=rgbToHsl(fb);}
    ah.s=std::clamp(ah.s,0.55f,0.88f);ah.l=std::clamp(ah.l,dark?0.58f:0.36f,dark?0.72f:0.50f);
    Rgba accent=hslToRgb(ah.h,ah.s,ah.l);accent.a=1.f;t.accent=accent;t.dark=dark;
    Rgba white{1.f,1.f,1.f,1.f};
    if(dark){
        Rgba base{0.070f,0.095f,0.140f,1.f};Rgba surf=mix(base,opaque(accent),0.10f);t.surface=surf;
        t.text=mix(white,opaque(accent),0.04f);t.textMuted=mix(surf,t.text,0.66f);t.glassDensity=3.f;
    }else{
        Rgba base{0.94f,0.945f,0.94f,1.f};Rgba surf=mix(base,opaque(accent),0.12f);if(luma(surf)<0.80f)surf=mix(surf,white,0.42f);
        t.surface=surf;t.text=Rgba{0.13f,0.19f,0.27f,1.f};t.textMuted=Rgba{0.36f,0.44f,0.53f,1.f};t.glassDensity=1.f;
    }
    t.radiusScale=1.f;t.valid=true;if(ok)*ok=true;return t;
}

template<class Test> inline void selfTest(Test&&test,const fs::path&scratch={}){
    Rgba c;test(parseColorHex("#4aa3ff",c));test(std::abs(c.r-0.290196f)<1e-4f&&std::abs(c.g-0.639216f)<1e-4f&&std::abs(c.b-1.f)<1e-5f);test(hex(c)=="#4aa3ff");
    test(parseColorHex("4AA3FF",c)&&hex(c)=="#4aa3ff");test(!parseColorHex("#12345",c));test(!parseColorHex("#GGGGGG",c));test(!parseColorHex("",c));
    auto builtins=builtinThemes();test(builtins.size()==6);test(builtins.front().id=="aqua"&&wide(builtins.front().name)==L"浅水蓝");std::set<std::string> ids;for(auto&b:builtins){test(b.valid&&validId(b.id));ids.insert(b.id);}test(ids.size()==builtins.size());
    for(auto&b:builtins){Theme again;std::string err;test(parseThemeJson(themeToJson(b),again,err));test(again.id==b.id&&again.dark==b.dark&&hex(again.accent)==hex(b.accent));test(std::abs(again.radiusScale-b.radiusScale)<1e-3f);test(std::abs(again.glassDensity-b.glassDensity)<1e-3f);}
    Theme ok;std::string err;test(!parseThemeJson(Json::parse("[]"),ok,err)&&!err.empty());test(!parseThemeJson(Json::parse("{\"id\":\"x\"}"),ok,err));test(!parseThemeJson(Json::parse("{\"id\":\"bad id\",\"name\":\"x\"}"),ok,err));test(!parseThemeJson(Json::parse("{\"id\":\"x\",\"name\":\"y\",\"tokens\":{\"accent\":\"blue\"}}"),ok,err));test(!parseThemeJson(Json::parse("{\"id\":\"x\",\"name\":\"y\",\"dark\":1}"),ok,err));
    Theme custom;test(parseThemeJson(Json::parse("{\"id\":\"ocean\",\"name\":\"Ocean\",\"dark\":true,\"tokens\":{\"accent\":\"#112233\",\"radiusScale\":99,\"glassDensity\":99}}"),custom,err));test(custom.id=="ocean"&&custom.radiusScale==2.f&&custom.glassDensity==6.f&&hex(custom.accent)=="#112233");
    test(std::abs(luma(Rgba{1,1,1,1})-1.f)<1e-5f);test(std::abs(luma(Rgba{0,0,0,1}))<1e-6f);
    auto around=[](const Rgba&a){Rgba b=hslToRgb(rgbToHsl(a).h,rgbToHsl(a).s,rgbToHsl(a).l);return std::max({std::abs(a.r-b.r),std::abs(a.g-b.g),std::abs(a.b-b.b)});};
    test(around(Rgba{0.2f,0.55f,0.8f,1})<1e-3f);test(around(Rgba{0.9f,0.3f,0.4f,1})<1e-3f);
    auto pixels=[&](int w,int h,unsigned char r,unsigned char g,unsigned char b){std::vector<unsigned char>p((size_t)w*h*4);for(size_t i=0;i<(size_t)w*h;++i){p[i*4]=b;p[i*4+1]=g;p[i*4+2]=r;p[i*4+3]=255;}return p;};
    bool made=false;Theme dark=dvtheme::makeWallpaperTheme(pixels(8,8,20,45,110),8,8,&made);test(made&&dark.dark&&validId(dark.id)&&hex(dark.accent).size()==7);test(parseThemeJson(themeToJson(dark),custom,err)&&custom.dark==dark.dark);
    Theme light=dvtheme::makeWallpaperTheme(pixels(8,8,246,228,200),8,8,&made);test(made&&!light.dark&&luma(light.surface)>0.80f);
    Theme grey=dvtheme::makeWallpaperTheme(pixels(8,8,128,128,128),8,8,&made);test(made&&std::isfinite(grey.accent.r)&&grey.accent.r>=0&&grey.accent.r<=1);
    std::vector<unsigned char> transparent((size_t)8*8*4,0);Theme empty=dvtheme::makeWallpaperTheme(transparent,8,8,&made);test(!made&&!empty.valid);
    Theme invalid=dvtheme::makeWallpaperTheme(pixels(8,8,1,1,1),0,8,&made);test(!made&&!invalid.valid);
    if(!scratch.empty()){
        ensureBuiltinThemeFiles(scratch);auto disk=loadThemes(scratch);test(disk.themes.size()==6&&disk.errors.empty());
        Theme extra=makeAqua();extra.id="cust";extra.name="Custom";extra.dark=true;extra.accent=Rgba{0.2f,0.4f,0.8f,1.f};
        atomicWrite(scratch/L"cust.theme.json",themeToJson(extra).dump()+"\n");
        disk=loadThemes(scratch);test(disk.themes.size()==7&&disk.errors.empty());
        bool found=false;for(auto&t:disk.themes)if(t.id=="cust"){found=!t.builtin&&t.dark&&hex(t.accent)=="#3366cc";}test(found);
        atomicWrite(scratch/L"broken.theme.json","{bad");disk=loadThemes(scratch);test(disk.themes.size()==7&&!disk.errors.empty());
        atomicWrite(scratch/L"dup.theme.json",themeToJson(extra).dump()+"\n");disk=loadThemes(scratch);test(disk.themes.size()==7&&disk.errors.size()>=2);
        std::error_code cleanup;fs::remove_all(scratch,cleanup);
    }
}

} // namespace dvtheme
