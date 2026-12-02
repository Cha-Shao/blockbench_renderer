import { Scene, Mesh, NodeMaterial, RenderTarget, FloatType, RGBAFormat, NearestFilter, NoColorSpace, NoToneMapping, NoBlending, Color } from 'three/webgpu';
import { Fn, vec2, vec3, vec4, float, texture, normalViewGeometry, faceDirection, positionView, select } from 'three/tsl';

// Approximate sensor blur diameter in output pixels for a thin lens.
// Distances are scene metres, focal length is millimetres, sensor height is 24 mm.
export function focusBlurPixels(depth,focus,focal,aperture,height){
  if(!(depth>0&&focus>0))return Infinity;
  const f=focal/1000;
  return (focal/aperture)*f*Math.abs(depth-focus)/(depth*Math.max(1e-6,focus-f))*height/24;
}
function guide(m){
  const material=new NodeMaterial({side:m.side,depthWrite:true,depthTest:true,toneMapped:false,fog:false,blending:NoBlending});
  material.fragmentNode=Fn(()=>{
    const texel=m.map?texture(m.map):vec4(1);
    texel.a.mul(m.opacity??1).lessThan(.5).discard();
    const n=normalViewGeometry.mul(faceDirection).normalize().toVar();
    n.assign(n.div(n.abs().dot(vec3(1))));
    const oct=select(n.z.greaterThanEqual(0),n.xy,vec2(1).sub(n.yx.abs()).mul(n.xy.sign()));
    const luma=texel.rgb.mul(vec3(m.color?.r??1,m.color?.g??1,m.color?.b??1)).dot(vec3(.2126,.7152,.0722));
    return vec4(oct.mul(.5).add(.5),luma,positionView.z.negate());
  })();
  return material;
}
const signature=s=>JSON.stringify([s.width,s.height,s.camera?.matrixWorld.elements,s.camera?.projectionMatrix.elements,s.camera?.focusDistance,s.camera?.fStop,s.camera?.dofEnabled]);

export class FocusPeaking {
  constructor(){this.enabled=false;this.dirty=true;this.last=0;this.epoch=0;this.pending=false;this.materials=new Map();}
  setEnabled(enabled,canvas){if(canvas)this.canvas=canvas;this.enabled=!!enabled;this.clear();}
  clear(){++this.epoch;const c=this.canvas;if(c)c.getContext('2d').clearRect(0,0,c.width,c.height);this.dirty=true;}
  resetScene(){this.clear();for(const m of this.materials.values())m.dispose();this.materials.clear();}
  dispose(){this.resetScene();this.target?.dispose();this.target=null;this.canvas=null;}
  update(session){
    if(!this.enabled||!this.canvas||!this.dirty||this.pending)return;
    const {renderer,scene,camera,width,height}=session;
    if(!camera?.isPerspectiveCamera||!camera.dofEnabled){this.clear();this.dirty=false;return;}
    const now=performance.now();if(now-this.last<80)return;this.last=now;
    const epoch=this.epoch,key=signature(session);this.pending=true;
    this.draw(renderer,scene,camera,width,height).then(result=>{
      if(epoch!==this.epoch||!this.enabled||!this.canvas||session.disposed||signature(session)!==key||session.scene!==scene)return;
      const {pixels,w,h}=result;this.paint(pixels,w,h,width,height,camera);this.dirty=false;
    }).catch(e=>{if(epoch===this.epoch){this.clear();this.enabled=false;this.dirty=false;console.warn('Focus peaking unavailable',e);}}).finally(()=>{this.pending=false;});
  }
  async draw(renderer,scene,camera,width,height){
    const factor=Math.min(1,768/Math.max(width,height)),w=Math.max(1,Math.round(width*factor)),h=Math.max(1,Math.round(height*factor));
    if(!this.target)this.target=new RenderTarget(w,h,{type:FloatType,format:RGBAFormat,minFilter:NearestFilter,magFilter:NearestFilter,colorSpace:NoColorSpace,depthBuffer:true});
    else if(this.target.width!==w||this.target.height!==h)this.target.setSize(w,h);
    // Use an isolated raster scene sharing source geometry, not the path tracer's
    // scene/material objects. No separate GPU device or WebGL context.
    const guides=new Scene();
    const materialFor=m=>{if(!this.materials.has(m))this.materials.set(m,guide(m));return this.materials.get(m);};
    scene.updateMatrixWorld(true);
    scene.traverseVisible(o=>{
      if(!o.isMesh||o.userData.fogVolume)return;
      const mesh=new Mesh(o.geometry,Array.isArray(o.material)?o.material.map(materialFor):materialFor(o.material));
      mesh.matrix.copy(o.matrixWorld);mesh.matrixAutoUpdate=false;guides.add(mesh);
    });
    const oldTarget=renderer.getRenderTarget(),oldFace=renderer.getActiveCubeFace(),oldMip=renderer.getActiveMipmapLevel(),oldMRT=renderer.getMRT(),oldClear=renderer.getClearColor(new Color()),oldAlpha=renderer.getClearAlpha(),oldAuto=renderer.autoClear,oldTone=renderer.toneMapping;
    let read;
    try{
      renderer.toneMapping=NoToneMapping;renderer.autoClear=true;renderer.setMRT(null);renderer.setRenderTarget(this.target);renderer.setClearColor(0,0);
      renderer.render(guides,camera);
      read=renderer.readRenderTargetPixelsAsync(this.target,0,0,w,h);
    }finally{
      renderer.setRenderTarget(oldTarget,oldFace,oldMip);renderer.setMRT(oldMRT);renderer.setClearColor(oldClear,oldAlpha);renderer.autoClear=oldAuto;renderer.toneMapping=oldTone;
      guides.clear();
    }
    return {pixels:await read,w,h};
  }
  paint(pixels,w,h,width,height,camera){
    const c=this.canvas;c.width=w;c.height=h;const ctx=c.getContext('2d'),image=ctx.createImageData(w,h),out=image.data;
    const focal=camera.getFocalLength(),focus=camera.focusDistance,aperture=camera.fStop;
    const edge=(i,j,z)=>{const nz=pixels[j+3];return nz<=0||Math.abs(nz-z)>Math.max(.004,z*.012)||Math.abs(pixels[i]-pixels[j])+Math.abs(pixels[i+1]-pixels[j+1])>.15||Math.abs(pixels[i+2]-pixels[j+2])>.10;};
    // WebGPU readback is top-down, matching the 2D overlay.
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
      const i=(y*w+x)*4,z=pixels[i+3];
      if(focusBlurPixels(z,focus,focal,aperture,height)>1.5)continue;
      if(!(edge(i,i-4,z)||edge(i,i+4,z)||edge(i,i-4*w,z)||edge(i,i+4*w,z)))continue;
      out[i]=255;out[i+1]=28;out[i+2]=28;out[i+3]=235;
    }
    ctx.putImageData(image,0,0);
  }
}
