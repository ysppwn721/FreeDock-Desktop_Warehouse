#pragma once
// Small strict JSON value used for the existing portable settings contract.
#include <string>
#include <vector>
#include <map>
#include <variant>
#include <stdexcept>
#include <sstream>
#include <iomanip>
#include <cmath>
struct Json {
    using Array=std::vector<Json>; using Object=std::map<std::string,Json>;
    std::variant<std::nullptr_t,bool,double,std::string,Array,Object> v=nullptr;
    Json()=default; Json(std::nullptr_t){} Json(bool b):v(b){} Json(int n):v(double(n)){} Json(unsigned n):v(double(n)){} Json(long long n):v(double(n)){} Json(double n):v(n){} Json(const char*s):v(std::string(s)){} Json(std::string s):v(std::move(s)){} Json(Array a):v(std::move(a)){} Json(Object o):v(std::move(o)){}
    bool object()const{return std::holds_alternative<Object>(v);} bool array()const{return std::holds_alternative<Array>(v);}
    bool has(const std::string& k)const{return object()&&std::get<Object>(v).count(k);}
    const Json& operator[](const std::string& k)const {static Json nil;if(!object())return nil;auto&i=std::get<Object>(v);auto p=i.find(k);return p==i.end()?nil:p->second;}
    Json& operator[](const std::string& k){if(!object())v=Object{};return std::get<Object>(v)[k];}
    std::string str(std::string d="")const{return std::holds_alternative<std::string>(v)?std::get<std::string>(v):d;}
    double num(double d=0)const{return std::holds_alternative<double>(v)?std::get<double>(v):d;}
    bool boolean(bool d=false)const{return std::holds_alternative<bool>(v)?std::get<bool>(v):d;}
    const Array& items()const{static Array a;return array()?std::get<Array>(v):a;}
    Array& items(){if(!array())v=Array{};return std::get<Array>(v);}
    static void utf(std::string&o,unsigned u){if(u<128)o+=char(u);else if(u<2048){o+=char(192|(u>>6));o+=char(128|(u&63));}else if(u<65536){o+=char(224|(u>>12));o+=char(128|((u>>6)&63));o+=char(128|(u&63));}else{o+=char(240|(u>>18));o+=char(128|((u>>12)&63));o+=char(128|((u>>6)&63));o+=char(128|(u&63));}}
    struct Parser {
        const std::string&s;size_t p=0;unsigned depth=0;
        void ws(){while(p<s.size()&&(s[p]==' '||s[p]=='\n'||s[p]=='\r'||s[p]=='\t'))++p;}
        [[noreturn]] void fail(){throw std::runtime_error("Invalid JSON at "+std::to_string(p));}
        char take(){if(p>=s.size())fail();return s[p++];}
        unsigned hex(){unsigned n=0;for(int i=0;i<4;++i){char c=take();n<<=4;if(c>='0'&&c<='9')n+=c-'0';else if(c>='a'&&c<='f')n+=c-'a'+10;else if(c>='A'&&c<='F')n+=c-'A'+10;else fail();}return n;}
        std::string string(){if(take()!='"')fail();std::string r;for(;;){char c=take();if(c=='"')return r;if((unsigned char)c<32)fail();if(c!='\\'){r+=c;continue;}c=take();switch(c){case '"':case '\\':case '/':r+=c;break;case 'b':r+='\b';break;case 'f':r+='\f';break;case 'n':r+='\n';break;case 'r':r+='\r';break;case 't':r+='\t';break;case 'u':{unsigned u=hex();if(u>=0xD800&&u<=0xDBFF){if(take()!='\\'||take()!='u')fail();unsigned l=hex();if(l<0xDC00||l>0xDFFF)fail();u=0x10000+((u-0xD800)<<10)+(l-0xDC00);}else if(u>=0xDC00&&u<=0xDFFF)fail();utf(r,u);break;}default:fail();}}}
        Json value(){ws();if(++depth>96)fail();Json r;char c=p<s.size()?s[p]:0;
            if(c=='{'){++p;r=Object{};ws();if(p<s.size()&&s[p]=='}')++p;else for(;;){ws();auto k=string();ws();if(take()!=':')fail();r[k]=value();ws();char t=take();if(t=='}')break;if(t!=',')fail();}}
            else if(c=='['){++p;r=Array{};ws();if(p<s.size()&&s[p]==']')++p;else for(;;){r.items().push_back(value());ws();char t=take();if(t==']')break;if(t!=',')fail();}}
            else if(c=='"')r=string();
            else if(s.compare(p,4,"true")==0){p+=4;r=true;}else if(s.compare(p,5,"false")==0){p+=5;r=false;}else if(s.compare(p,4,"null")==0)p+=4;
            else {size_t b=p;if(c=='-')++p;if(p>=s.size())fail();if(s[p]=='0')++p;else{if(s[p]<'1'||s[p]>'9')fail();while(p<s.size()&&isdigit((unsigned char)s[p]))++p;}if(p<s.size()&&s[p]=='.'){++p;size_t z=p;while(p<s.size()&&isdigit((unsigned char)s[p]))++p;if(z==p)fail();}if(p<s.size()&&(s[p]=='e'||s[p]=='E')){++p;if(p<s.size()&&(s[p]=='+'||s[p]=='-'))++p;size_t z=p;while(p<s.size()&&isdigit((unsigned char)s[p]))++p;if(z==p)fail();}try{double n=std::stod(s.substr(b,p-b));if(!std::isfinite(n))fail();r=n;}catch(...){fail();}}
            --depth;return r;
        }
    };
    static Json parse(const std::string&s){Parser p{s};if(s.size()>=3&&s.substr(0,3)=="\xEF\xBB\xBF")p.p=3;auto r=p.value();p.ws();if(p.p!=s.size())p.fail();return r;}
    std::string dump()const {
        if(std::holds_alternative<std::nullptr_t>(v))return "null";
        if(auto b=std::get_if<bool>(&v))return *b?"true":"false";
        if(auto n=std::get_if<double>(&v)){if(!std::isfinite(*n))throw std::runtime_error("Nonfinite number");std::ostringstream o;o<<std::setprecision(17)<<*n;return o.str();}
        if(auto s=std::get_if<std::string>(&v)){std::string o="\"";for(unsigned char c:*s){if(c=='"'||c=='\\'){o+='\\';o+=c;}else if(c<32){const char*h="0123456789abcdef";o+="\\u00";o+=h[c>>4];o+=h[c&15];}else o+=c;}return o+'"';}
        std::string o;bool first=true;if(array()){o="[";for(auto&x:items()){if(!first)o+=',';first=false;o+=x.dump();}return o+"]";}
        o="{";for(auto&x:std::get<Object>(v)){if(!first)o+=',';first=false;o+=Json(x.first).dump()+":"+x.second.dump();}return o+"}";
    }
};
