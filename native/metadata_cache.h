// Small, dependency-free helpers for app search ranking and recency scoring.
// They hold no per-item state: everything is computed from the existing
// strings and settings, so adding them costs no measurable resident memory.
#pragma once
#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <string>
#include <unordered_map>

namespace vaultmeta {

// ---------------------------------------------------------------- pinyin
// Compact table generated from the public Unicode kMandarin mapping
// (mozillazg/pinyin-data, MIT). 410 toneless syllables; each cell is either a
// 1-based syllable index or 0 (unknown / non-Han common ideograph).
#include "pinyin_table.inc"

inline const char* pinyinOf(wchar_t c){
    if(c<0x4E00||c>0x9FFF)return nullptr;
    uint16_t v=pinyinData[(unsigned)c-0x4E00];
    return v?pinyinSyllables[v-1]:nullptr;
}
// Lower-case concatenated toneless pinyin of the Han characters in `text`,
// keeping ASCII letters/digits. "微信" -> "weixin".
inline std::string pinyinFull(const std::wstring&text){
    std::string out;out.reserve(text.size()*4);
    for(wchar_t c:text){
        if(c<128){unsigned char u=(unsigned char)c;if(std::isalnum(u))out+=(char)std::tolower(u);}
        else if(const char*p=pinyinOf(c)){while(*p)out+=*p++;}
    }
    return out;
}
// Initial letters of each Han character plus ASCII alnum chars.
// "微信" -> "wx", "企业微信" -> "qywx".
inline std::string pinyinInitials(const std::wstring&text){
    std::string out;out.reserve(text.size()+8);
    for(wchar_t c:text){
        if(c<128){unsigned char u=(unsigned char)c;if(std::isalnum(u))out+=(char)std::tolower(u);}
        else if(const char*p=pinyinOf(c))out+=*p;
    }
    return out;
}
struct PinyinKeys {std::string full,initials;};
// Bounded per-thread memoization: typing re-evaluates every candidate on each
// keystroke; caching the derived keys avoids recomputing pinyin for unchanged
// names (suggested index for display/lower/pinyin full/initials).
inline const PinyinKeys& pinyinKeysCached(const std::wstring&name){
    static thread_local std::unordered_map<std::wstring,PinyinKeys> cache;
    auto it=cache.find(name);if(it!=cache.end())return it->second;
    if(cache.size()>=2048)cache.clear();
    PinyinKeys keys{pinyinFull(name),pinyinInitials(name)};
    return cache.emplace(name,std::move(keys)).first->second;
}

// ---------------------------------------------------------------- matching
inline bool isSubsequence(const std::string&needle,const std::string&haystack){
    if(needle.empty())return false;
    size_t i=0;
    for(char c:haystack){if(i<needle.size()&&c==needle[i])++i;}
    return i==needle.size();
}

// Score how well `query` matches a display name. 0 = no match.
//   direct substring in the name: strongest (prefix > word start > interior)
//   ASCII query against pinyin full / initials: next
//   all whitespace-separated tokens present: next
//   bounded subsequence (gaps <= 8) + pinyin subsequence: weakest
inline int matchScore(const std::wstring&name,const std::wstring&rawQuery){
    if(rawQuery.empty())return 1;
    std::wstring n=name,q=rawQuery;
    for(auto&c:n)c=(wchar_t)towlower(c);
    for(auto&c:q)c=(wchar_t)towlower(c);
    auto trim=[](std::wstring&s){
        auto a=s.find_first_not_of(L" \t\r\n");if(a==std::wstring::npos){s.clear();return;}
        auto b=s.find_last_not_of(L" \t\r\n");s=s.substr(a,b-a+1);
    };
    trim(q);
    if(q.empty())return 1;
    size_t pos=n.find(q);
    if(pos!=std::wstring::npos){
        if(pos==0)return 140;
        wchar_t prev=n[pos-1];
        bool wordStart=prev==L' '||prev==L'_'||prev==L'-'||prev==L'('||prev==L'.'||prev==L'（';
        int score=wordStart?115:100;
        return score-std::min<int>(12,(int)pos);
    }
    bool ascii=true;std::string aq;
    for(auto c:q){if(c<128){if(c!=' '&&c!='\t')aq+=(char)c;}else ascii=false;}
    if(ascii&&!aq.empty()){
        const auto& keys=pinyinKeysCached(name);
        const std::string&pf=keys.full,&pi=keys.initials;
        if(!pf.empty()){
            size_t pp=pf.find(aq);
            if(pp!=std::string::npos)return 88-std::min<int>(10,(int)pp);
            if(!pi.empty()&&pi.find(aq)!=std::string::npos)return 84;
            if(isSubsequence(aq,pi))return 58;
            if(isSubsequence(aq,pf))return 52;
        }
        // The name may itself be ASCII; fall through to token/subsequence on it.
    }
    size_t start=0;bool anyToken=false,allFound=true;
    while(start<q.size()){
        auto sp=q.find(L' ',start);
        auto token=q.substr(start,sp==std::wstring::npos?q.size()-start:sp-start);
        if(!token.empty()){
            anyToken=true;
            if(n.find(token)==std::wstring::npos){
                bool inPy=false;std::string tp;
                for(auto c:token)if(c<128)tp+=(char)c;
                if(ascii&&!tp.empty()){const auto&pf=pinyinKeysCached(name).full;if(!pf.empty()&&pf.find(tp)!=std::string::npos)inPy=true;}
                if(!inPy)allFound=false;
            }
        }
        if(sp==std::wstring::npos)break;start=sp+1;
    }
    if(anyToken&&allFound&&q.find(L' ')==std::wstring::npos)return std::max(76,100-std::min<int>(12,(int)pos%13));
    if(anyToken&&allFound)return 72;
    if(q.size()>=2){
        int gaps=0;size_t qi=0,last=0;
        for(size_t i=0;i<n.size()&&qi<q.size();++i)if(n[i]==q[qi]){if(qi)gaps+=(int)(i-last-1);last=i;++qi;}
        if(qi==q.size()&&gaps<=8)return std::max(10,42-gaps*4);
    }
    return 0;
}

// ---------------------------------------------------------------- frecency
// Exponential half-life: an old burst fades so an app used this week outranks
// one that was only popular months ago.
constexpr double FrecencyHalfLifeDays=10.0;
inline double decayFactor(double ageDays){
    if(ageDays<=0)return 1.0;
    return std::pow(0.5,std::min(ageDays,FrecencyHalfLifeDays*24)/FrecencyHalfLifeDays);
}
inline double frequentScore(double launches,double lastOpenedMs,double nowMs){
    if(launches<=0)return 0.0;
    double ageDays=lastOpenedMs>0?std::max(0.0,(nowMs-lastOpenedMs)/86400000.0):0.0;
    // log damps a hyper-launched app; +1 keeps every recorded launch >= 1.
    return 1.0+std::log1p(launches)*decayFactor(ageDays);
}

} // namespace vaultmeta
