#pragma once
#include "render.h"
inline std::wstring applicationIconKey(const std::wstring&path,const Target&t){
    if(!t.appId.empty())return L"appid:"+lower(t.appId);
    if(!t.exe.empty())return L"exe:"+pathKey(t.exe);
    return L"path:"+pathKey(path);
}
struct CustomIconImage{std::vector<BYTE> pixels;std::string digest;};
inline CustomIconImage decodeCustomIcon(const fs::path&source){
    std::error_code ec;auto bytes=fs::file_size(source,ec);if(ec||!bytes||bytes>32*1024*1024)throw std::runtime_error("Icon file must be smaller than 32 MB");
    ComPtr<IWICImagingFactory> factory;check(CoCreateInstance(CLSID_WICImagingFactory,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&factory)));
    ComPtr<IWICBitmapDecoder> decoder;check(factory->CreateDecoderFromFilename(source.c_str(),nullptr,GENERIC_READ,WICDecodeMetadataCacheOnLoad,&decoder));
    UINT count=0;check(decoder->GetFrameCount(&count));ComPtr<IWICBitmapFrameDecode> best;UINT area=0,width=0,height=0;
    for(UINT i=0;i<std::min(count,64u);++i){ComPtr<IWICBitmapFrameDecode> frame;UINT w=0,h=0;if(FAILED(decoder->GetFrame(i,&frame))||FAILED(frame->GetSize(&w,&h))||!w||!h||w>8192||h>8192)continue;if(w*h>area){best=frame;area=w*h;width=w;height=h;}}
    if(!best)throw std::runtime_error("Unsupported icon image");
    constexpr UINT side=256;double ratio=std::min((double)side/width,(double)side/height);UINT w=std::max(1u,(UINT)std::lround(width*ratio)),h=std::max(1u,(UINT)std::lround(height*ratio));
    ComPtr<IWICBitmapScaler> scaler;check(factory->CreateBitmapScaler(&scaler));check(scaler->Initialize(best.Get(),w,h,WICBitmapInterpolationModeFant));
    ComPtr<IWICFormatConverter> converter;check(factory->CreateFormatConverter(&converter));check(converter->Initialize(scaler.Get(),GUID_WICPixelFormat32bppPBGRA,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom));
    std::vector<BYTE> scaled((size_t)w*h*4);check(converter->CopyPixels(nullptr,w*4,(UINT)scaled.size(),scaled.data()));
    CustomIconImage out;out.pixels.resize(side*side*4);UINT left=(side-w)/2,top=(side-h)/2;for(UINT y=0;y<h;++y)std::copy_n(scaled.data()+(size_t)y*w*4,w*4,out.pixels.data()+((size_t)(top+y)*side+left)*4);
    bool visible=false;for(size_t i=3;i<out.pixels.size();i+=4)if(out.pixels[i]){visible=true;break;}if(!visible)throw std::runtime_error("Icon image is fully transparent");
    HCRYPTPROV provider=0;HCRYPTHASH hash=0;
    if(!CryptAcquireContextW(&provider,nullptr,nullptr,PROV_RSA_AES,CRYPT_VERIFYCONTEXT))throw std::runtime_error("Icon hashing unavailable");
    bool ok=CryptCreateHash(provider,CALG_SHA_256,0,0,&hash)&&CryptHashData(hash,out.pixels.data(),(DWORD)out.pixels.size(),0);BYTE digest[32];DWORD length=sizeof(digest);ok=ok&&CryptGetHashParam(hash,HP_HASHVAL,digest,&length,0);if(hash)CryptDestroyHash(hash);CryptReleaseContext(provider,0);if(!ok)throw std::runtime_error("Icon hashing failed");
    const char*hex="0123456789abcdef";for(auto b:digest){out.digest+=hex[b>>4];out.digest+=hex[b&15];}return out;
}
inline void saveCustomIcon(const fs::path&file,const CustomIconImage&image){
    if(fs::exists(file))return;fs::create_directories(file.parent_path());auto temp=file;temp+=L".tmp";
    try{
        ComPtr<IWICImagingFactory> factory;check(CoCreateInstance(CLSID_WICImagingFactory,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&factory)));
        ComPtr<IWICStream> stream;check(factory->CreateStream(&stream));check(stream->InitializeFromFilename(temp.c_str(),GENERIC_WRITE));
        ComPtr<IWICBitmapEncoder> encoder;check(factory->CreateEncoder(GUID_ContainerFormatPng,nullptr,&encoder));check(encoder->Initialize(stream.Get(),WICBitmapEncoderNoCache));
        ComPtr<IWICBitmapFrameEncode> frame;ComPtr<IPropertyBag2> properties;check(encoder->CreateNewFrame(&frame,&properties));check(frame->Initialize(properties.Get()));check(frame->SetSize(256,256));WICPixelFormatGUID format=GUID_WICPixelFormat32bppBGRA;check(frame->SetPixelFormat(&format));
        // PNG stores straight alpha. Let WIC unpremultiply the decoded pixels.
        ComPtr<IWICBitmap> bitmap;check(factory->CreateBitmapFromMemory(256,256,GUID_WICPixelFormat32bppPBGRA,1024,(UINT)image.pixels.size(),const_cast<BYTE*>(image.pixels.data()),&bitmap));check(frame->WriteSource(bitmap.Get(),nullptr));check(frame->Commit());check(encoder->Commit());frame.Reset();encoder.Reset();stream.Reset();
        if(!MoveFileExW(temp.c_str(),file.c_str(),MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH))throw std::runtime_error("Icon save failed");
    }catch(...){DeleteFileW(temp.c_str());throw;}
}
