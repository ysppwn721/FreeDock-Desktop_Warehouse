#pragma once
#include "core.h"
#include <d3d11.h>
#include <dxgi1_6.h>
#include <d2d1_1.h>
#include <dwrite.h>
#include <dcomp.h>
#include <dwmapi.h>
#include <wincodec.h>
#include <wincrypt.h>
#include "theme.h"
inline void check(HRESULT h){if(FAILED(h))throw std::runtime_error("Graphics HRESULT "+std::to_string((unsigned)h));}
struct Graphics {
    ComPtr<ID3D11Device> d3d;ComPtr<IDXGIDevice> dxgi;ComPtr<IDXGIFactory2> factory;
    ComPtr<ID2D1DeviceContext> context;ComPtr<ID2D1Factory1> d2factory;ComPtr<ID2D1Device> d2;ComPtr<IDCompositionDevice> composition;
    ComPtr<IDWriteFactory> write;ComPtr<IWICImagingFactory> wic;
    std::map<int,ComPtr<IDWriteTextFormat>> fonts;
    std::map<int,ComPtr<IDWriteTextFormat>> paragraphFonts; // cached word-wrapping formats per size
    std::map<std::pair<std::wstring,int>,float> measureCache; // bounded measurement cache
    Graphics(){UINT flags=D3D11_CREATE_DEVICE_BGRA_SUPPORT|D3D11_CREATE_DEVICE_SINGLETHREADED;ComPtr<IDXGIFactory6> chooser;ComPtr<IDXGIAdapter1> lowPower;if(SUCCEEDED(CreateDXGIFactory1(IID_PPV_ARGS(&chooser))))chooser->EnumAdapterByGpuPreference(0,DXGI_GPU_PREFERENCE_MINIMUM_POWER,IID_PPV_ARGS(&lowPower));HRESULT hr=D3D11CreateDevice(lowPower.Get(),lowPower?D3D_DRIVER_TYPE_UNKNOWN:D3D_DRIVER_TYPE_HARDWARE,nullptr,flags,nullptr,0,D3D11_SDK_VERSION,&d3d,nullptr,nullptr);if(FAILED(hr))check(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_WARP,nullptr,flags,nullptr,0,D3D11_SDK_VERSION,&d3d,nullptr,nullptr));check(d3d.As(&dxgi));ComPtr<IDXGIAdapter> adapter;check(dxgi->GetAdapter(&adapter));check(adapter->GetParent(IID_PPV_ARGS(&factory)));D2D1_FACTORY_OPTIONS opt={};check(D2D1CreateFactory(D2D1_FACTORY_TYPE_SINGLE_THREADED,__uuidof(ID2D1Factory1),&opt,(void**)&d2factory));check(d2factory->CreateDevice(dxgi.Get(),&d2));d2->SetMaximumTextureMemory(8*1024*1024);check(d2->CreateDeviceContext(D2D1_DEVICE_CONTEXT_OPTIONS_NONE,&context));check(DCompositionCreateDevice(dxgi.Get(),IID_PPV_ARGS(&composition)));check(DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED,__uuidof(IDWriteFactory),(IUnknown**)&write));check(CoCreateInstance(CLSID_WICImagingFactory,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&wic)));}
    IDWriteTextFormat* font(int size,bool bold=false){int key=size+(bold?1000:0);auto&i=fonts[key];if(!i){check(write->CreateTextFormat(L"Microsoft YaHei UI",nullptr,bold?DWRITE_FONT_WEIGHT_SEMI_BOLD:DWRITE_FONT_WEIGHT_NORMAL,DWRITE_FONT_STYLE_NORMAL,DWRITE_FONT_STRETCH_NORMAL,(FLOAT)size,L"zh-CN",&i));i->SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP);i->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);DWRITE_TRIMMING tr={DWRITE_TRIMMING_GRANULARITY_CHARACTER,0,0};ComPtr<IDWriteInlineObject> ellipsis;write->CreateEllipsisTrimmingSign(i.Get(),&ellipsis);i->SetTrimming(&tr,ellipsis.Get());}return i.Get();}
    IDWriteTextFormat* paragraphFont(int size){auto&f=paragraphFonts[size];if(!f){check(write->CreateTextFormat(L"Microsoft YaHei UI",nullptr,DWRITE_FONT_WEIGHT_NORMAL,DWRITE_FONT_STYLE_NORMAL,DWRITE_FONT_STRETCH_NORMAL,(FLOAT)size,L"zh-CN",&f));f->SetWordWrapping(DWRITE_WORD_WRAPPING_WRAP);}return f.Get();}
};
inline D2D1_COLOR_F color(float r,float g,float b,float a=1){return D2D1::ColorF(r,g,b,a);}
inline D2D1_RECT_F box(float x,float y,float w,float h){return D2D1::RectF(x,y,x+w,y+h);}
inline bool opaqueWhiteIconPixels(const BYTE*pixels,size_t count){
    if(!pixels||!count)return false;size_t opaque=0,white=0;
    for(size_t i=0;i<count;++i){auto p=pixels+i*4;if(p[3]<250)continue;++opaque;if(p[0]>=248&&p[1]>=248&&p[2]>=248)++white;}
    return opaque*100>=count*90&&white*100>=opaque*98;
}
// Keep the live desktop visible through premultiplied composition. Request DWM
// blur on systems that support it; no screenshot or CPU blur loop is needed.
inline int enableGlassBackdrop(HWND hwnd){
    struct Accent {int state,flags;DWORD tint;int animation;};
    struct Attribute {int id;void*data;SIZE_T size;};
    using SetAttribute=BOOL(WINAPI*)(HWND,Attribute*);
    static auto set=(SetAttribute)GetProcAddress(GetModuleHandleW(L"user32.dll"),"SetWindowCompositionAttribute");
    int none=1;DwmSetWindowAttribute(hwnd,38,&none,sizeof(none));
    MARGINS margins={-1,-1,-1,-1};DwmExtendFrameIntoClientArea(hwnd,&margins);
    // Accent blur/acrylic can add an opaque system backing under a DComp HWND.
    // Disable that backing so window alpha remains effective on Windows 11.
    Accent accent={0,0,0,0};Attribute attribute={19,&accent,sizeof(accent)};
    if(set)set(hwnd,&attribute);
    HRGN region=CreateRectRgn(0,0,-1,-1);DWM_BLURBEHIND blur={};
    blur.dwFlags=DWM_BB_ENABLE|DWM_BB_BLURREGION;blur.fEnable=TRUE;blur.hRgnBlur=region;
    HRESULT result=DwmEnableBlurBehindWindow(hwnd,&blur);DeleteObject(region);
    return SUCCEEDED(result)?2:1;
}
struct Surface {
    Graphics&g;HWND hwnd=nullptr;float scale=1;int pw=0,ph=0;bool failed=false;
    ComPtr<IDXGISwapChain1> swap;ComPtr<IDCompositionTarget> target;ComPtr<IDCompositionVisual> visual;
    ComPtr<ID2D1DeviceContext> dc;ComPtr<ID2D1Bitmap1> back;ComPtr<ID2D1SolidColorBrush> brush;ComPtr<ID2D1LinearGradientBrush> glassLight;
    Surface(Graphics&g):g(g){}
    void invalidate(){if(dc)dc->SetTarget(nullptr);back.Reset();if(visual)visual->SetContent(nullptr);swap.Reset();pw=ph=0;}
    ~Surface(){if(dc)dc->SetTarget(nullptr);if(visual)visual->SetContent(nullptr);if(target)target->SetRoot(nullptr);if(g.composition)g.composition->Commit();}
    void attach(HWND h,float dpi=1){hwnd=h;scale=dpi;dc=g.context;check(dc->CreateSolidColorBrush(color(0,0,0),&brush));dc->SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);check(g.composition->CreateTargetForHwnd(h,FALSE,&target));check(g.composition->CreateVisual(&visual));check(target->SetRoot(visual.Get()));}
    void resize(int w,int h){if(w<=0||h<=0||pw==w&&ph==h)return;dc->SetTarget(nullptr);back.Reset();if(swap)check(swap->ResizeBuffers(0,w,h,DXGI_FORMAT_UNKNOWN,0));else{DXGI_SWAP_CHAIN_DESC1 d={};d.Width=w;d.Height=h;d.Format=DXGI_FORMAT_B8G8R8A8_UNORM;d.SampleDesc.Count=1;d.BufferUsage=DXGI_USAGE_RENDER_TARGET_OUTPUT;d.BufferCount=2;d.SwapEffect=DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL;d.AlphaMode=DXGI_ALPHA_MODE_PREMULTIPLIED;check(g.factory->CreateSwapChainForComposition(g.d3d.Get(),&d,nullptr,&swap));check(visual->SetContent(swap.Get()));}ComPtr<IDXGISurface> surface;check(swap->GetBuffer(0,IID_PPV_ARGS(&surface)));D2D1_BITMAP_PROPERTIES1 prop=D2D1::BitmapProperties1(D2D1_BITMAP_OPTIONS_TARGET|D2D1_BITMAP_OPTIONS_CANNOT_DRAW,D2D1::PixelFormat(DXGI_FORMAT_B8G8R8A8_UNORM,D2D1_ALPHA_MODE_PREMULTIPLIED),96*scale,96*scale);check(dc->CreateBitmapFromDxgiSurface(surface.Get(),&prop,&back));dc->SetTarget(back.Get());dc->SetDpi(96*scale,96*scale);pw=w;ph=h;}
    void begin(){RECT r;GetClientRect(hwnd,&r);resize(r.right,r.bottom);dc->SetTarget(back.Get());dc->SetDpi(96*scale,96*scale);dc->BeginDraw();dc->SetTransform(D2D1::Matrix3x2F::Identity());dc->Clear(color(0,0,0,0));}
    void end(){HRESULT hr=dc->EndDraw();if(FAILED(hr)){failed=true;invalidate();check(hr);}hr=swap->Present(0,0);if(FAILED(hr))failed=true;check(hr);hr=g.composition->Commit();if(FAILED(hr))failed=true;check(hr);}
    float width()const{return pw/scale;}float height()const{return ph/scale;}
    // ---- Theme-aware drawing layer ----------------------------------------
    // The original UI was authored against a light aqua palette. Themes keep
    // explicit calls working: in dark themes legacy cool ink colours are mapped
    // onto the theme's text ramp, light control fills onto elevated surfaces,
    // while accent(), white-on-accent glyphs and colourful status colours pass
    // through unchanged. Light themes leave ink/fills untouched and only swap
    // the accent, glass tint and radius scale.
    static float lumaOf(const D2D1_COLOR_F&c){return dvtheme::luma(dvtheme::Rgba{c.r,c.g,c.b,1.f});}
    static bool nearRgb(const D2D1_COLOR_F&c,const dvtheme::Rgba&t,float eps=0.012f){return std::abs(c.r-t.r)<=eps&&std::abs(c.g-t.g)<=eps&&std::abs(c.b-t.b)<=eps;}
    D2D1_COLOR_F mapInk(const D2D1_COLOR_F&c)const{
        const auto&t=dvtheme::active();
        if(!t.dark||c.a<=0.f||nearRgb(c,t.accent))return c;
        float l=lumaOf(c),mn=std::min({c.r,c.g,c.b});
        if(l>=0.72f||mn>=0.78f)return c;
        if(!(c.b>=c.g-0.015f&&c.g>=c.r-0.015f))return c;
        float u=std::clamp((l-0.20f)/0.42f,0.f,1.f);
        dvtheme::Rgba o=dvtheme::mix(dvtheme::opaque(t.text),dvtheme::opaque(t.textMuted),u);
        if(l>0.58f){float k=std::clamp((l-0.58f)/0.14f,0.f,1.f)*0.28f;o=dvtheme::mix(o,t.surface,k);}
        return color(o.r,o.g,o.b,c.a);
    }
    D2D1_COLOR_F mapFill(const D2D1_COLOR_F&c)const{
        const auto&t=dvtheme::active();
        if(!t.dark||c.a<=0.f||nearRgb(c,t.accent))return c;
        float l=lumaOf(c);if(l<0.52f)return c;
        float mx=std::max({c.r,c.g,c.b}),mn=std::min({c.r,c.g,c.b}),chroma=mx-mn;
        bool blueish=c.b>=c.g-0.01f&&c.b>=c.r;
        if(!blueish&&chroma>0.16f)return c;
        float k=0.035f+0.17f*std::clamp((l-0.52f)/0.48f,0.f,1.f);
        dvtheme::Rgba o=dvtheme::mix(dvtheme::opaque(t.surface),dvtheme::opaque(t.text),k);
        return color(o.r,o.g,o.b,c.a);
    }
    D2D1_COLOR_F mapStroke(const D2D1_COLOR_F&c)const{
        const auto&t=dvtheme::active();
        if(!t.dark||c.a<=0.f||nearRgb(c,t.accent))return c;
        float l=lumaOf(c);float mx=std::max({c.r,c.g,c.b}),mn=std::min({c.r,c.g,c.b}),chroma=mx-mn;
        bool blueish=c.b>=c.g-0.01f&&c.b>=c.r;
        if(!blueish&&chroma>0.12f)return c;
        if(l<0.52f)return mapInk(c);
        dvtheme::Rgba o=dvtheme::mix(dvtheme::opaque(t.surface),dvtheme::opaque(t.text),0.50f);
        return color(o.r,o.g,o.b,c.a*0.62f);
    }
    D2D1_COLOR_F mapLine(const D2D1_COLOR_F&c)const{
        const auto&t=dvtheme::active();
        if(!t.dark||c.a<=0.f||nearRgb(c,t.accent))return c;
        float l=lumaOf(c);float mx=std::max({c.r,c.g,c.b}),mn=std::min({c.r,c.g,c.b}),chroma=mx-mn;
        bool blueish=c.b>=c.g-0.01f&&c.b>=c.r;
        if(!blueish&&chroma>0.12f)return c;
        if(l<0.55f){
            if(chroma>0.22f){dvtheme::Rgba o=dvtheme::mix(dvtheme::opaque(t.textMuted),dvtheme::opaque(t.accent),0.55f);return color(o.r,o.g,o.b,c.a);}
            return mapInk(c);
        }
        dvtheme::Rgba o=dvtheme::mix(dvtheme::opaque(t.surface),dvtheme::opaque(t.text),0.45f);
        return color(o.r,o.g,o.b,c.a*0.60f);
    }
    static float clampRadius(const D2D1_RECT_F&r,float radius){return std::clamp(radius,0.f,std::max(0.f,std::min(r.right-r.left,r.bottom-r.top)*0.5f));}
    float themedRadius(const D2D1_RECT_F&r,float radius)const{return radius>0.f?clampRadius(r,radius*std::max(0.f,dvtheme::active().radiusScale)):0.f;}
    void fillRaw(D2D1_RECT_F r,D2D1_COLOR_F c,float radius=0){brush->SetColor(c);if(radius>0)dc->FillRoundedRectangle(D2D1::RoundedRect(r,radius,radius),brush.Get());else dc->FillRectangle(r,brush.Get());}
    void fill(D2D1_RECT_F r,D2D1_COLOR_F c,float radius=0){fillRaw(r,mapFill(c),themedRadius(r,radius));}
    void strokeRaw(D2D1_RECT_F r,D2D1_COLOR_F c,float radius=0,float thickness=1){brush->SetColor(c);if(radius>0)dc->DrawRoundedRectangle(D2D1::RoundedRect(r,radius,radius),brush.Get(),thickness);else dc->DrawRectangle(r,brush.Get(),thickness);}
    void stroke(D2D1_RECT_F r,D2D1_COLOR_F c,float radius=0,float thickness=1){strokeRaw(r,mapStroke(c),themedRadius(r,radius),thickness);}
    float measureText(const std::wstring& s,int size=12,bool bold=false,float maxWidth=4096.f){
        // Bounded memoization: repeated labels/unchanged clipboard queries avoid
        // recreating an IDWriteTextLayout every paint. Key includes size/bold/maxWidth.
        int style=(size+(bold?1000:0))*100000+(int)std::lround(maxWidth);
        auto key=std::make_pair(s,style);
        auto hit=g.measureCache.find(key);if(hit!=g.measureCache.end())return hit->second;
        auto f=g.font(size,bold);ComPtr<IDWriteTextLayout> layout;check(g.write->CreateTextLayout(s.c_str(),(UINT32)s.size(),f,maxWidth,4096.f,&layout));DWRITE_TEXT_METRICS m={};check(layout->GetMetrics(&m));float width=m.widthIncludingTrailingWhitespace;
        if(g.measureCache.size()>=128)g.measureCache.clear();
        g.measureCache.emplace(std::move(key),width);
        return width;
    }
    void textRaw(const std::wstring& s,D2D1_RECT_F r,int size=12,D2D1_COLOR_F c=color(.14f,.26f,.36f),bool bold=false,DWRITE_TEXT_ALIGNMENT align=DWRITE_TEXT_ALIGNMENT_LEADING){auto f=g.font(size,bold);f->SetTextAlignment(align);brush->SetColor(c);dc->DrawTextW(s.c_str(),(UINT32)s.size(),f,r,brush.Get(),D2D1_DRAW_TEXT_OPTIONS_CLIP);}
    void text(const std::wstring& s,D2D1_RECT_F r,int size=12,D2D1_COLOR_F c=color(.14f,.26f,.36f),bool bold=false,DWRITE_TEXT_ALIGNMENT align=DWRITE_TEXT_ALIGNMENT_LEADING){textRaw(s,r,size,mapInk(c),bold,align);}
    void paragraph(const std::wstring& s,D2D1_RECT_F r,int size=12,D2D1_COLOR_F c=color(.14f,.26f,.36f)){if(s.empty())return;auto f=g.paragraphFont(size);ComPtr<IDWriteTextLayout> layout;check(g.write->CreateTextLayout(s.c_str(),(UINT32)s.size(),f,r.right-r.left,r.bottom-r.top,&layout));layout->SetTrimming(nullptr,nullptr);brush->SetColor(mapInk(c));dc->DrawTextLayout(D2D1::Point2F(r.left,r.top),layout.Get(),brush.Get(),D2D1_DRAW_TEXT_OPTIONS_CLIP);}
    void lineRaw(float x,float y,float x2,float y2,D2D1_COLOR_F c,float thickness=1){brush->SetColor(c);dc->DrawLine(D2D1::Point2F(x,y),D2D1::Point2F(x2,y2),brush.Get(),thickness);}
    void line(float x,float y,float x2,float y2,D2D1_COLOR_F c,float thickness=1){lineRaw(x,y,x2,y2,mapLine(c),thickness);}
    void image(ID2D1Bitmap*b,D2D1_RECT_F r,float alpha=1){if(b)dc->DrawBitmap(b,r,alpha,D2D1_INTERPOLATION_MODE_LINEAR);}
    void imageHighQuality(ID2D1Bitmap*b,D2D1_RECT_F r,float alpha=1){if(b)dc->DrawBitmap(b,r,alpha,D2D1_INTERPOLATION_MODE_HIGH_QUALITY_CUBIC);}
    void symbol(wchar_t glyph,D2D1_RECT_F r,int size=20,D2D1_COLOR_F c=color(.23f,.46f,.65f)){auto&f=g.fonts[2000+size];if(!f){check(g.write->CreateTextFormat(L"Segoe Fluent Icons",nullptr,DWRITE_FONT_WEIGHT_NORMAL,DWRITE_FONT_STYLE_NORMAL,DWRITE_FONT_STRETCH_NORMAL,(FLOAT)size,L"en-US",&f));f->SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER);f->SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER);}brush->SetColor(mapInk(c));dc->DrawTextW(&glyph,1,f.Get(),r,brush.Get());}
    ComPtr<ID2D1Bitmap> dataImage(const std::string&uri){
        ComPtr<ID2D1Bitmap>b;auto comma=uri.find(',');if(comma==std::string::npos||uri.size()>256000)return b;
        auto encoded=uri.substr(comma+1);DWORD count=0;
        if(!CryptStringToBinaryA(encoded.c_str(),(DWORD)encoded.size(),CRYPT_STRING_BASE64,nullptr,&count,nullptr,nullptr)||!count)return b;
        std::vector<BYTE>bytes(count);if(!CryptStringToBinaryA(encoded.c_str(),(DWORD)encoded.size(),CRYPT_STRING_BASE64,bytes.data(),&count,nullptr,nullptr))return b;
        ComPtr<IWICStream>stream;ComPtr<IWICBitmapDecoder>decoder;ComPtr<IWICBitmapFrameDecode>frame;ComPtr<IWICFormatConverter>converter;
        if(FAILED(g.wic->CreateStream(&stream))||FAILED(stream->InitializeFromMemory(bytes.data(),count))||FAILED(g.wic->CreateDecoderFromStream(stream.Get(),nullptr,WICDecodeMetadataCacheOnLoad,&decoder))||FAILED(decoder->GetFrame(0,&frame))||FAILED(g.wic->CreateFormatConverter(&converter))||FAILED(converter->Initialize(frame.Get(),GUID_WICPixelFormat32bppPBGRA,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom)))return b;
        UINT width=0,height=0;if(FAILED(converter->GetSize(&width,&height))||!width||!height||width>256||height>256)return b;
        // Flashing tray icons can publish a completely transparent frame. Use
        // the application's shell icon for that frame instead of a blank tile.
        std::vector<BYTE>pixels((size_t)width*height*4);if(FAILED(converter->CopyPixels(nullptr,width*4,(UINT)pixels.size(),pixels.data()))||opaqueWhiteIconPixels(pixels.data(),(size_t)width*height))return b;
        bool visible=false;for(size_t i=3;i<pixels.size();i+=4)if(pixels[i]){visible=true;break;}
        if(visible)dc->CreateBitmapFromWicBitmap(converter.Get(),nullptr,&b);return b;
    }
    void glass(D2D1_RECT_F r,float radius=18,float opacity=.40f){
        const auto&t=dvtheme::active();
        float rr=clampRadius(r,radius*std::max(0.f,t.radiusScale));
        float a=std::clamp(opacity,0.f,1.f),effective=a;
        // Dark glass uses the same call-site opacities as the light UI; a
        // nonlinear density keeps the dock translucent while popovers stay
        // legible over busy or very bright wallpapers.
        if(t.dark){float d=std::clamp(t.glassDensity,0.5f,6.f);effective=1.f-std::pow(1.f-a,d);}
        fillRaw(r,color(t.surface.r,t.surface.g,t.surface.b,effective),rr);
        if(!glassLight){D2D1_GRADIENT_STOP stops[]={{0,color(1,1,1,.18f)},{.48f,color(1,1,1,.035f)},{1,color(.78f,.91f,1,.07f)}};ComPtr<ID2D1GradientStopCollection>collection;check(dc->CreateGradientStopCollection(stops,3,&collection));check(dc->CreateLinearGradientBrush(D2D1::LinearGradientBrushProperties(D2D1::Point2F(0,0),D2D1::Point2F(0,1)),collection.Get(),&glassLight));}
        glassLight->SetStartPoint(D2D1::Point2F(r.left,r.top));glassLight->SetEndPoint(D2D1::Point2F(r.right,r.bottom));dc->FillRoundedRectangle(D2D1::RoundedRect(r,rr,rr),glassLight.Get());
        auto inner=D2D1::RectF(r.left+1,r.top+1,r.right-1,r.bottom-1);
        if(t.dark){
            strokeRaw(r,color(1,1,1,.20f),rr);
            dvtheme::Rgba border=dvtheme::mix(dvtheme::opaque(t.surface),dvtheme::opaque(t.text),0.55f);
            strokeRaw(inner,color(border.r,border.g,border.b,.16f),std::max(0.f,rr-1));
        }else{
            strokeRaw(r,color(1,1,1,.58f),rr);
            strokeRaw(inner,color(.55f,.76f,.91f,.13f),std::max(0.f,rr-1));
        }
    }
    void contentGlass(float opacity,bool sidebar=true){
        float w=width(),h=height();glass(box(1,1,w-2,h-2),18,.50f+.15f*std::clamp(opacity,.2f,1.f));
        // Stable local backing keeps navy text readable on black or busy apps.
        fill(box(2,2,w-4,66),color(.93f,.98f,1,.64f),17);
        fill(box(2,45,w-4,23),color(.93f,.98f,1,.64f));
        if(sidebar)fill(box(2,70,188,h-110),color(.93f,.98f,1,.64f),10);
        fill(box(2,h-38,w-4,36),color(.93f,.98f,1,.68f),12);
    }
    void caption(const std::wstring& value,D2D1_RECT_F r,int size=11,DWRITE_TEXT_ALIGNMENT align=DWRITE_TEXT_ALIGNMENT_CENTER){
        fill(r,color(.94f,.985f,1,.80f),6);
        text(value,box(r.left+4,r.top,r.right-r.left-8,r.bottom-r.top),size,color(.12f,.25f,.36f),false,align);
    }
    ComPtr<ID2D1Bitmap> icon(HICON h){
        ComPtr<IWICBitmap>w;ComPtr<ID2D1Bitmap>b;if(!h||FAILED(g.wic->CreateBitmapFromHICON(h,&w)))return b;
        ComPtr<IWICFormatConverter>converter;if(FAILED(g.wic->CreateFormatConverter(&converter))||FAILED(converter->Initialize(w.Get(),GUID_WICPixelFormat32bppPBGRA,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom)))return b;
        UINT width=0,height=0;if(FAILED(converter->GetSize(&width,&height))||!width||!height||width>512||height>512)return b;
        std::vector<BYTE>pixels((size_t)width*height*4);if(FAILED(converter->CopyPixels(nullptr,width*4,(UINT)pixels.size(),pixels.data()))||opaqueWhiteIconPixels(pixels.data(),(size_t)width*height))return b;
        for(size_t i=3;i<pixels.size();i+=4)if(pixels[i]){dc->CreateBitmapFromWicBitmap(converter.Get(),nullptr,&b);break;}
        return b;
    }
    ComPtr<ID2D1Bitmap> shellBitmap(HBITMAP handle){
        ComPtr<ID2D1Bitmap>b;ComPtr<IWICBitmap> source;ComPtr<IWICFormatConverter> converter;
        if(handle&&SUCCEEDED(g.wic->CreateBitmapFromHBITMAP(handle,nullptr,WICBitmapUseAlpha,&source))&&SUCCEEDED(g.wic->CreateFormatConverter(&converter))&&SUCCEEDED(converter->Initialize(source.Get(),GUID_WICPixelFormat32bppPBGRA,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom))){UINT width=0,height=0;if(SUCCEEDED(converter->GetSize(&width,&height))&&width&&height&&width<=512&&height<=512){std::vector<BYTE>pixels((size_t)width*height*4);if(SUCCEEDED(converter->CopyPixels(nullptr,width*4,(UINT)pixels.size(),pixels.data()))&&!opaqueWhiteIconPixels(pixels.data(),(size_t)width*height))dc->CreateBitmapFromWicBitmap(converter.Get(),nullptr,&b);}}
        return b;
    }
    ComPtr<ID2D1Bitmap> fileImage(const fs::path&p){ComPtr<IWICBitmapDecoder> decoder;ComPtr<IWICBitmapFrameDecode> frame;ComPtr<IWICFormatConverter> converter;ComPtr<ID2D1Bitmap> b;if(SUCCEEDED(g.wic->CreateDecoderFromFilename(p.c_str(),nullptr,GENERIC_READ,WICDecodeMetadataCacheOnLoad,&decoder))&&SUCCEEDED(decoder->GetFrame(0,&frame))&&SUCCEEDED(g.wic->CreateFormatConverter(&converter))&&SUCCEEDED(converter->Initialize(frame.Get(),GUID_WICPixelFormat32bppPBGRA,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom)))dc->CreateBitmapFromWicBitmap(converter.Get(),nullptr,&b);return b;}
};
