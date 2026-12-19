// Pure helpers for the unified launcher (Flow-Launcher-style search box):
// unit conversion, encoding utilities and query classification. No UI, no
// persistent state, no background work here.
#pragma once
#include <windows.h>
#include <wincrypt.h>
#include <algorithm>
#include <cmath>
#include <cwctype>
#include <string>
#include <vector>

namespace smartlauncher {

inline std::wstring trim(std::wstring s){
    auto a=s.find_first_not_of(L" \t\r\n");if(a==std::wstring::npos)return {};
    auto b=s.find_last_not_of(L" \t\r\n");return s.substr(a,b-a+1);
}
inline std::wstring lowerCopy(std::wstring s){for(auto&c:s)c=(wchar_t)towlower(c);return s;}

// True when the string contains only number/operator/parenthesis characters
// and at least one arithmetic operator (used for implicit calculator).
inline bool looksLikeArithmetic(const std::wstring& raw){
    std::wstring s=trim(raw);if(s.empty())return false;
    bool op=false,digit=false;int paren=0;
    for(wchar_t c:s){
        if(c>=L'0'&&c<=L'9'){digit=true;continue;}
        if(c==L'.'||c==L' '||c==L'\t')continue;
        if(c==L'+'||c==L'-'||c==L'*'||c==L'/'||c==L'%'||c==L'^'||c==L'×'||c==L'÷'){op=true;continue;}
        if(c==L'('){++paren;continue;}
        if(c==L')'){--paren;if(paren<0)return false;continue;}
        return false;
    }
    return paren==0&&op&&digit;
}

// Format a converted/calculated number without trailing zeros; keeps 6-8
// significant digits which is what unit conversions need.
inline std::wstring formatNumber(double v){
    if(std::abs(v)<1e-12)return L"0";
    wchar_t b[64];
    double a=std::abs(v);
    if(a>=1e12||a<1e-6)swprintf_s(b,L"%.6g",v);else swprintf_s(b,L"%.8g",v);
    return b;
}

struct UnitInfo {const wchar_t* name;double factor;int kind;}; // kind: 0 length(m),1 mass(kg),2 data(B),3 temperature handled separately
inline bool convertUnits(const std::wstring& raw,std::wstring& out){
    std::wstring s=trim(raw);if(s.empty())return false;
    std::wstring low=lowerCopy(s);
    if(low.rfind(L"convert",0)==0)s=trim(s.substr(7));
    else if(low.rfind(L"换算",0)==0)s=trim(s.substr(2));
    else return false;
    std::vector<std::wstring> tok;size_t p=0;
    while(p<s.size()){while(p<s.size()&&s[p]==L' '){++p;}if(p>=s.size())break;size_t q=p;while(q<s.size()&&s[q]!=L' ')++q;tok.push_back(lowerCopy(s.substr(p,q-p)));p=q;}
    if(tok.size()<3)return false;
    wchar_t*end=nullptr;double value=wcstod(tok[0].c_str(),&end);
    if(end==tok[0].c_str()||*end!=0||!std::isfinite(value))return false;
    std::wstring from=tok[1],to;
    if(tok.size()==3)to=tok[2];
    else{
        // convert 10 km to mi / convert 10 km -> mi / convert 10 km in mi
        std::wstring sep=tok[2];
        if(sep!=L"to"&&sep!=L"->"&&sep!=L"in"&&sep!=L"到"&&sep!=L"成")return false;
        to=tok[3];
    }
    static const UnitInfo units[]={
        {L"m",1,0},{L"km",1000,0},{L"cm",.01,0},{L"mm",.001,0},{L"mi",1609.344,0},{L"ft",.3048,0},{L"in",.0254,0},{L"yd",.9144,0},{L"nmi",1852,0},
        {L"千米",1000,0},{L"公里",1000,0},{L"米",1,0},{L"厘米",.01,0},{L"毫米",.001,0},{L"英里",1609.344,0},{L"英尺",.3048,0},{L"英寸",.0254,0},
        {L"kg",1,1},{L"g",.001,1},{L"mg",1e-6,1},{L"lb",.45359237,1},{L"oz",.028349523125,1},{L"t",1000,1},{L"斤",.5,1},{L"公斤",1,1},{L"克",.001,1},{L"吨",1000,1},
        {L"b",1,2},{L"kb",1024,2},{L"mb",1024.0*1024,2},{L"gb",1024.0*1024*1024,2},{L"tb",1024.0*1024*1024*1024,2},
        {L"kib",1024,2},{L"mib",1024.0*1024,2},{L"gib",1024.0*1024*1024,2},{L"字节",1,2},{L"kb ",1024,2}
    };
    // Temperature (C/F/K) before generic lookup.
    auto isTemp=[](const std::wstring&u){return u==L"c"||u==L"°c"||u==L"℃"||u==L"摄氏度"||u==L"f"||u==L"°f"||u==L"℉"||u==L"华氏度"||u==L"k"||u==L"开尔文";};
    if(isTemp(from)&&isTemp(to)){
        auto toC=[&](double v,const std::wstring&u)->double{
            if(u==L"f"||u==L"°f"||u==L"℉"||u==L"华氏度")return (v-32)*5.0/9.0;
            if(u==L"k"||u==L"开尔文")return v-273.15;
            return v;
        };
        double c=toC(value,from),res=c;
        if(to==L"f"||to==L"°f"||to==L"℉"||to==L"华氏度")res=c*9.0/5.0+32;
        else if(to==L"k"||to==L"开尔文")res=c+273.15;
        out=formatNumber(value)+L" "+from+L" = "+formatNumber(res)+L" "+to;return true;
    }
    const UnitInfo*a=nullptr,*b=nullptr;
    for(auto&u:units){if(from==u.name)a=&u;if(to==u.name)b=&u;}
    if(!a||!b||a->kind!=b->kind)return false;
    double res=value*a->factor/b->factor;
    if(!std::isfinite(res))return false;
    out=formatNumber(value)+L" "+from+L" = "+formatNumber(res)+L" "+to;return true;
}

inline bool base64Encode(const std::wstring& input,std::wstring& out){
    int n=WideCharToMultiByte(CP_UTF8,0,input.data(),(int)input.size(),nullptr,0,nullptr,nullptr);if(n<=0&&!input.empty())return false;
    std::string bytes((size_t)n,'\0');if(n>0)WideCharToMultiByte(CP_UTF8,0,input.data(),(int)input.size(),&bytes[0],n,nullptr,nullptr);
    DWORD chars=0;if(!CryptBinaryToStringA((const BYTE*)bytes.data(),(DWORD)bytes.size(),CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF,nullptr,&chars)||!chars)return false;
    std::string b64(chars,'\0');if(!CryptBinaryToStringA((const BYTE*)bytes.data(),(DWORD)bytes.size(),CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF,&b64[0],&chars))return false;
    while(!b64.empty()&&b64.back()=='\0')b64.pop_back();
    out.assign(b64.begin(),b64.end());return true;
}
inline bool base64Decode(const std::wstring& input,std::wstring& out){
    std::string b64;b64.reserve(input.size());for(wchar_t c:input)if(c<128)b64+=(char)c;DWORD bytes=0;
    if(!CryptStringToBinaryA(b64.c_str(),(DWORD)b64.size(),CRYPT_STRING_BASE64,nullptr,&bytes,nullptr,nullptr)||!bytes)return false;
    std::vector<BYTE> buf(bytes);if(!CryptStringToBinaryA(b64.c_str(),(DWORD)b64.size(),CRYPT_STRING_BASE64,buf.data(),&bytes,nullptr,nullptr))return false;
    int n=MultiByteToWideChar(CP_UTF8,0,(const char*)buf.data(),(int)bytes,nullptr,0);if(n<=0)return false;
    std::wstring w((size_t)n,0);MultiByteToWideChar(CP_UTF8,0,(const char*)buf.data(),(int)bytes,&w[0],n);out=std::move(w);return true;
}
inline std::wstring urlEncode(const std::wstring& input){
    std::string bytes;int n=WideCharToMultiByte(CP_UTF8,0,input.data(),(int)input.size(),nullptr,0,nullptr,nullptr);if(n>0){bytes.resize(n);WideCharToMultiByte(CP_UTF8,0,input.data(),(int)input.size(),&bytes[0],n,nullptr,nullptr);}
    static const wchar_t* hex=L"0123456789ABCDEF";std::wstring out;
    for(unsigned char c:bytes){if((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='-'||c=='_'||c=='.'||c=='~')out+=(wchar_t)c;else{out+=L'%';out+=hex[c>>4];out+=hex[c&15];}}
    return out;
}
inline std::wstring urlDecode(const std::wstring& input){
    std::string bytes;for(size_t i=0;i<input.size();++i){wchar_t c=input[i];if(c==L'%'&&i+2<input.size()){auto h=[&](wchar_t x)->int{if(x>=L'0'&&x<=L'9')return x-L'0';if(x>=L'a'&&x<=L'f')return x-L'a'+10;if(x>=L'A'&&x<=L'F')return x-L'A'+10;return -1;};int a=h(input[i+1]),b=h(input[i+2]);if(a>=0&&b>=0){bytes+=(char)(a*16+b);i+=2;continue;}}if(c==L'+'){bytes+=' ';continue;}if(c<128)bytes+=(char)c;}
    int n=MultiByteToWideChar(CP_UTF8,0,bytes.data(),(int)bytes.size(),nullptr,0);std::wstring out((size_t)std::max(0,n),0);if(n>0)MultiByteToWideChar(CP_UTF8,0,bytes.data(),(int)bytes.size(),&out[0],n);return out;
}

} // namespace smartlauncher
