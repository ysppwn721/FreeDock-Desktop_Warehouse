// Tiny offline helpers used by the search/launcher surfaces. No network, no
// background work: each call executes once on the calling thread.
#pragma once
#include <windows.h>
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cwchar>
#include <string>

namespace inlinecmd {

// Recursive-descent arithmetic: + - * / % ^, parentheses, unary +/-.
// Accepts an optional leading '=' or "calc". Returns false for anything that
// is not a complete expression (so normal text search is untouched).
inline bool evaluate(const std::wstring& raw,double& out){
    std::wstring s=raw;
    auto first=s.find_first_not_of(L" \t");
    if(first==std::wstring::npos)return false;
    s=s.substr(first);
    std::wstring low=s;for(auto&c:low)c=(wchar_t)towlower(c);
    if(low.rfind(L"calc",0)==0){s=s.substr(4);low=low.substr(4);}
    else if(!s.empty()&&s[0]==L'='){s=s.substr(1);}
    else{
        // Flow-style inline calculator: plain arithmetic such as "12*(3+4)" or
        // "2^10" works without a prefix. Queries containing letters stay searches.
        bool op=false,digit=false,plain=true;int paren=0;
        for(wchar_t c:s){
            if(c>=L'0'&&c<=L'9'){digit=true;continue;}
            if(c==L'.'||c==L' '||c==L'\t')continue;
            if(c==L'+'||c==L'-'||c==L'*'||c==L'/'||c==L'%'||c==L'^'||c==L'×'||c==L'÷'){op=true;continue;}
            if(c==L'('){++paren;continue;}
            if(c==L')'){--paren;if(paren<0){plain=false;break;}continue;}
            plain=false;break;
        }
        if(!(plain&&op&&digit&&paren==0))return false;
    }
    auto last=s.find_last_not_of(L" \t?？");if(last==std::wstring::npos)return false;
    s=s.substr(0,last+1);
    struct Parser{
        const std::wstring&t;size_t i=0;bool ok=true;
        void ws(){while(i<t.size()&&(t[i]==L' '||t[i]==L'\t'))++i;}
        double expr(){double v=term();for(;;){ws();if(i>=t.size())break;auto c=t[i];if(c!=L'+'&&c!=L'-')break;++i;double r=term();v=c==L'+'?v+r:v-r;}return v;}
        double term(){double v=power();for(;;){ws();if(i>=t.size())break;auto c=t[i];if(c!=L'*'&&c!=L'/'&&c!=L'%'&&c!=L'×'&&c!=L'÷')break;++i;double r=power();if((c==L'/'||c==L'÷'||c==L'%')&&r==0){ok=false;return 0;}v=(c==L'*'||c==L'×')?v*r:(c==L'%'?std::fmod(v,r):v/r);}return v;}
        double power(){double v=unary();ws();if(i<t.size()&&t[i]==L'^'){++i;double r=power();v=std::pow(v,r);}return v;}
        double unary(){ws();if(i<t.size()&&t[i]==L'-'){++i;return -unary();}if(i<t.size()&&t[i]==L'+'){++i;return unary();}return atom();}
        double atom(){
            ws();if(i>=t.size()){ok=false;return 0;}
            if(t[i]==L'('){++i;double v=expr();ws();if(i>=t.size()||t[i]!=L')'){ok=false;return 0;}++i;return v;}
            wchar_t*end=nullptr;std::wstring rest=t.substr(i);double v=wcstod(rest.c_str(),&end);
            if(end==rest.c_str()){ok=false;return 0;}i+=(size_t)(end-rest.c_str());return v;
        }
    }p{s};
    double v=p.expr();p.ws();
    if(!p.ok||p.i!=s.size()||!std::isfinite(v))return false;
    out=v;return true;
}

inline std::wstring format(double v){
    if(std::abs(v)<1e-12)return L"0";
    wchar_t b[64];
    if(std::abs(v)>=1e15||std::abs(v)<1e-9)swprintf_s(b,L"%.8g",v);
    else swprintf_s(b,L"%.12g",v);
    return b;
}

inline bool copyText(const std::wstring&text){
    if(!OpenClipboard(nullptr))return false;
    bool ok=false;
    if(EmptyClipboard()){
        size_t bytes=(text.size()+1)*sizeof(wchar_t);
        HGLOBAL g=GlobalAlloc(GMEM_MOVEABLE,bytes);
        if(g){void*p=GlobalLock(g);if(p){memcpy(p,text.c_str(),bytes);GlobalUnlock(g);if(SetClipboardData(CF_UNICODETEXT,g))ok=true;else GlobalFree(g);}else GlobalFree(g);}
    }
    CloseClipboard();return ok;
}

} // namespace inlinecmd
