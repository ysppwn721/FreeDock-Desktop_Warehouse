#pragma once
#include "render.h"

enum class DockGlyph {Start,Warehouse,Launchpad};

// Reuse vector geometry and one brush. No raster upscaling or per-frame assets.
struct DockArtwork {
    ComPtr<ID2D1PathGeometry> whale,fin;
    ComPtr<ID2D1LinearGradientBrush> blue;

    void prepare(Surface&s){
        if(blue)return;
        check(s.g.d2factory->CreatePathGeometry(&whale));
        ComPtr<ID2D1GeometrySink> sink;
        check(whale->Open(&sink));
        sink->BeginFigure(D2D1::Point2F(4.8f,18.2f),D2D1_FIGURE_BEGIN_FILLED);
        auto curve=[&](float x1,float y1,float x2,float y2,float x,float y){sink->AddBezier(D2D1::BezierSegment(D2D1::Point2F(x1,y1),D2D1::Point2F(x2,y2),D2D1::Point2F(x,y)));};
        curve(4.9f,13.7f,10.6f,12.8f,14.9f,14.6f);
        curve(18.1f,15.9f,20.3f,18.3f,23.0f,17.0f);
        curve(24.7f,16.1f,25.0f,13.9f,24.2f,12.6f);
        curve(26.1f,12.3f,27.5f,13.0f,28.0f,14.2f);
        curve(29.0f,13.3f,29.1f,11.5f,28.6f,10.5f);
        curve(30.3f,12.1f,30.1f,15.2f,28.6f,17.5f);
        curve(26.2f,22.1f,21.7f,25.0f,15.1f,25.0f);
        curve(9.1f,25.0f,4.4f,22.5f,4.8f,18.2f);
        sink->EndFigure(D2D1_FIGURE_END_CLOSED);check(sink->Close());
        check(s.g.d2factory->CreatePathGeometry(&fin));sink.Reset();check(fin->Open(&sink));
        sink->BeginFigure(D2D1::Point2F(14.8f,19.5f),D2D1_FIGURE_BEGIN_FILLED);
        curve(17.0f,20.0f,18.4f,21.1f,20.5f,20.6f);
        curve(19.6f,23.1f,16.9f,23.6f,14.8f,19.5f);
        sink->EndFigure(D2D1_FIGURE_END_CLOSED);check(sink->Close());
        D2D1_GRADIENT_STOP stops[]={{0,color(.39f,.76f,.97f)},{.52f,color(.22f,.61f,.92f)},{1,color(.20f,.45f,.81f)}};
        ComPtr<ID2D1GradientStopCollection> collection;
        check(s.dc->CreateGradientStopCollection(stops,3,&collection));
        check(s.dc->CreateLinearGradientBrush(D2D1::LinearGradientBrushProperties(D2D1::Point2F(4,1),D2D1::Point2F(28,31)),collection.Get(),&blue));
    }

    void draw(Surface&s,D2D1_RECT_F r,DockGlyph glyph){
        prepare(s);D2D1::Matrix3x2F previous;s.dc->GetTransform(&previous);
        s.dc->SetTransform(D2D1::Matrix3x2F::Scale((r.right-r.left)/32,(r.bottom-r.top)/32)*D2D1::Matrix3x2F::Translation(r.left,r.top)*previous);
        s.fillRaw(box(1,2,30,29),color(.12f,.35f,.56f,.15f),7.5f);
        s.dc->FillRoundedRectangle(D2D1::RoundedRect(box(1,.5f,30,30),7.5f,7.5f),blue.Get());
        s.strokeRaw(box(1.4f,.9f,29.2f,29.2f),color(1,1,1,.55f),7.1f,.7f);
        s.strokeRaw(box(2.1f,1.6f,27.8f,27.8f),color(1,1,1,.12f),6.5f,.6f);
        if(glyph==DockGlyph::Warehouse){
            s.brush->SetColor(color(.98f,1,1));s.dc->FillGeometry(whale.Get(),s.brush.Get());
            s.brush->SetColor(color(.63f,.85f,.98f));s.dc->FillGeometry(fin.Get(),s.brush.Get());
            s.brush->SetColor(color(.16f,.37f,.55f));s.dc->FillEllipse(D2D1::Ellipse(D2D1::Point2F(9.0f,17.9f),.8f,.8f),s.brush.Get());
            s.lineRaw(5.3f,20.4f,8.0f,20.4f,color(.34f,.63f,.79f,.6f),.7f);
            s.lineRaw(11.6f,12.0f,11.6f,9.2f,color(1,1,1,.88f),1.2f);
            s.lineRaw(11.6f,9.2f,9.6f,7.7f,color(1,1,1,.88f),1.2f);
            s.lineRaw(11.6f,9.2f,13.5f,7.7f,color(1,1,1,.88f),1.2f);
            s.brush->SetColor(color(1,1,1,.8f));s.dc->FillEllipse(D2D1::Ellipse(D2D1::Point2F(7.4f,10.3f),.65f,.65f),s.brush.Get());
        }else if(glyph==DockGlyph::Launchpad){
            for(int row=0;row<3;++row)for(int col=0;col<3;++col){
                auto tile=box(7.3f+col*6.1f,6.8f+row*6.1f,5.2f,5.2f);
                s.fillRaw(tile,color(.98f,1,1,1-row*.035f),1.25f);
            }
        }else{
            for(int row=0;row<2;++row)for(int col=0;col<2;++col){auto pane=box(7.0f+col*9.7f,6.5f+row*9.7f,8.2f,8.2f);s.fillRaw(pane,color(.98f,1,1,row?.95f:1),.55f);}
        }
        s.dc->SetTransform(previous);
    }
};
