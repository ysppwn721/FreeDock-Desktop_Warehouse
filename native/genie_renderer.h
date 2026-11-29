#pragma once
#include "render.h"
#include <d3dcompiler.h>

// One inverse-mapped GPU surface: no strips, overlapping rows or mesh seams.
// Derivatives measure edge coverage in physical pixels for every frame.
class GenieRenderer {
    ComPtr<ID3D11Device> device;ComPtr<ID3D11DeviceContext> context;
    ComPtr<ID3D11VertexShader> vertex;ComPtr<ID3D11PixelShader> pixel;
    ComPtr<ID3D11Buffer> constants;ComPtr<ID3D11SamplerState> sampler;
    ComPtr<ID3D11ShaderResourceView> image;ComPtr<ID3D11BlendState> blend;
public:
    struct Params{float viewport[4],source[4],destination[4],motion[4];};
    GenieRenderer(ID3D11Device*d):device(d){
        device->GetImmediateContext(&context);
        const char*shader=R"(
cbuffer Parameters:register(b0){float4 viewport;float4 source;float4 destination;float4 motion;}
Texture2D windowImage:register(t0);SamplerState imageSampler:register(s0);
float4 vs(uint id:SV_VertexID):SV_Position {float2 p=float2((id<<1)&2,id&2);return float4(p*float2(2,-2)+float2(-1,1),0,1);}
float4 ps(float4 position:SV_Position):SV_Target {
    float2 pixelPosition=position.xy;float4 src=source,dst=destination;
    // Rotate geometry into the same downward deformation. Rotate UVs back so
    // text and window content stay upright, including at intermediate frames.
    if(motion.y>.5&&motion.y<1.5){
        pixelPosition=float2(position.y,viewport.x-position.x);
        src=float4(source.y,viewport.x-source.x-source.z,source.w,source.z);
        dst=float4(destination.y,viewport.x-destination.x-destination.z,destination.w,destination.z);
    }else if(motion.y>=1.5){
        pixelPosition=float2(viewport.y-position.y,position.x);
        src=float4(viewport.y-source.y-source.w,source.x,source.w,source.z);
        dst=float4(viewport.y-destination.y-destination.w,destination.x,destination.w,destination.z);
    }
    float t=saturate(motion.x),p=t*t*(3-2*t);
    float top=lerp(src.y,dst.y,p),height=max(1,lerp(src.w,dst.w,p));
    float v=(pixelPosition.y-top)/height;
    float q=saturate(p*1.45-(1-saturate(v))*.45);q=q*q*(3-2*q);
    float width=max(1,lerp(src.z,dst.z,q));
    float center=lerp(src.x+src.z*.5,dst.x+dst.z*.5,q);
    float u=(pixelPosition.x-center)/width+.5;
    float2 uv=motion.y>.5?(motion.y<1.5?float2(1-v,u):float2(v,1-u)):float2(u,v);
    float2 footprint=max(fwidth(uv),float2(.000001,.000001));
    float2 distance=min(uv,1-uv);
    float coverage=saturate(distance.x/footprint.x+.5)*saturate(distance.y/footprint.y+.5);
    float alpha=(1-smoothstep(.96,1,t))*coverage;
    return windowImage.SampleGrad(imageSampler,saturate(uv),ddx(uv),ddy(uv))*alpha;
})";
        ComPtr<ID3DBlob>code,errors;check(D3DCompile(shader,strlen(shader),nullptr,nullptr,nullptr,"vs","vs_4_0",D3DCOMPILE_OPTIMIZATION_LEVEL3,0,&code,&errors));check(device->CreateVertexShader(code->GetBufferPointer(),code->GetBufferSize(),nullptr,&vertex));
        check(D3DCompile(shader,strlen(shader),nullptr,nullptr,nullptr,"ps","ps_4_0",D3DCOMPILE_OPTIMIZATION_LEVEL3,0,&code,&errors));check(device->CreatePixelShader(code->GetBufferPointer(),code->GetBufferSize(),nullptr,&pixel));
        D3D11_BUFFER_DESC buffer={};buffer.ByteWidth=sizeof(Params);buffer.Usage=D3D11_USAGE_DEFAULT;buffer.BindFlags=D3D11_BIND_CONSTANT_BUFFER;check(device->CreateBuffer(&buffer,nullptr,&constants));
        D3D11_SAMPLER_DESC sample={};sample.Filter=D3D11_FILTER_ANISOTROPIC;sample.MaxAnisotropy=8;sample.AddressU=sample.AddressV=sample.AddressW=D3D11_TEXTURE_ADDRESS_CLAMP;sample.MaxLOD=D3D11_FLOAT32_MAX;check(device->CreateSamplerState(&sample,&sampler));
        D3D11_BLEND_DESC desc={};desc.RenderTarget[0].RenderTargetWriteMask=D3D11_COLOR_WRITE_ENABLE_ALL;check(device->CreateBlendState(&desc,&blend));
    }
    void upload(const Screenshot&shot){
        image.Reset();D3D11_TEXTURE2D_DESC desc={};desc.Width=shot.w;desc.Height=shot.h;desc.Format=DXGI_FORMAT_B8G8R8A8_UNORM;desc.MipLevels=1;desc.ArraySize=1;desc.SampleDesc.Count=1;desc.Usage=D3D11_USAGE_IMMUTABLE;desc.BindFlags=D3D11_BIND_SHADER_RESOURCE;
        D3D11_SUBRESOURCE_DATA data={shot.pixels.data(),(UINT)shot.w*4,0};ComPtr<ID3D11Texture2D>texture;check(device->CreateTexture2D(&desc,&data,&texture));check(device->CreateShaderResourceView(texture.Get(),nullptr,&image));
    }
    void releaseImage(){image.Reset();}
    void useImage(ID3D11ShaderResourceView* content){image=content;}
    void draw(ID3D11Texture2D*target,const Params&p){
        ComPtr<ID3D11RenderTargetView>view;check(device->CreateRenderTargetView(target,nullptr,&view));float clear[4]={};context->ClearRenderTargetView(view.Get(),clear);
        context->UpdateSubresource(constants.Get(),0,nullptr,&p,0,0);ID3D11RenderTargetView*rt=view.Get();context->OMSetRenderTargets(1,&rt,nullptr);context->OMSetBlendState(blend.Get(),nullptr,~0u);
        D3D11_VIEWPORT viewport={0,0,p.viewport[0],p.viewport[1],0,1};context->RSSetViewports(1,&viewport);context->RSSetState(nullptr);context->IASetInputLayout(nullptr);context->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        context->VSSetShader(vertex.Get(),nullptr,0);context->PSSetShader(pixel.Get(),nullptr,0);ID3D11Buffer*b=constants.Get();context->PSSetConstantBuffers(0,1,&b);ID3D11SamplerState*s=sampler.Get();context->PSSetSamplers(0,1,&s);ID3D11ShaderResourceView*v=image.Get();context->PSSetShaderResources(0,1,&v);context->Draw(3,0);
        v=nullptr;context->PSSetShaderResources(0,1,&v);context->OMSetRenderTargets(0,nullptr,nullptr);
    }
};
