// Pure helpers + data model for the clipboard-history popover.
// Text entries keep their Unicode text (capped); image entries keep a BMP
// (CF_DIB with 14-byte file header) under data/clipboard/ so the history
// stays small and survives restarts.
#pragma once
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <cwctype>
#include <string>
#include <vector>

namespace cliphist {

inline constexpr size_t MaxTextChars=60000;        // ~120 KB UTF-16 per entry
inline constexpr size_t MaxImageBytes=3u*1024*1024; // 3 MiB DIB per entry
inline constexpr size_t MaxFileItems=32;
inline constexpr size_t MaxUnpinned=80;
inline constexpr size_t MaxTotalEntries=200;
inline constexpr uint64_t MaxTotalBytes=8ULL*1024*1024;
inline constexpr int PageSize=5;

enum Kind:int{Text=0,Image=1,Files=2};

struct Entry {
    int id=0;
    int kind=Text;
    std::wstring text;          // Text: payload; Files: newline-separated paths
    std::wstring file;          // Image: BMP path relative to data dir
    int width=0,height=0,bits=0;
    uint64_t at=0;
    bool pinned=false;
    uint64_t dibBytes=0;        // Image: stored DIB payload size (not file header)
    uint64_t hash=0;            // Image: FNV-1a of DIB payload
};

// One-line, printable preview for list rows (newlines/tabs collapsed).
inline std::wstring singleLine(const std::wstring&text,size_t maxChars=400){
    std::wstring out;out.reserve(std::min(maxChars,text.size()+1));
    bool pendingSpace=false;
    for(wchar_t c:text){
        if(c==L'\r'||c==L'\n'||c==L'\t'){if(!out.empty())pendingSpace=true;continue;}
        if(pendingSpace){if(out.size()>=maxChars)break;out+=L' ';pendingSpace=false;}
        if(out.size()>=maxChars){out+=L"…";break;}
        out+=c;
    }
    return out;
}

inline size_t pageCount(size_t filtered,int pageSize=PageSize){
    if(filtered==0)return 1;
    return (size_t)((filtered+pageSize-1)/pageSize);
}
inline int clampPage(int page,size_t filtered,int pageSize=PageSize){
    return std::clamp(page,0,(int)pageCount(filtered,pageSize)-1);
}

struct ImageInfo { int width=0,height=0,bits=0; bool topDown=false; bool ok=false; };
// Parse a CF_DIB BITMAPINFOHEADER (first 40 bytes). Negative height = top-down.
inline ImageInfo parseDib(const void*data,size_t size){
    ImageInfo info;
    if(!data||size<40)return info;
    int32_t w=0,h=0;uint16_t bits=0;
    std::memcpy(&w,(const char*)data+4,4);
    std::memcpy(&h,(const char*)data+8,4);
    std::memcpy(&bits,(const char*)data+14,2);
    if(w<=0||h==0||w>16384||h< -16384||h>16384||(bits!=1&&bits!=4&&bits!=8&&bits!=16&&bits!=24&&bits!=32))return info;
    info.width=w;info.topDown=h<0;info.height=h<0?-h:h;info.bits=bits;info.ok=true;
    return info;
}
inline uint64_t fnv1a64(const void*data,size_t size){
    const unsigned char*p=(const unsigned char*)data;uint64_t h=1469598103934665603ULL;
    for(size_t i=0;i<size;++i){h^=p[i];h*=1099511628211ULL;}
    return h;
}
// Offset of pixel bits inside a BITMAPFILEHEADER-prefixed BMP for a CF_DIB.
inline uint32_t bmpPixelOffset(const void*dib,size_t size){
    if(!dib||size<40)return 0;
    const unsigned char*p=(const unsigned char*)dib;
    uint32_t header=0,compression=0,colorsUsed=0;uint16_t bits=0;
    std::memcpy(&header,p,4);std::memcpy(&compression,p+16,4);std::memcpy(&colorsUsed,p+32,4);std::memcpy(&bits,p+14,2);
    uint32_t palette=0;
    if(bits<=8)palette=(colorsUsed?colorsUsed:(1u<<bits))*4u;
    if(header==40&&compression==3&&bits>=16)palette=12;
    return 14u+header+palette;
}
inline uint64_t estimatedBytes(const Entry&e){
    return (uint64_t)e.text.size()*sizeof(wchar_t)+(e.kind==Image?e.dibBytes:0);
}
inline uint64_t totalBytes(const std::vector<Entry>&items){
    uint64_t b=0;for(auto&e:items)b+=estimatedBytes(e);return b;
}

// Deduplicate consecutive-anywhere identical entries: returns index of an
// existing equivalent entry, or -1.
inline int findDuplicate(const std::vector<Entry>&items,const Entry&candidate){
    for(size_t i=0;i<items.size();++i){
        const auto&e=items[i];
        if(e.kind!=candidate.kind)continue;
        if(candidate.kind==Image){if(e.hash==candidate.hash&&e.dibBytes==candidate.dibBytes)return (int)i;}
        else if(e.text==candidate.text)return (int)i;
    }
    return -1;
}

// Keep pinned entries; evict the oldest unpinned while count/bytes exceed caps.
// `items` is ordered newest-first; eviction walks from the end.
inline size_t evictOverflow(std::vector<Entry>&items,size_t maxUnpinned=MaxUnpinned,size_t maxEntries=MaxTotalEntries){
    size_t removed=0;
    auto countUnpinned=[&]{size_t n=0;for(auto&e:items)if(!e.pinned)++n;return n;};
    while(!items.empty()&&(countUnpinned()>maxUnpinned||totalBytes(items)>MaxTotalBytes)){
        size_t i=items.size();
        while(i-->0&&items[i].pinned){}
        if(i==(size_t)-1)break;
        items.erase(items.begin()+(ptrdiff_t)i);++removed;
    }
    while(items.size()>maxEntries){
        size_t i=items.size();while(i-->0&&!items[i].pinned){}
        if(i==(size_t)-1)break;
        items.erase(items.begin()+(ptrdiff_t)i);++removed;
    }
    return removed;
}

// Case-insensitive substring match over the visible preview text; an empty
// query matches everything.
inline bool matchesQuery(const Entry&e,const std::wstring&query){
    if(query.empty())return true;
    std::wstring q=query;for(auto&c:q)c=(wchar_t)towlower(c);
    std::wstring hay=e.kind==Image?(L"图片 image"+std::to_wstring(e.width)+L"×"+std::to_wstring(e.height)):singleLine(e.text,2000);
    for(auto&c:hay)c=(wchar_t)towlower(c);
    return hay.find(q)!=std::wstring::npos;
}

// Build the filtered display order: pinned first (newest first), then the
// rest newest first. Returns indices into `items`.
inline std::vector<int> buildVisible(const std::vector<Entry>&items,const std::wstring&query){
    std::vector<int> out;
    for(int pinned=1;pinned>=0;--pinned)
        for(size_t i=0;i<items.size();++i)
            if((items[i].pinned?1:0)==pinned&&matchesQuery(items[i],query))out.push_back((int)i);
    return out;
}

} // namespace cliphist
