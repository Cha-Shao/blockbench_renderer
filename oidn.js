import * as T from 'three';
import { initUNetFromBuffer } from 'oidn-webgpu';
import weights from 'oidn-small-weights';
import { traceGuides } from './ray-guides.js';
import { readFloatTarget } from './gpu-readback.js';

function flipRows(input,width,height){const output=new Float32Array(input.length),stride=width*4;for(let y=0;y<height;y++)output.set(input.subarray(y*stride,(y+1)*stride),(height-y-1)*stride);return output;}
export class SmallOIDN {
  constructor(onState=()=>{}){this.onState=onState;this.epoch=0;this.busy=false;this.disposed=false;}
  cancel(){++this.epoch;this.abort?.();this.abort=null;this.texture?.dispose();this.texture=null;this.busy=false;this.error=null;this.onState('idle');}
  clearGuides(){this.guides=null;}
  async model(){
    if(!this.modelPromise)this.modelPromise=(async()=>{
      if(!navigator.gpu)throw Error('当前环境不支持 WebGPU');
      const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});if(!adapter)throw Error('没有可用的 WebGPU 设备');
      if(this.disposed)throw Error('渲染窗口已关闭');
      const keys=['maxComputeWorkgroupStorageSize','maxComputeWorkgroupsPerDimension','maxStorageBufferBindingSize','maxBufferSize','maxComputeWorkgroupSizeX','maxComputeInvocationsPerWorkgroup'];
      const device=await adapter.requestDevice({requiredFeatures:adapter.features.has('shader-f16')?['shader-f16']:[],requiredLimits:Object.fromEntries(keys.map(k=>[k,adapter.limits[k]]))});this.device=device;
      if(this.disposed){device.destroy();throw Error('渲染窗口已关闭');}
      const binary=atob(weights),bytes=Uint8Array.from(binary,c=>c.charCodeAt(0));
      const model=await initUNetFromBuffer(bytes.buffer,{device},{hdr:true,aux:true,precision:'auto',maxTileSize:256,dynamicTile:false});
      if(this.disposed){model.dispose();device.destroy();throw Error('渲染窗口已关闭');}
      this.unet=model;return model;
    })();
    return this.modelPromise;
  }
  async inputs(session,valid=()=>true){
    const {renderer,scene,camera,width,height}=session;
    const key=JSON.stringify([width,height,camera.matrixWorld.elements,camera.projectionMatrix.elements,camera.bokehSize||0,camera.focusDistance||0]);
    const data=await readFloatTarget(renderer,session.pathTracer.target,0,valid);
    const color={data:flipRows(data,width,height),width,height};
    if(!valid())throw Error('降噪已取消');
    if(this.guides?.scene===scene&&this.guides.key===key)return {color,...this.guides.input};
    const g=await traceGuides(session,valid);
    if(!valid())throw Error('降噪已取消');
    const input={albedo:{data:flipRows(g.albedo,width,height),width,height},normal:{data:flipRows(g.normal,width,height),width,height}};
    this.guides={scene,key,input,samples:g.samples};return {color,...input};
  }
  async run(session){
    if(this.busy||this.texture||this.error||this.disposed)return;
    const epoch=++this.epoch;this.busy=true;this.onState('loading');
    const valid=()=>!this.disposed&&epoch===this.epoch;
    const fail=reason=>{if(!valid())return;this.busy=false;this.abort=null;this.error=String(reason?.message||reason);this.onState('error',this.error);};
    try{
      const model=await this.model();if(!valid())return;
      this.onState('running');const input=await this.inputs(session,valid);if(!valid())return;
      this.abort=model.tileExecute({...input,scheduling:'event-loop',done:output=>{
        if(!valid())return;
        // OIDN's CPU HDR API writes opaque alpha. Preserve the path tracer's original transparency.
        for(let i=3;i<output.data.length;i+=4)output.data[i]=input.color.data[i];
        const texture=new T.DataTexture(flipRows(output.data,output.width,output.height),output.width,output.height,T.RGBAFormat,T.FloatType);
        texture.minFilter=texture.magFilter=T.NearestFilter;texture.needsUpdate=true;
        this.texture=texture;this.busy=false;this.abort=null;this.onState('ready');session.redraw();
      },error:fail});
    }catch(error){fail(error);}
  }
  dispose(){this.cancel();this.clearGuides();this.disposed=true;this.unet?.dispose();this.device?.destroy();}
}
