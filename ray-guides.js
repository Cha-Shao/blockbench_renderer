import * as T from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { readFloatTarget } from './gpu-readback.js';
import { BVHShaderGLSL } from 'three-mesh-bvh';
import { camera_struct } from 'three-gpu-pathtracer/src/shader/structs/camera_struct.glsl.js';
import { texture_sample_functions } from 'three-gpu-pathtracer/src/shader/common/texture_sample_functions.glsl.js';
import { util_functions } from 'three-gpu-pathtracer/src/shader/common/util_functions.glsl.js';
import { math_functions } from 'three-gpu-pathtracer/src/shader/common/math_functions.glsl.js';
import { shape_sampling_functions } from 'three-gpu-pathtracer/src/shader/sampling/shape_sampling_functions.glsl.js';
import { pcg_functions } from 'three-gpu-pathtracer/src/shader/rand/pcg.glsl.js';
import { camera_util_functions } from 'three-gpu-pathtracer/src/materials/pathtracing/glsl/camera_util_functions.glsl.js';

const guidePrefix=`
#define RAY_OFFSET 1e-4
#define INFINITY 1e20
precision highp usampler2D;
precision highp sampler2DArray;
#include <common>
${BVHShaderGLSL.common_functions}
${BVHShaderGLSL.bvh_struct_definitions}
${BVHShaderGLSL.bvh_ray_functions}
${camera_struct}
${pcg_functions}
#define rand(v) pcgRand()
#define rand2(v) pcgRand2()
#define rand3(v) pcgRand3()
${texture_sample_functions}
${util_functions}
${math_functions}
${shape_sampling_functions}
uniform BVH bvh;
uniform sampler2DArray attributesArray;
uniform usampler2D materialIndexAttribute;
uniform sampler2D materials;
uniform sampler2DArray textures;
uniform bool cameraMayBeInFog;
uniform int fogBoxCount;
uniform mat4 fogBoxInverse[16];
uniform int fogBoxMaterial[16];
uniform mat4 cameraWorldMatrix;
uniform mat4 invProjectionMatrix;
uniform PhysicalCamera physicalCamera;
uniform vec2 resolution;
uniform int seed;
varying vec2 vUv;
struct Ray{vec3 origin;vec3 direction;};
struct SurfaceHit{uvec4 faceIndices;vec3 barycoord;vec3 faceNormal;float side;float dist;};
${camera_util_functions}
mat3 readTextureTransform(sampler2D tex,uint index){
  vec4 a=texelFetch1D(tex,index),b=texelFetch1D(tex,index+1u);
  return mat3(vec3(a.r,b.r,0),vec3(a.g,b.g,0),vec3(a.b,b.b,1));
}
bool firstHit(Ray ray,inout SurfaceHit hit){
  return bvhIntersectFirstHit(bvh,ray.origin,ray.direction,hit.faceIndices,hit.faceNormal,hit.barycoord,hit.side,hit.dist);
}
float initialFog(Ray ray,out vec3 color){
  #if FEATURE_FOG
  if(cameraMayBeInFog){
    if(fogBoxCount>=0){
      for(int i=0;i<16;i++){if(i>=fogBoxCount)break;if(all(lessThan(abs((fogBoxInverse[i]*vec4(ray.origin,1.0)).xyz),vec3(.5)))){uint base=uint(fogBoxMaterial[i])*45u;color=texelFetch1D(materials,base).rgb;return texelFetch1D(materials,base+13u).g;}}
      color=vec3(0.0);return 0.0;
    }
    ray.direction=-ray.direction;
    SurfaceHit hit;
    for(int i=0;i<30;i++){
      if(!firstHit(ray,hit))break;
      uint base=uTexelFetch1D(materialIndexAttribute,hit.faceIndices.x).r*45u;
      if((int(texelFetch1D(materials,base+14u).b)&4)!=0){
        color=texelFetch1D(materials,base).rgb;
        return hit.side==-1.0?texelFetch1D(materials,base+13u).g:0.0;
      }
      ray.origin=stepRayOrigin(ray.origin,ray.direction,-hit.faceNormal,hit.dist);
    }
  }
  #endif
  color=vec3(0.0);return 0.0;
}
`;

const vertex='varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}';
const target=(w,h)=>new T.WebGLRenderTarget(w,h,{count:2,type:T.FloatType,minFilter:T.NearestFilter,magFilter:T.NearestFilter,depthBuffer:false});
const guideMain=`
layout(location=0) out vec4 guideAlbedo;
layout(location=1) out vec4 guideNormal;
void main(){
  rng_initialize(gl_FragCoord.xy,seed);
  Ray ray=getCameraRay();
  guideAlbedo=vec4(0,0,0,1);
  guideNormal=vec4(.5,.5,.5,1);
  SurfaceHit hit;
  vec3 fogColor;float fogDensity=initialFog(ray,fogColor);
  for(int i=0;i<48;i++){
    bool found=firstHit(ray,hit);
    #if FEATURE_FOG
    if(fogDensity>0.0&&-log(max(1e-12,rand(1)))/fogDensity+RAY_OFFSET<(found?hit.dist:INFINITY)){guideAlbedo.rgb=fogColor;break;}
    #endif
    if(!found)break;
    uint mi=uTexelFetch1D(materialIndexAttribute,hit.faceIndices.x).r;
    uint base=mi*45u;
    vec4 s0=texelFetch1D(materials,base),s13=texelFetch1D(materials,base+13u),s14=texelFetch1D(materials,base+14u);
    int flags=int(s14.b);
    #if FEATURE_FOG
    if((flags&4)!=0){
      fogColor=s0.rgb;fogDensity=hit.side==1.0?s13.g:0.0;
      ray.origin=stepRayOrigin(ray.origin,ray.direction,-hit.faceNormal,hit.dist);continue;
    }
    #endif
    vec2 uv=textureSampleBarycoord(attributesArray,ATTR_UV,hit.barycoord,hit.faceIndices.xyz).xy;
    vec4 albedo=vec4(s0.rgb,s13.g);
    if(s0.a>=0.0)albedo*=texture2D(textures,vec3((readTextureTransform(materials,base+15u)*vec3(uv,1.0)).xy,s0.a));
    if((flags&1)!=0)albedo*=textureSampleBarycoord(attributesArray,ATTR_COLOR,hit.barycoord,hit.faceIndices.xyz);
    if(s13.r>=0.0)albedo.a*=texture2D(textures,vec3(uv,s13.r)).r;
    if((s13.a!=0.0&&hit.side!=s13.a)||(s13.b!=0.0?albedo.a<s13.b:(s14.a!=0.0&&albedo.a<rand(3)))){
      ray.origin=stepRayOrigin(ray.origin,ray.direction,-hit.faceNormal,hit.dist);continue;
    }
    vec3 n=(flags&2)!=0?hit.faceNormal:normalize(textureSampleBarycoord(attributesArray,ATTR_NORMAL,hit.barycoord,hit.faceIndices.xyz).xyz)*hit.side;
    vec4 s4=texelFetch1D(materials,base+4u);
    if(s4.r>=0.0){
      vec4 tangent=textureSampleBarycoord(attributesArray,ATTR_TANGENT,hit.barycoord,hit.faceIndices.xyz);
      if(length(tangent.xyz)>0.0){
        vec3 t=normalize(tangent.xyz);
        vec3 tn=texture2D(textures,vec3((readTextureTransform(materials,base+25u)*vec3(uv,1.0)).xy,s4.r)).xyz*2.0-1.0;
        tn.xy*=s4.gb;n=normalize(mat3(t,normalize(cross(n,t)*tangent.w),n)*tn);
      }
    }
    guideAlbedo.rgb=clamp(albedo.rgb,0.0,1.0);
    // OIDN browser input uses encoded [0,1] normals. Do not normalize
    // the *averaged* normal: its length encodes mixed coverage / defocus.
    guideNormal.rgb=normalize(transpose(mat3(cameraWorldMatrix))*n)*.5+.5;
    break;
  }
}
`;
const averageMain=`
uniform sampler2D oldA;uniform sampler2D oldN;uniform sampler2D newA;uniform sampler2D newN;
uniform float weight;varying vec2 vUv;
layout(location=0) out vec4 outA;layout(location=1) out vec4 outN;
void main(){outA=mix(texture2D(oldA,vUv),texture2D(newA,vUv),weight);outN=mix(texture2D(oldN,vUv),texture2D(newN,vUv),weight);}
`;
function quad(uniforms,fragmentShader,defines={}){
  return new FullScreenQuad(new T.ShaderMaterial({uniforms,fragmentShader,vertexShader:vertex,defines,glslVersion:T.GLSL3,depthTest:false,depthWrite:false,toneMapped:false,blending:T.NoBlending}));
}
// Use the same BVH, packed material atlas, lens shader and texture sampling
// as beauty rendering, but only trace primary coverage (no costly BSDF bounces).
// Independent Monte Carlo samples estimate the same blurred auxiliary signals.
export async function traceGuides(session,valid=()=>true,sampleOverride){
  const {renderer:r,width:w,height:h,camera}=session,base=session.pathTracer._pathTracer.material;
  const prefix=guidePrefix;const gl=r.getContext();
  const uniforms={...base.uniforms,seed:{value:0},resolution:{value:new T.Vector2(w,h)}};
  const defs={...base.defines,RANDOM_TYPE:0,FEATURE_MESH_EMITTERS:0};
  const trace=quad(uniforms,prefix+guideMain,defs);
  const blend=quad({oldA:{value:null},oldN:{value:null},newA:{value:null},newN:{value:null},weight:{value:1}},averageMain);
  const sample=target(w,h),a=target(w,h),b=target(w,h);
  let previous=a,next=b;
  const samples=sampleOverride||Math.max(16,Math.min(64,Math.ceil((camera.bokehSize||0)/30)*16));
  function draw(fn){
    const old=r.getRenderTarget(),auto=r.autoClear;
    try{r.autoClear=false;fn();}finally{r.setRenderTarget(old);r.autoClear=auto;}
  }
  try{
    draw(()=>{r.setRenderTarget(a);r.clear();});
    for(let i=0;i<samples;i++){
      if(!valid()||gl.isContextLost())throw Error('辅助通道已取消');
      let shaderError=null;const oldHandler=r.debug.onShaderError;
      r.debug.onShaderError=(context,program,vertex,fragment)=>{shaderError=String(context.getProgramInfoLog(program)||context.getShaderInfoLog(fragment)||'辅助通道着色器编译失败');};
      try{draw(()=>{
        uniforms.seed.value=i+1024;
        r.setRenderTarget(sample);trace.render(r);
        const u=blend.material.uniforms;u.oldA.value=previous.textures[0];u.oldN.value=previous.textures[1];u.newA.value=sample.textures[0];u.newN.value=sample.textures[1];u.weight.value=1/(i+1);
        r.setRenderTarget(next);blend.render(r);
      });}finally{r.debug.onShaderError=oldHandler;}
      if(shaderError)throw Error(shaderError);
      [previous,next]=[next,previous];
      // Avoid flooding the GPU queue during a full-resolution guide render.
      if(i%4===3){
        const fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);gl.flush();
        if(fence){try{const start=performance.now();while(valid()&&!gl.isContextLost()&&performance.now()-start<10000){const status=gl.clientWaitSync(fence,0,0);if(status!==gl.TIMEOUT_EXPIRED)break;await new Promise(resolve=>setTimeout(resolve,8));}}finally{gl.deleteSync(fence);}}
        await new Promise(resolve=>setTimeout(resolve,0));
      }
    }
    if(!valid())throw Error('辅助通道已取消');
    const albedo=await readFloatTarget(r,previous,0,valid),normal=await readFloatTarget(r,previous,1,valid);
    return {albedo,normal,samples};
  }finally{
    for(const q of [trace,blend]){q.material.dispose();q.dispose();}
    for(const t of [sample,a,b])t.dispose();
  }
}
