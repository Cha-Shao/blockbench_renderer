import * as T from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { readFloatTarget } from './gpu-readback.js';

const vertex='varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}';
const target=()=>new T.WebGLRenderTarget(1,1,{type:T.FloatType,minFilter:T.NearestFilter,magFilter:T.NearestFilter,depthBuffer:false});
const material=(uniforms,fragmentShader,options={})=>new T.ShaderMaterial({uniforms,vertexShader:vertex,fragmentShader,depthTest:false,depthWrite:false,toneMapped:false,...options});
// Pixel convergence uses two independent checkpoint comparisons after a
// minimum of 64 sweeps. A stencil mask rejects frozen fragments *before*
// the expensive path shader, avoiding additional sampler uniforms.
export class AdaptiveTiles {
  constructor(renderer){
    this.renderer=renderer;this.snapshot=target();this.stats=target();this.masks=[target(),target()];this.maskIndex=0;this.epoch=0;
    this.copy=new FullScreenQuad(material({image:{value:null}},'uniform sampler2D image;varying vec2 vUv;void main(){gl_FragColor=texture2D(image,vUv);}'));
    this.converge=new FullScreenQuad(material({current:{value:null},previous:{value:null},oldMask:{value:null},allowFreeze:{value:false}},`
      uniform sampler2D current,previous,oldMask;uniform bool allowFreeze;
      void main(){
        ivec2 p=ivec2(gl_FragCoord.xy);vec4 old=texelFetch(oldMask,p,0);
        if(old.r>0.5){gl_FragColor=old;return;}
        vec4 a=texelFetch(current,p,0),b=texelFetch(previous,p,0);
        a.rgb*=a.a;b.rgb*=b.a;
        vec4 delta=abs(a-b)/(vec4(0.1)+max(abs(a),abs(b)));
        float d=max(max(delta.r,delta.g),max(delta.b,delta.a));
        if(isnan(d)||isinf(d))d=1.0;
        float streak=d<.012?min(2.0,old.g+1.0):0.0;
        gl_FragColor=vec4(allowFreeze&&streak>=2.0?1.0:0.0,streak,d,1.0);
      }`));
    this.reduce=new FullScreenQuad(material({mask:{value:null},size:{value:new T.Vector2()},tileSize:{value:new T.Vector2()},blocks:{value:new T.Vector2()}},`
      uniform sampler2D mask;uniform vec2 size,tileSize,blocks;
      void main(){
        vec2 p=floor(gl_FragCoord.xy),tile=floor(p/blocks),block=p-tile*blocks;
        vec2 origin=tile*tileSize+block*16.0,limit=min((tile+1.0)*tileSize,size);
        float frozen=0.0,count=0.0;
        for(int y=0;y<16;y++)for(int x=0;x<16;x++){
          vec2 px=origin+vec2(float(x),float(y));
          if(px.x>=limit.x||px.y>=limit.y)continue;
          frozen+=step(.5,texelFetch(mask,ivec2(px),0).r);count+=1.0;
        }
        gl_FragColor=vec4(frozen,count,0.0,1.0);
      }`));
    this.stencil=new FullScreenQuad(material({mask:{value:null}},'uniform sampler2D mask;void main(){if(texelFetch(mask,ivec2(gl_FragCoord.xy),0).r<.5)discard;gl_FragColor=vec4(0.0);}',{colorWrite:false,stencilWrite:true,stencilRef:1,stencilFunc:T.AlwaysStencilFunc,stencilZPass:T.ReplaceStencilOp}));
    this.reset();
  }
  reset(){this.epoch++;this.pending=null;this.hasPrevious=false;this.grid=0;this.last=0;this.frozen=new Set();this.frozenPixels=0;this.mask=null;this.maskIndex=0;}
  draw(fn){
    const r=this.renderer,old=r.getRenderTarget(),auto=r.autoClear,scissor=r.getScissorTest(),viewport=r.getViewport(new T.Vector4()),rect=r.getScissor(new T.Vector4());
    try{r.autoClear=false;r.setScissorTest(false);fn();}
    finally{r.setViewport(viewport);r.setScissor(rect);r.setRenderTarget(old);r.setScissorTest(scissor);r.autoClear=auto;}
  }
  applyStencil(tracer,mask){
    const r=this.renderer,t=tracer._primaryTarget,oldViewport=t.viewport.clone(),oldScissor=t.scissorTest;
    try{
      t.viewport.set(0,0,t.width,t.height);t.scissorTest=false;
      this.draw(()=>{r.setRenderTarget(t);r.setScissorTest(false);r.state.buffers.stencil.setMask(0xff);r.clear(false,false,true);this.stencil.material.uniforms.mask.value=mask;this.stencil.render(r);});
    }finally{t.viewport.copy(oldViewport);t.scissorTest=oldScissor;}
    const m=tracer.material;m.stencilWrite=true;m.stencilRef=0;m.stencilFunc=T.EqualStencilFunc;m.stencilZPass=T.KeepStencilOp;m.stencilFail=T.KeepStencilOp;m.stencilZFail=T.KeepStencilOp;
  }
  inspect(pt,samples){
    const tracer=pt._pathTracer,grid=pt.tiles.x;
    if(this.pending||samples<32||samples%16||samples===this.last)return;
    this.last=samples;
    const w=pt.target.width,h=pt.target.height;
    if(this.grid!==grid||this.snapshot.width!==w||this.snapshot.height!==h){
      this.hasPrevious=false;this.grid=grid;this.frozen.clear();this.frozenPixels=0;this.snapshot.setSize(w,h);this.masks.forEach(t=>t.setSize(w,h));
    }
    const tw=Math.ceil(w/grid),th=Math.ceil(h/grid),bx=Math.ceil(tw/16),by=Math.ceil(th/16),rw=bx*grid,rh=by*grid;
    this.stats.setSize(rw,rh);
    const r=this.renderer,epoch=this.epoch,hadPrevious=this.hasPrevious,oldMask=this.masks[this.maskIndex],nextMask=this.masks[1-this.maskIndex];
    this.draw(()=>{
      if(!hadPrevious){r.setRenderTarget(oldMask);const old=r.getClearColor(new T.Color()),alpha=r.getClearAlpha();r.setClearColor(0,0);r.clearColor();r.setClearColor(old,alpha);}
      else{
        const u=this.converge.material.uniforms;u.current.value=pt.target.texture;u.previous.value=this.snapshot.texture;u.oldMask.value=oldMask.texture;u.allowFreeze.value=samples>=64;
        r.setRenderTarget(nextMask);this.converge.render(r);
        const v=this.reduce.material.uniforms;v.mask.value=nextMask.texture;v.size.value.set(w,h);v.tileSize.value.set(tw,th);v.blocks.value.set(bx,by);r.setRenderTarget(this.stats);this.reduce.render(r);
      }
      this.copy.material.uniforms.image.value=pt.target.texture;r.setRenderTarget(this.snapshot);this.copy.render(r);
    });
    this.hasPrevious=true;if(!hadPrevious)return;
    this.maskIndex=1-this.maskIndex;
    const valid=()=>this.epoch===epoch;
    this.pending=(async()=>{
      try{
        const current=await readFloatTarget(r,this.stats,0,valid);if(!valid())return;
        const frozen=new Uint32Array(grid*grid),count=new Uint32Array(grid*grid);
        for(let y=0;y<rh;y++)for(let x=0;x<rw;x++){
          const id=(grid-1-Math.floor(y/by))*grid+Math.floor(x/bx),i=(y*rw+x)*4;frozen[id]+=current[i];count[id]+=current[i+1];
        }
        this.frozenPixels=frozen.reduce((a,b)=>a+b,0);
        for(let i=0;i<grid*grid;i++)if(count[i]&&frozen[i]===count[i])this.frozen.add(i);
        tracer.adaptiveSkip=this.frozen;
        if(this.frozenPixels){
          this.mask=nextMask.texture;tracer.adaptiveMask=this.mask;
          this.applyStencil(tracer,this.mask);
        }
      }catch(e){if(valid()){console.warn('Adaptive readback unavailable:',e.message);this.reset();tracer.adaptiveSkip=null;tracer.adaptiveMask=null;tracer.material.stencilWrite=false;}}
      finally{if(valid())this.pending=null;}
    })();
  }
  dispose(){this.reset();this.snapshot.dispose();this.stats.dispose();this.masks.forEach(t=>t.dispose());for(const q of [this.copy,this.converge,this.reduce,this.stencil]){q.material.dispose();q.dispose();}}
}
