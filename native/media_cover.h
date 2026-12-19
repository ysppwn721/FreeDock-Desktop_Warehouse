#pragma once
// Decode arbitrary image bytes (album artwork from SMTC) and re-encode a small
// PNG data URI that Surface::dataImage can draw (<=256px, <=256 KB URI).
#include "core.h"
#include <wincodec.h>
#include <wincrypt.h>
#include <vector>

inline std::string makeCoverDataUri(const std::vector<BYTE>& bytes,UINT maxEdge=128,size_t maxUri=220000){
    if(bytes.empty()||bytes.size()>3u*1024*1024)return {};
    try{
        ComPtr<IWICImagingFactory> factory;
        if(FAILED(CoCreateInstance(CLSID_WICImagingFactory,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&factory))))return {};
        ComPtr<IWICStream> inStream;
        if(FAILED(factory->CreateStream(&inStream)))return {};
        std::vector<BYTE>copy=bytes;
        if(FAILED(inStream->InitializeFromMemory(copy.data(),(DWORD)copy.size())))return {};
        ComPtr<IWICBitmapDecoder> decoder;
        if(FAILED(factory->CreateDecoderFromStream(inStream.Get(),nullptr,WICDecodeMetadataCacheOnLoad,&decoder)))return {};
        ComPtr<IWICBitmapFrameDecode> frame;
        if(FAILED(decoder->GetFrame(0,&frame)))return {};
        UINT w=0,h=0;if(FAILED(frame->GetSize(&w,&h))||!w||!h||w>8192||h>8192)return {};
        double scale=std::min(1.0,std::min((double)maxEdge/w,(double)maxEdge/h));
        UINT tw=std::max(1u,(UINT)std::lround(w*scale)),th=std::max(1u,(UINT)std::lround(h*scale));
        ComPtr<IWICBitmapScaler> scaler;if(FAILED(factory->CreateBitmapScaler(&scaler))||FAILED(scaler->Initialize(frame.Get(),tw,th,WICBitmapInterpolationModeFant)))return {};
        ComPtr<IWICFormatConverter> converter;if(FAILED(factory->CreateFormatConverter(&converter))||FAILED(converter->Initialize(scaler.Get(),GUID_WICPixelFormat32bppBGRA,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom)))return {};
        std::vector<BYTE> pixels((size_t)tw*th*4);
        if(FAILED(converter->CopyPixels(nullptr,tw*4,(UINT)pixels.size(),pixels.data())))return {};
        ComPtr<IWICBitmap> bitmap;
        if(FAILED(factory->CreateBitmapFromMemory(tw,th,GUID_WICPixelFormat32bppBGRA,tw*4,(UINT)pixels.size(),pixels.data(),&bitmap)))return {};
        ComPtr<IStream> outStream;if(FAILED(CreateStreamOnHGlobal(nullptr,TRUE,&outStream)))return {};
        ComPtr<IWICBitmapEncoder> encoder;if(FAILED(factory->CreateEncoder(GUID_ContainerFormatPng,nullptr,&encoder))||FAILED(encoder->Initialize(outStream.Get(),WICBitmapEncoderNoCache)))return {};
        ComPtr<IWICBitmapFrameEncode> outFrame;if(FAILED(encoder->CreateNewFrame(&outFrame,nullptr))||FAILED(outFrame->Initialize(nullptr)))return {};
        if(FAILED(outFrame->SetSize(tw,th)))return {};
        WICPixelFormatGUID fmt=GUID_WICPixelFormat32bppBGRA;if(FAILED(outFrame->SetPixelFormat(&fmt)))return {};
        if(FAILED(outFrame->WriteSource(bitmap.Get(),nullptr))||FAILED(outFrame->Commit())||FAILED(encoder->Commit()))return {};
        STATSTG stat={};if(FAILED(outStream->Stat(&stat,STATFLAG_NONAME)))return {};
        size_t size=(size_t)stat.cbSize.QuadPart;if(size<24||size>maxUri)return {};
        HGLOBAL mem=nullptr;if(FAILED(GetHGlobalFromStream(outStream.Get(),&mem))||!mem)return {};
        void*raw=GlobalLock(mem);if(!raw)return {};
        std::string b64;DWORD needed=0;
        CryptBinaryToStringA((const BYTE*)raw,(DWORD)size,CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF,nullptr,&needed);
        if(needed){b64.resize(needed);if(!CryptBinaryToStringA((const BYTE*)raw,(DWORD)size,CRYPT_STRING_BASE64|CRYPT_STRING_NOCRLF,&b64[0],&needed)){b64.clear();}else{while(!b64.empty()&&b64.back()=='\0')b64.pop_back();}}
        GlobalUnlock(mem);
        if(b64.empty())return {};
        std::string uri="data:image/png;base64,"+b64;
        if(uri.size()>maxUri)return {};
        return uri;
    }catch(...){return {};}
}
