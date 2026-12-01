import * as T from 'three';

// Approximate sensor blur diameter in output pixels for a thin lens.
// Distances are scene metres, focal length is millimetres, sensor height is 24 mm.
export function focusBlurPixels(depth,focus,focal,aperture,height){
  if(!(depth>0&&focus>0))return Infinity;
  const f=focal/1000;
  return (focal/aperture)*f*Math.abs(depth-focus)/(depth*Math.max(1e-6,focus-f))*height/24;
}
function guide(m){
  return new T.ShaderMaterial({side:m.side,depthWrite:true,depthTest:true,toneMapped:false,
    uniforms:{map:{value:m.map},hasMap:{value:!!m.map},color:{value:m.color||new T.Color(1,1,1)},opacity:{value:m.opacity??1}},
    vertexShader:'varying vec2 vUv;varying vec3 vNormal;varying float depth;void main(){vUv=uv;vNormal=normalMatrix*normal;vec4 p=modelViewMatrix*vec4(position,1.0);depth=-p.z;gl_Position=projectionMatrix*p;}',
    fragmentShader:`uniform sampler2D map;uniform bool hasMap;uniform vec3 color;uniform float opacity;varying vec2 vUv;varying vec3 vNormal;varying float depth;
    void main(){vec4 texel=hasMap?texture2D(map,vUv):vec4(1.0);if(texel.a*opacity<0.5)discard;
      vec3 n=normalize(vNormal)*(gl_FrontFacing?1.0:-1.0);n/=abs(n.x)+abs(n.y)+abs(n.z);vec2 oct=n.z>=0.0?n.xy:(1.0-abs(n.yx))*sign(n.xy);
      gl_FragColor=vec4(oct*0.5+0.5,dot(texel.rgb*color,vec3(0.2126,0.7152,0.0722)),depth);}`
  });
}
export class FocusPeaking {
  constructor(){this.enabled=false;this.dirty=true;this.last=0;}
  setEnabled(enabled,canvas){if(canvas)this.canvas=canvas;this.enabled=!!enabled;this.dirty=true;if(!this.enabled)this.clear();}
  clear(){const c=this.canvas;if(c)c.getContext('2d').clearRect(0,0,c.width,c.height);this.dirty=true;}
  dispose(){this.clear();this.target?.dispose();this.target=null;this.canvas=null;}
  update(session){
    if(!this.enabled||!this.canvas||!this.dirty)return;
    const {renderer,scene,camera,width,height}=session;
    if(!camera?.isPerspectiveCamera||!camera.dofEnabled){this.clear();this.dirty=false;return;}
    const now=performance.now();if(now-this.last<80)return;this.last=now;this.dirty=false;
    try{this.draw(renderer,scene,camera,width,height);}catch(e){this.enabled=false;this.clear();console.warn('Focus peaking unavailable',e);}
  }
  draw(renderer,scene,camera,width,height){
    const factor=Math.min(1,768/Math.max(width,height)),w=Math.max(1,Math.round(width*factor)),h=Math.max(1,Math.round(height*factor));
    if(!this.target)this.target=new T.WebGLRenderTarget(w,h,{type:T.FloatType,format:T.RGBAFormat,minFilter:T.NearestFilter,magFilter:T.NearestFilter});
    else if(this.target.width!==w||this.target.height!==h)this.target.setSize(w,h);
    const oldTarget=renderer.getRenderTarget(),oldClear=renderer.getClearColor(new T.Color()),oldAlpha=renderer.getClearAlpha(),oldAuto=renderer.autoClear,oldTone=renderer.toneMapping,oldBg=scene.background,oldShadow=renderer.shadowMap.enabled;
    const hidden=[],original=[],materials=new Map(),pixels=new Float32Array(w*h*4);
    const materialFor=m=>{if(!materials.has(m))materials.set(m,guide(m));return materials.get(m);};
    try{
      scene.traverse(o=>{if(!o.isMesh)return;if(o.userData.fogVolume){hidden.push([o,o.visible]);o.visible=false;return;}original.push([o,o.material]);o.material=Array.isArray(o.material)?o.material.map(materialFor):materialFor(o.material);});
      renderer.toneMapping=T.NoToneMapping;renderer.shadowMap.enabled=false;renderer.autoClear=true;scene.background=null;renderer.setRenderTarget(this.target);renderer.setClearColor(0,0);renderer.render(scene,camera);
      renderer.readRenderTargetPixels(this.target,0,0,w,h,pixels);
    }finally{for(const [o,m]of original)o.material=m;for(const [o,v]of hidden)o.visible=v;for(const m of materials.values())m.dispose();scene.background=oldBg;renderer.setRenderTarget(oldTarget);renderer.setClearColor(oldClear,oldAlpha);renderer.autoClear=oldAuto;renderer.toneMapping=oldTone;renderer.shadowMap.enabled=oldShadow;}
    const c=this.canvas;c.width=w;c.height=h;const ctx=c.getContext('2d'),image=ctx.createImageData(w,h),out=image.data;
    const focal=camera.getFocalLength(),focus=camera.focusDistance,aperture=camera.fStop;
    const edge=(i,j,z)=>{const nz=pixels[j+3];return nz<=0||Math.abs(nz-z)>Math.max(.004,z*.012)||Math.abs(pixels[i]-pixels[j])+Math.abs(pixels[i+1]-pixels[j+1])>.15||Math.abs(pixels[i+2]-pixels[j+2])>.10;};
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
      const i=(y*w+x)*4,z=pixels[i+3];
      if(focusBlurPixels(z,focus,focal,aperture,height)>1.5)continue;
      if(!(edge(i,i-4,z)||edge(i,i+4,z)||edge(i,i-4*w,z)||edge(i,i+4*w,z)))continue;
      const p=((h-y-1)*w+x)*4;out[p]=255;out[p+1]=28;out[p+2]=28;out[p+3]=235;
    }
    ctx.putImageData(image,0,0);
  }
}