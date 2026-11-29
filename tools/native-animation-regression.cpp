#include "../native/window_capture.h"
#include "../native/genie_renderer.h"
#include "../native/animation_geometry.h"
#include <atomic>
#include <iostream>

static int passed=0;
static void verify(bool ok,const char*label){if(!ok)throw std::runtime_error(label);++passed;std::cout<<"PASS "<<label<<std::endl;}
static void pump(int ms){auto until=now()+ms;while(now()<until){MSG msg;while(PeekMessageW(&msg,nullptr,0,0,PM_REMOVE)){TranslateMessage(&msg);DispatchMessageW(&msg);}Sleep(3);}}
static LRESULT CALLBACK fixture(HWND h,UINT msg,WPARAM w,LPARAM l){if(msg==WM_PAINT){PAINTSTRUCT p;HDC dc=BeginPaint(h,&p);RECT r;GetClientRect(h,&r);HBRUSH brush=CreateSolidBrush((COLORREF)GetWindowLongPtrW(h,GWLP_USERDATA));FillRect(dc,&r,brush);DeleteObject(brush);EndPaint(h,&p);return 0;}return DefWindowProcW(h,msg,w,l);}
static std::vector<BYTE> readback(ID3D11Device*d,ID3D11Texture2D*t){D3D11_TEXTURE2D_DESC desc;t->GetDesc(&desc);desc.Usage=D3D11_USAGE_STAGING;desc.BindFlags=0;desc.CPUAccessFlags=D3D11_CPU_ACCESS_READ;desc.MiscFlags=0;ComPtr<ID3D11Texture2D>copy;check(d->CreateTexture2D(&desc,nullptr,&copy));ComPtr<ID3D11DeviceContext>c;d->GetImmediateContext(&c);c->CopyResource(copy.Get(),t);D3D11_MAPPED_SUBRESOURCE map;check(c->Map(copy.Get(),0,D3D11_MAP_READ,0,&map));std::vector<BYTE>out((size_t)desc.Width*desc.Height*4);for(UINT y=0;y<desc.Height;++y)memcpy(out.data()+(size_t)y*desc.Width*4,(BYTE*)map.pData+(size_t)y*map.RowPitch,desc.Width*4);c->Unmap(copy.Get(),0);return out;}
static void png(Graphics&g,const fs::path&file,const std::vector<BYTE>&data,UINT w,UINT h){ComPtr<IWICStream>stream;check(g.wic->CreateStream(&stream));check(stream->InitializeFromFilename(file.c_str(),GENERIC_WRITE));ComPtr<IWICBitmapEncoder>encoder;check(g.wic->CreateEncoder(GUID_ContainerFormatPng,nullptr,&encoder));check(encoder->Initialize(stream.Get(),WICBitmapEncoderNoCache));ComPtr<IWICBitmapFrameEncode>frame;check(encoder->CreateNewFrame(&frame,nullptr));check(frame->Initialize(nullptr));check(frame->SetSize(w,h));WICPixelFormatGUID format=GUID_WICPixelFormat32bppBGRA;check(frame->SetPixelFormat(&format));check(frame->WritePixels(h,w*4,(UINT)data.size(),(BYTE*)data.data()));check(frame->Commit());check(encoder->Commit());}
int wmain(int argc,wchar_t**argv){HWND target=nullptr,occluder=nullptr;CoInitializeEx(nullptr,COINIT_APARTMENTTHREADED);try{
    fs::path out=argc>1?argv[1]:L"data/tmp/native-animation";fs::create_directories(out);
    RECT screen={0,0,1920,1080},dock={936,1010,984,1058};
    auto left=genieDestination({0,30,960,1080},screen,dock),right=genieDestination({960,30,1920,1080},screen,dock);
    verify(left.direction==GenieDirection::Left&&left.rect.right<=5,"left snapped window contracts into the left screen edge");
    verify(right.direction==GenieDirection::Right&&right.rect.left>=1915,"right snapped window contracts into the right screen edge");
    auto full=genieDestination({0,30,1920,1080},screen,dock);
    verify(full.direction==GenieDirection::Down&&EqualRect(&full.rect,&dock),"full width window contracts toward its Dock icon");
    verify(genieDestination({10,30,900,1000},screen,dock,true).direction==GenieDirection::Down,"maximized state takes precedence over side classification");
    verify(genieDestination({410,180,1510,900},screen,dock).direction==GenieDirection::Down,"centered window spanning both halves uses the Dock");
    auto secondary=genieDestination({-1920,30,-960,1080},{-1920,0,0,1080},dock);
    verify(secondary.direction==GenieDirection::Left&&secondary.rect.left==-1919,"side selection respects a monitor with negative screen coordinates");
    WNDCLASSW cls={};cls.lpfnWndProc=fixture;cls.hInstance=GetModuleHandleW(nullptr);cls.lpszClassName=L"Vault.AnimationFixture";RegisterClassW(&cls);
    target=CreateWindowExW(WS_EX_TOPMOST,cls.lpszClassName,L"Vault shell fixture cyan",WS_POPUP,200,180,720,500,nullptr,nullptr,cls.hInstance,nullptr);SetWindowLongPtrW(target,GWLP_USERDATA,RGB(30,160,210));ShowWindow(target,SW_SHOW);UpdateWindow(target);
    occluder=CreateWindowExW(WS_EX_TOPMOST,cls.lpszClassName,L"Vault shell fixture magenta occluder",WS_POPUP,540,180,380,500,nullptr,nullptr,cls.hInstance,nullptr);SetWindowLongPtrW(occluder,GWLP_USERDATA,RGB(255,0,255));ShowWindow(occluder,SW_SHOW);UpdateWindow(occluder);pump(200);
    Screenshot shot;std::atomic<bool>ready=false;std::thread capture([&]{CoInitializeEx(nullptr,COINIT_MULTITHREADED);{WindowCapture cap;shot=cap.grab(target);}CoUninitialize();ready=true;});while(!ready)pump(5);capture.join();
    verify(!shot.pixels.empty(),"WGC returns the requested window's own compositor frame");int cyan=0,magenta=0;for(size_t i=0;i<shot.pixels.size();i+=4){auto*p=shot.pixels.data()+i;if(p[0]>150&&p[1]>100&&p[2]<70)++cyan;if(p[0]>200&&p[1]<50&&p[2]>200)++magenta;}
    verify(cyan>shot.w*shot.h*.97,"capture preserves content hidden behind an unrelated window");verify(magenta==0,"capture contains no pixels from the overlapping magenta window");
    LONG_PTR original=GetWindowLongPtrW(target,GWL_EXSTYLE);SetWindowLongPtrW(target,GWL_EXSTYLE,original|WS_EX_LAYERED);SetLayeredWindowAttributes(target,0,0,LWA_ALPHA);
    Screenshot masked;ready=false;std::thread maskedCapture([&]{CoInitializeEx(nullptr,COINIT_MULTITHREADED);{WindowCapture cap;masked=cap.grab(target);}CoUninitialize();ready=true;});while(!ready)pump(5);maskedCapture.join();SetWindowLongPtrW(target,GWL_EXSTYLE,original);
    int maskedCyan=0;for(size_t i=0;i<masked.pixels.size();i+=4)if(masked.pixels[i]>150&&masked.pixels[i+1]>100&&masked.pixels[i+2]<70&&masked.pixels[i+3]>200)++maskedCyan;
    verify(!masked.pixels.empty()&&maskedCyan>masked.w*masked.h*.97,"app-owned translucent windows retain their own color in window-only capture");
    DestroyWindow(occluder);occluder=nullptr;DestroyWindow(target);target=nullptr;
    Graphics graphics;png(graphics,out/L"isolated-window.png",shot.pixels,shot.w,shot.h);
    GenieRenderer renderer(graphics.d3d.Get());renderer.upload(shot);D3D11_TEXTURE2D_DESC desc={};desc.Width=1024;desc.Height=900;desc.MipLevels=desc.ArraySize=desc.SampleDesc.Count=1;desc.Format=DXGI_FORMAT_B8G8R8A8_UNORM;desc.Usage=D3D11_USAGE_DEFAULT;desc.BindFlags=D3D11_BIND_RENDER_TARGET;ComPtr<ID3D11Texture2D>texture;check(graphics.d3d->CreateTexture2D(&desc,nullptr,&texture));
    GenieRenderer::Params p={};p.viewport[0]=1024;p.viewport[1]=900;p.source[0]=60;p.source[1]=30;p.source[2]=720;p.source[3]=500;p.destination[0]=780;p.destination[1]=820;p.destination[2]=48;p.destination[3]=48;
    for(float progress:{.25f,.50f,.75f}){p.motion[0]=progress;renderer.draw(texture.Get(),p);auto pixels=readback(graphics.d3d.Get(),texture.Get());int rows=0,smoothRows=0,curvedRows=0,smoothCurvedRows=0,previousFirst=-1,previousLast=-1,holes=0;for(UINT y=0;y<desc.Height;++y){int first=-1,last=-1;bool soft=false;for(UINT x=0;x<desc.Width;++x){BYTE a=pixels[((size_t)y*desc.Width+x)*4+3];if(a){if(first<0)first=x;last=x;}if(a>0&&a<255)soft=true;}if(last-first>4){++rows;if(soft)++smoothRows;if(previousFirst>=0&&(first!=previousFirst||last!=previousLast)){++curvedRows;if(soft)++smoothCurvedRows;}previousFirst=first;previousLast=last;for(int x=first+2;x<last-1;++x)if(pixels[((size_t)y*desc.Width+x)*4+3]==0)++holes;}}verify(rows>100,"warped surface retains continuous visible scanlines");std::cout<<"edge rows="<<rows<<" partial="<<smoothRows<<" curved="<<curvedRows<<" smoothCurved="<<smoothCurvedRows<<std::endl;verify(curvedRows>10&&smoothCurvedRows>curvedRows*.7,"curved edges retain fractional pixel coverage through the animation");verify(holes==0,"animation surface has no strip seams or internal gaps");png(graphics,out/(L"smooth-"+std::to_wstring((int)(progress*100))+L".png"),pixels,desc.Width,desc.Height);}
    for(int direction:{1,2}){
        p.source[0]=140;p.source[1]=150;p.source[2]=720;p.source[3]=500;
        p.destination[0]=direction==1?4.f:1016.f;p.destination[1]=378;p.destination[2]=4;p.destination[3]=44;p.motion[1]=(float)direction;
        double previous=direction==1?1e9:-1;
        for(float progress:{.25f,.50f,.75f}){
            p.motion[0]=progress;renderer.draw(texture.Get(),p);auto pixels=readback(graphics.d3d.Get(),texture.Get());
            int columns=0,curved=0,softCurved=0,holes=0,oldFirst=-1,oldLast=-1;double sum=0,weight=0;
            for(UINT x=0;x<desc.Width;++x){int first=-1,last=-1;bool soft=false;
                for(UINT y=0;y<desc.Height;++y){BYTE a=pixels[((size_t)y*desc.Width+x)*4+3];if(a){if(first<0)first=y;last=y;sum+=x*a;weight+=a;}if(a>0&&a<255)soft=true;}
                if(last-first>4){++columns;if(oldFirst>=0&&(oldFirst!=first||oldLast!=last)){++curved;if(soft)++softCurved;}oldFirst=first;oldLast=last;for(int y=first+2;y<last-1;++y)if(pixels[((size_t)y*desc.Width+x)*4+3]==0)++holes;}
            }
            verify(columns>100&&curved>10&&softCurved>curved*.7,"sideways curve keeps antialiased coverage");
            verify(holes==0,"sideways surface has no gaps or strip seams");double centroid=sum/std::max(1.,weight);
            verify(direction==1?centroid<previous:centroid>previous,"visible surface moves monotonically toward its selected side");previous=centroid;
            png(graphics,out/((direction==1?L"left-":L"right-")+std::to_wstring((int)(progress*100))+L".png"),pixels,desc.Width,desc.Height);
        }
    }
    Screenshot marker=shot;for(int y=0;y<marker.h;++y)for(int x=0;x<marker.w;++x){auto*pixel=marker.pixels.data()+((size_t)y*marker.w+x)*4;pixel[0]=y>=marker.h/2?255:0;pixel[1]=x>=marker.w/2?255:0;pixel[2]=y<marker.h/2&&x<marker.w/2?255:0;pixel[3]=255;}renderer.upload(marker);
    for(int direction:{0,1,2}){p.motion[0]=0;p.motion[1]=(float)direction;renderer.draw(texture.Get(),p);auto pixels=readback(graphics.d3d.Get(),texture.Get());auto sample=[&](float u,float v,int channel){int x=(int)(p.source[0]+p.source[2]*u),y=(int)(p.source[1]+p.source[3]*v);return pixels[((size_t)y*desc.Width+x)*4+channel];};verify(sample(.2f,.2f,2)>240&&sample(.8f,.2f,1)>240&&sample(.2f,.8f,0)>240,"direction transform preserves the original window orientation");}
    renderer.releaseImage();
    p.motion[1]=0;
    for(float progress:{.25f,.50f,.75f}){
        p.motion[0]=progress;
        // Exercise the previous outline selector as well as the default path.
        for(float mode:{0.f,2.f}){
            p.motion[2]=mode;renderer.draw(texture.Get(),p);
            auto empty=readback(graphics.d3d.Get(),texture.Get());
            verify(std::all_of(empty.begin(),empty.end(),[](BYTE value){return value==0;}),"missing source image has zero coverage throughout the animation");
        }
    }
    renderer.upload(shot);p.motion[2]=0;
    auto start=now();for(int i=0;i<60;++i){p.motion[0]=i/60.f;renderer.draw(texture.Get(),p);}readback(graphics.d3d.Get(),texture.Get());double ms=(now()-start)/60.;verify(ms<25,"continuous GPU rendering completes within the frame budget");
    auto gpt=resolve(known(FOLDERID_Desktop)/fs::path(L"ChatGPT.lnk"));verify(gpt.appId==L"OpenAI.Codex_2p2nqsd0c76g0!App","Store shortcut resolves the same identity as the running GPT window");
    Json result=Json::Object{};result["passed"]=passed;result["failed"]=0;result["gpuMsPerFrame"]=ms;atomicWrite(out/L"results.json",result.dump());std::cout<<result.dump()<<std::endl;return 0;
}catch(const std::exception&e){if(occluder)DestroyWindow(occluder);if(target)DestroyWindow(target);std::cerr<<e.what()<<std::endl;return 1;}}
