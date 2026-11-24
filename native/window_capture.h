#pragma once
#include "core.h"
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
    bool valid(HWND h)const{DWORD p=0;GetWindowThreadProcessId(h,&p);return hwnd==h&&p==pid&&IsWindow(h)&&now()-at<180000&&!pixels.empty();}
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
            bool visible=false;for(size_t i=3;i<result.pixels.size();i+=4)if(result.pixels[i]){visible=true;break;}if(!visible){failure="transparent compositor frame";return {};}
            result.hwnd=hwnd;result.pid=pid;result.rect=bounds;result.at=now();failure.clear();return result;
        }catch(const winrt::hresult_error&e){failureCode=e.code().value;failure+=" HRESULT "+std::to_string((unsigned)e.code().value);try{close();}catch(...){}release();return {};}
        catch(...){try{close();}catch(...){}release();return {};}
    }
};
