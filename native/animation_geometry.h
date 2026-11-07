#pragma once
#include "core.h"

enum class GenieDirection { Down=0,Left=1,Right=2 };
struct GenieDestination {RECT rect;GenieDirection direction=GenieDirection::Down;};

inline GenieDestination genieDestination(RECT source,RECT screen,RECT dock,bool maximized=false){
    GenieDestination target{dock};
    const LONG width=screen.right-screen.left,mid=screen.left+width/2;
    const LONG tolerance=std::max(4L,width/50);
    if(maximized||source.right-source.left>=width*9/10)return target;
    const LONG center=(source.top+source.bottom)/2;
    const LONG y=std::clamp(center,screen.top+24,screen.bottom-24);
    if(source.right<=mid+tolerance){
        target.direction=GenieDirection::Left;target.rect={screen.left+1,y-22,screen.left+5,y+22};
    }else if(source.left>=mid-tolerance){
        target.direction=GenieDirection::Right;target.rect={screen.right-5,y-22,screen.right-1,y+22};
    }
    return target;
}
