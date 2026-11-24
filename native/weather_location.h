#pragma once

// Geonames searches city names, so split the province from Chinese addresses.
// Keep the province separately to avoid selecting an identically named city.
struct WeatherSearch { std::vector<std::wstring> terms;std::wstring region; };
inline WeatherSearch weatherSearch(const std::wstring&input){
    WeatherSearch result;auto first=input.find_first_not_of(L" \t\r\n"),last=input.find_last_not_of(L" \t\r\n");
    if(first==std::wstring::npos)return result;auto original=input.substr(first,last-first+1),city=original;
    for(const wchar_t*boundary:{L"省",L"自治区",L"特别行政区"}){
        auto pos=city.find(boundary);if(pos!=std::wstring::npos&&pos+wcslen(boundary)<city.size()){
            result.region=city.substr(0,pos);city.erase(0,pos+wcslen(boundary));break;
        }
    }
    // A city-level forecast also accepts a following district, e.g. 太原市小店区.
    auto end=city.find(L'市');if(end!=std::wstring::npos&&end>=2)city.resize(end);
    auto add=[&](const std::wstring&term){if(!term.empty()&&std::find(result.terms.begin(),result.terms.end(),term)==result.terms.end())result.terms.push_back(term);};
    add(city);add(original);return result;
}
inline bool weatherRegionMatches(const WeatherSearch&search,const Json&row){
    if(search.region.empty())return true;
    auto region=wide(row["admin1"].str());
    for(const wchar_t*suffix:{L"省",L"自治区",L"特别行政区"}){auto pos=region.find(suffix);if(pos!=std::wstring::npos)region.resize(pos);}
    return row["country_code"].str()=="CN"&&!region.empty()&&(search.region.find(region)!=std::wstring::npos||region.find(search.region)!=std::wstring::npos);
}
inline bool weatherCoordinates(std::wstring input,double&latitude,double&longitude){
    std::replace(input.begin(),input.end(),L'，',L',');auto comma=input.find(L',');if(comma==std::wstring::npos)return false;
    auto number=[](std::wstring text){size_t count=0;double value=std::stod(text,&count);if(text.find_first_not_of(L" \t\r\n",count)!=std::wstring::npos||!std::isfinite(value))throw std::invalid_argument("coordinate");return value;};
    try{latitude=number(input.substr(0,comma));longitude=number(input.substr(comma+1));}catch(...){throw std::runtime_error("天气位置格式应为城市名或纬度,经度");}
    if(latitude<-90||latitude>90||longitude<-180||longitude>180)throw std::runtime_error("天气位置超出范围");return true;
}
inline std::wstring weatherFallbackDescription(int code){
    switch(code){
    case 113:return L"晴朗";case 116:return L"局部多云";case 119:return L"多云";case 122:return L"阴天";
    case 143:case 248:return L"雾";case 149:case 152:return L"霾";case 260:return L"冻雾";
    case 176:case 293:case 296:return L"小雨";case 263:case 266:return L"毛毛雨";
    case 185:case 281:case 284:case 311:case 314:return L"冻雨";
    case 299:case 302:return L"中雨";case 305:case 308:return L"大雨";case 353:case 356:case 359:return L"阵雨";
    case 179:case 182:case 317:case 320:case 362:case 365:return L"雨夹雪";
    case 227:case 230:return L"风雪";case 323:case 326:return L"小雪";case 329:case 332:return L"中雪";
    case 335:case 338:return L"大雪";case 368:case 371:return L"阵雪";case 350:case 374:case 377:return L"冰粒";
    case 200:case 386:case 389:return L"雷雨";case 392:case 395:return L"雷雪";default:return L"天气变化";
    }
}
inline Json weatherFallbackData(const Json&raw){
    if(raw["current_condition"].items().empty()||raw["weather"].items().empty())throw std::runtime_error("天气数据不完整");
    const auto&current=raw["current_condition"].items().front();const auto&daily=raw["weather"].items().front();Json result=Json::Object{};
    auto reading=[](const Json&v){auto text=v.str();size_t count=0;double n=0;try{n=std::stod(text,&count);}catch(...){throw std::runtime_error("天气数据不完整");}if(count!=text.size()||!std::isfinite(n))throw std::runtime_error("天气数据不完整");return n;};
    result["temperature"]=reading(current["temp_C"]);result["feelsLike"]=reading(current["FeelsLikeC"]);result["humidity"]=reading(current["humidity"]);result["wind"]=reading(current["windspeedKmph"]);
    result["low"]=reading(daily["mintempC"]);result["high"]=reading(daily["maxtempC"]);int code=(int)reading(current["weatherCode"]);result["code"]=code;result["description"]=utf8(weatherFallbackDescription(code));result["provider"]="wttr.in";return result;
}
