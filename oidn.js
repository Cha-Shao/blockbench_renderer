import { OIDNDenoiser } from 'three-gpu-pathtracer/webgpu';
import { initUNetFromBuffer } from 'oidn-webgpu';
import weights from 'oidn-demo-weights';

// Use the upstream denoiser, its ray-traced auxiliary buffers, and the exact HDR
// guided model used by the official depth-of-field demo. No CPU image transfer.
export class EmbeddedOIDN extends OIDNDenoiser {
  constructor(onState=()=>{}){
    super({auxWeightsUrl:'embedded',maxTileSize:512,dynamicTile:false,initUNetFromURL:async(_url,gpu,opts)=>{
      onState('loading');const b=Uint8Array.from(atob(weights),c=>c.charCodeAt(0));
      const model=await initUNetFromBuffer(b.buffer,gpu,{...opts,precision:'auto'});
      return {dispose:()=>model.dispose(),tileExecute:input=>{
        onState('running');
        return model.tileExecute({...input,scheduling:'event-loop',error:error=>{
          this._running=false;this._failed=true;this.dispatchEvent({type:'error',error});
        }});
      }};
    }});
    this.onState=onState;
  }
  reset(){++this._requestId;super.reset();this.onState?.('idle');}
  denoise(color,albedo,normal){this.originalColor=color;return super.denoise(color,albedo,normal);}
  // Preserve the path tracer's exact alpha even if an OIDN version writes an
  // opaque alpha channel. Upstream's RGB filter and aux unpack stay unchanged.
  _copyOutputToTexture(output,width,height){
    super._copyOutputToTexture(output,width,height);
    const renderer=this.renderer,device=renderer.backend.device;
    renderer.initTexture(this.originalColor);
    const source=renderer.backend.get(this.originalColor).texture;
    if(!this._alphaPipeline){
      this._alphaPipeline=device.createComputePipeline({layout:'auto',compute:{module:device.createShaderModule({code:`
        @group(0) @binding(0) var<storage,read> rgb:array<vec4f>;
        @group(0) @binding(1) var original:texture_2d<f32>;
        @group(0) @binding(2) var dest:texture_storage_2d<rgba16float,write>;
        @compute @workgroup_size(8,8) fn main(@builtin(global_invocation_id) id:vec3u){
          let s=textureDimensions(dest);if(any(id.xy>=s)){return;}
          let a=textureLoad(original,vec2i(id.xy),0).a;
          textureStore(dest,vec2i(id.xy),vec4f(rgb[id.y*s.x+id.x].rgb,a));
        }`}),entryPoint:'main'}});
    }
    const group=device.createBindGroup({layout:this._alphaPipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:output.data}},{binding:1,resource:source.createView()},{binding:2,resource:this._rawTexture.createView()}]});
    const encoder=device.createCommandEncoder(),pass=encoder.beginComputePass();pass.setPipeline(this._alphaPipeline);pass.setBindGroup(0,group);pass.dispatchWorkgroups(Math.ceil(width/8),Math.ceil(height/8));pass.end();device.queue.submit([encoder.finish()]);
  }
}
