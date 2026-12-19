#pragma once
#include "core.h"
#include <array>
#include <d3d11.h>
#include <dwmapi.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <winrt/Windows.Graphics.DirectX.h>

struct Screenshot {
    HWND hwnd=nullptr;DWORD pid=0;RECT rect={};int w=0,h=0;uint64_t at=0;std::vector<uint8_t> pixels;
    // A minimized window keeps showing its last composited frame until it is
    // restored. Do not age that frame out on a timer: a long-minimized window
    // is still restorable with the same animation as one minimized a moment
    // ago. Handle/PID ownership and destruction invalidate the cache instead.
    bool valid(HWND h)const{DWORD p=0;GetWindowThreadProcessId(h,&p);return hwnd==h&&p==pid&&IsWindow(h)&&!pixels.empty();}
    // Warm frames describe a visible window whose content can change at any
    // time. Only their age is bounded; minimized frames stay valid until their
    // animation consumes them (see valid above).
    bool fresh(HWND h)const{return valid(h)&&now()-at<30000;}
};

// Invoked only on the worker. WGC captures the compositor surface belonging to
// this HWND, including alpha, rather than a rectangle of the visible desktop.
// Unsupported/protected windows return no frame; never fall back to the screen.
class WindowCapture {
    ComPtr<ID3D11Device> device;ComPtr<ID3D11DeviceContext> context;
public:
    std::string failure;
    HRESULT failureCode=S_OK;
    // Called on the same worker after idle: release the capture device and its
    // driver caches rather than keeping a second graphics device resident.
    void release(){if(context){context->ClearState();context->Flush();}context.Reset();device.Reset();}
    // DWM keeps many minimized windows' last client image. Capture a temporary
    // off-screen thumbnail destination, so the source stays minimized and an
    // overlapping desktop window can never appear in the result.
    Screenshot grabMinimized(HWND hwnd){
        failure="no retained thumbnail";failureCode=S_OK;
        DWORD pid=0,affinity=0;GetWindowThreadProcessId(hwnd,&pid);
        WINDOWPLACEMENT placement={sizeof(placement)};
        MONITORINFO mi={sizeof(mi)};
        if(!pid||!IsIconic(hwnd)||!IsWindowVisible(hwnd)||!GetWindowPlacement(hwnd,&placement)||
            !GetMonitorInfoW(MonitorFromWindow(hwnd,MONITOR_DEFAULTTONEAREST),&mi)||
            (GetWindowDisplayAffinity(hwnd,&affinity)&&affinity!=WDA_NONE))return {};
        RECT bounds=placement.rcNormalPosition;
        if(placement.flags&WPF_RESTORETOMAXIMIZED)bounds=mi.rcWork;
        else if(!(GetWindowLongPtrW(hwnd,GWL_EXSTYLE)&WS_EX_TOOLWINDOW))
            OffsetRect(&bounds,mi.rcWork.left-mi.rcMonitor.left,mi.rcWork.top-mi.rcMonitor.top);
        if(IsRectEmpty(&bounds))return {};
        struct ThumbnailHost {
            HWND hwnd=nullptr;HTHUMBNAIL thumbnail=nullptr;
            ~ThumbnailHost(){if(thumbnail)DwmUnregisterThumbnail(thumbnail);if(hwnd)DestroyWindow(hwnd);}
        } host;
        const int x=GetSystemMetrics(SM_XVIRTUALSCREEN)-2048,y=GetSystemMetrics(SM_YVIRTUALSCREEN);
        host.hwnd=CreateWindowExW(WS_EX_TOOLWINDOW|WS_EX_NOACTIVATE,L"STATIC",nullptr,WS_POPUP|SS_BLACKRECT,
            x,y,1,1,nullptr,nullptr,GetModuleHandleW(nullptr),nullptr);
        if(!host.hwnd||FAILED(DwmRegisterThumbnail(host.hwnd,hwnd,&host.thumbnail))){failure="thumbnail registration unavailable";return {};}
        SIZE size={};
        if(FAILED(DwmQueryThumbnailSourceSize(host.thumbnail,&size))){failure="no thumbnail dimensions";return {};}
        // With an application-provided iconic bitmap this can be the size of
        // the minimized frame, even when the supplied document image is much
        // larger. Request the normal aspect ratio for the first real frame.
        bool retainedSize=size.cx>=(bounds.right-bounds.left)/3&&size.cy>=(bounds.bottom-bounds.top)/3;
        BOOL customBitmap=FALSE;
        bool declared=SUCCEEDED(DwmGetWindowAttribute(hwnd,DWMWA_HAS_ICONIC_BITMAP,&customBitmap,sizeof(customBitmap)))&&customBitmap;
        int sourceWidth=retainedSize?size.cx:bounds.right-bounds.left,sourceHeight=retainedSize?size.cy:bounds.bottom-bounds.top;
        double scale=std::min({1.,1400./sourceWidth,1000./sourceHeight});
        int width=(int)std::lround(sourceWidth*scale),height=(int)std::lround(sourceHeight*scale);
        SetWindowPos(host.hwnd,nullptr,x,y,width,height,SWP_NOZORDER|SWP_NOACTIVATE|SWP_SHOWWINDOW);
        UpdateWindow(host.hwnd);
        DWM_THUMBNAIL_PROPERTIES props={};
        props.dwFlags=DWM_TNP_RECTDESTINATION|DWM_TNP_VISIBLE|DWM_TNP_OPACITY;
        props.rcDestination={0,0,width,height};props.fVisible=TRUE;props.opacity=255;
        if(FAILED(DwmUpdateThumbnailProperties(host.thumbnail,&props))){failure="thumbnail update unavailable";return {};}
        DwmFlush();
        if(!retainedSize){
            // A window offering an iconic bitmap receives its DWM request
            // only after there is a visible, sized thumbnail destination.
            Sleep(30);
            DwmFlush();
        }
        auto shot=grab(host.hwnd);
        if(shot.pixels.empty()){
            // DWM may need one more composition pass before the retained frame of a
            // freshly minimized (often maximized) window becomes available.
            Sleep(45);DwmUpdateThumbnailProperties(host.thumbnail,&props);DwmFlush();
            shot=grab(host.hwnd);
        }
        DWORD currentPid=0;GetWindowThreadProcessId(hwnd,&currentPid);
        if(shot.pixels.empty()||pid!=currentPid||!IsIconic(hwnd)||(GetWindowDisplayAffinity(hwnd,&affinity)&&affinity!=WDA_NONE))return {};
        // A compositor with no retained frame displays the black host backing.
        // Disregard the outer border so a DWM decoration cannot pass this test.
        int samples=0,documentRows=0;std::array<int,512> histogram{};
        for(int row=shot.h/8;row<shot.h-shot.h/8;row+=3){
            const BYTE* left=&shot.pixels[((size_t)row*shot.w+shot.w/8)*4];
            int details=0;
            for(int col=shot.w/8;col<shot.w-shot.w/8;col+=3){
                const BYTE* pixel=&shot.pixels[((size_t)row*shot.w+col)*4];
                ++samples;
                int bin=pixel[3]<=32?0:((pixel[0]>>5)<<6)|((pixel[1]>>5)<<3)|(pixel[2]>>5);
                ++histogram[bin];
                if(col<shot.w*3/8||col>shot.w*5/8){
                    int delta=std::max({std::abs(pixel[0]-left[0]),std::abs(pixel[1]-left[1]),std::abs(pixel[2]-left[2])});
                    if(delta>18)++details;
                }
            }
            if(details>shot.w/60)++documentRows;
        }
        // DWM may substitute a centered app icon on a solid background. It
        // is appropriate as a taskbar thumbnail, not as a full-window frame.
        if(!samples||*std::max_element(histogram.begin(),histogram.end())>samples*.94){failure="no retained thumbnail";return {};}
        // Older versions of DWM expose HAS_ICONIC_BITMAP as set-only. Their
        // default icon surface has a gray vertical gradient behind a centered
        // icon. For icon-sized sources require image detail away from it.
        if(!retainedSize&&!declared&&documentRows<shot.h/60){failure="only a system icon is available";return {};}
        shot.hwnd=hwnd;shot.pid=pid;shot.rect=bounds;return shot;
    }
    Screenshot grab(HWND hwnd){
        using namespace winrt::Windows::Graphics;
        failure="window not visible";failureCode=S_OK;Screenshot result;if(!IsWindow(hwnd)||IsIconic(hwnd)||!IsWindowVisible(hwnd))return result;
        DWORD affinity=0;if(GetWindowDisplayAffinity(hwnd,&affinity)&&affinity!=WDA_NONE){failure="protected window";return result;}
        DWORD pid=0;GetWindowThreadProcessId(hwnd,&pid);RECT before={};DwmGetWindowAttribute(hwnd,DWMWA_EXTENDED_FRAME_BOUNDS,&before,sizeof(before));
        Capture::Direct3D11CaptureFramePool pool{nullptr};Capture::GraphicsCaptureSession session{nullptr};
        auto close=[&]{if(session){session.Close();session=nullptr;}if(pool){pool.Close();pool=nullptr;}};
        try {
            failure="capture unsupported";if(!Capture::GraphicsCaptureSession::IsSupported())return result;
            if(device&&FAILED(device->GetDeviceRemovedReason()))release();
            if(!device){failure="capture device creation";HRESULT hr=D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,nullptr,0,D3D11_SDK_VERSION,&device,nullptr,&context);if(FAILED(hr))return result;}
            failure="capture session setup";
            auto factory=winrt::get_activation_factory<Capture::GraphicsCaptureItem,IGraphicsCaptureItemInterop>();
            Capture::GraphicsCaptureItem item{nullptr};winrt::check_hresult(factory->CreateForWindow(hwnd,winrt::guid_of<Capture::GraphicsCaptureItem>(),winrt::put_abi(item)));
            ComPtr<IDXGIDevice> dxgi;device.As(&dxgi);winrt::com_ptr<IInspectable> inspect;
            winrt::check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.Get(),inspect.put()));
            auto direct=inspect.as<winrt::Windows::Graphics::DirectX::Direct3D11::IDirect3DDevice>();auto size=item.Size();if(size.Width<80||size.Height<60)return result;
            pool=Capture::Direct3D11CaptureFramePool::CreateFreeThreaded(direct,winrt::Windows::Graphics::DirectX::DirectXPixelFormat::B8G8R8A8UIntNormalized,1,size);
            session=pool.CreateCaptureSession(item);session.IsCursorCaptureEnabled(false);
            try{session.IsBorderRequired(false);}catch(...){}
            session.StartCapture();Capture::Direct3D11CaptureFrame frame{nullptr};uint64_t until=now()+180;
            while(now()<until){frame=pool.TryGetNextFrame();if(frame)break;Sleep(3);}
            if(!frame){failure="no compositor frame";close();return result;}auto content=frame.ContentSize();if(content.Width!=size.Width||content.Height!=size.Height){failure="frame size changed";frame.Close();close();return result;}
            failure="capture texture readback";
            auto access=frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
            ComPtr<ID3D11Texture2D> texture;winrt::check_hresult(access->GetInterface(IID_PPV_ARGS(&texture)));
            D3D11_TEXTURE2D_DESC desc;texture->GetDesc(&desc);desc.Width=size.Width;desc.Height=size.Height;desc.Usage=D3D11_USAGE_STAGING;desc.BindFlags=0;desc.MiscFlags=0;desc.CPUAccessFlags=D3D11_CPU_ACCESS_READ;desc.MipLevels=1;desc.ArraySize=1;
            ComPtr<ID3D11Texture2D> staging;winrt::check_hresult(device->CreateTexture2D(&desc,nullptr,&staging));
            D3D11_BOX box={0,0,0,(UINT)size.Width,(UINT)size.Height,1};context->CopySubresourceRegion(staging.Get(),0,0,0,0,texture.Get(),0,&box);
            D3D11_MAPPED_SUBRESOURCE mapped;winrt::check_hresult(context->Map(staging.Get(),0,D3D11_MAP_READ,0,&mapped));
            double factor=std::min(1.,std::sqrt(1200000./((double)size.Width*size.Height)));
            result.w=std::max(1,(int)std::lround(size.Width*factor));result.h=std::max(1,(int)std::lround(size.Height*factor));result.pixels.resize((size_t)result.w*result.h*4);
            for(int y=0;y<result.h;++y){float fy=(y+.5f)*size.Height/result.h-.5f;int y0=std::clamp((int)std::floor(fy),0,size.Height-1),y1=std::min(y0+1,size.Height-1);float ty=std::max(0.f,fy-y0);
                for(int x=0;x<result.w;++x){float fx=(x+.5f)*size.Width/result.w-.5f;int x0=std::clamp((int)std::floor(fx),0,size.Width-1),x1=std::min(x0+1,size.Width-1);float tx=std::max(0.f,fx-x0);for(int c=0;c<4;++c){auto*src=(BYTE*)mapped.pData;float a=src[y0*mapped.RowPitch+x0*4+c]*(1-tx)+src[y0*mapped.RowPitch+x1*4+c]*tx,b=src[y1*mapped.RowPitch+x0*4+c]*(1-tx)+src[y1*mapped.RowPitch+x1*4+c]*tx;result.pixels[((size_t)y*result.w+x)*4+c]=(BYTE)std::lround(a*(1-ty)+b*ty);}}
            }
            context->Unmap(staging.Get(),0);frame.Close();close();
            RECT after={};DwmGetWindowAttribute(hwnd,DWMWA_EXTENDED_FRAME_BOUNDS,&after,sizeof(after));DWORD current=0;GetWindowThreadProcessId(hwnd,&current);
            if(current!=pid||IsIconic(hwnd)||!EqualRect(&before,&after)){failure="window changed during capture";return {};}
            RECT outer={};GetWindowRect(hwnd,&outer);RECT bounds=before;
            if(outer.right-outer.left==size.Width&&outer.bottom-outer.top==size.Height)bounds=outer;
            if(bounds.right-bounds.left!=size.Width||bounds.bottom-bounds.top!=size.Height){failure="surface bounds changed";return {};}
            bool visible=false;for(size_t i=3;i<result.pixels.size();i+=4)if(result.pixels[i]){visible=true;break;}
            if(!visible){
                // Some opaque GDI redirection surfaces supply BGRX (unused
                // alpha) even though the capture pool requests BGRA.
                bool opaqueWindow=!(GetWindowLongPtrW(hwnd,GWL_EXSTYLE)&(WS_EX_LAYERED|WS_EX_NOREDIRECTIONBITMAP));
                bool hasColor=false;
                if(opaqueWindow)for(size_t i=0;i<result.pixels.size();i+=4){
                    if(result.pixels[i]||result.pixels[i+1]||result.pixels[i+2]){hasColor=true;break;}
                }
                if(!hasColor){failure="transparent compositor frame";return {};}
                for(size_t i=3;i<result.pixels.size();i+=4)result.pixels[i]=255;
            }
            result.hwnd=hwnd;result.pid=pid;result.rect=bounds;result.at=now();failure.clear();return result;
        }catch(const winrt::hresult_error&e){failureCode=e.code().value;failure+=" HRESULT "+std::to_string((unsigned)e.code().value);try{close();}catch(...){}release();return {};}
        catch(...){try{close();}catch(...){}release();return {};}
    }
};
