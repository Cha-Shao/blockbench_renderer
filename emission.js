// Brightness is a linear scalar; the emitted spectrum comes from base color.
export const EMISSION_GAIN = 12;
const srgbToLinear = v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
const linearToSrgb = v => v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055;
export function emissionMap(three, color, brightness) {
  const canvas = document.createElement('canvas');
  canvas.width = color.width; canvas.height = color.height;
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(brightness, 0, 0, canvas.width, canvas.height);
  const mask = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(color, 0, 0);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height), pixels = image.data;
  const linear = new Float32Array(canvas.width * canvas.height * 3);
  let active = false;
  for (let i=0,j=0; i<pixels.length; i+=4,j+=3) {
    const strength = pixels[i+3] >= 3 ? mask[i] / 255 : 0;
    for(let k=0;k<3;k++) {
      const v = srgbToLinear(pixels[i+k]/255)*strength;
      linear[j+k]=v; pixels[i+k]=Math.round(linearToSrgb(v)*255);
      if(v>0) active=true;
    }
    pixels[i+3]=255;
  }
  ctx.putImageData(image,0,0);
  const texture=new three.CanvasTexture(canvas);
  if ('colorSpace' in texture) texture.colorSpace=three.SRGBColorSpace;
  else texture.encoding=three.sRGBEncoding;
  texture.magFilter=texture.minFilter=three.NearestFilter;
  texture.generateMipmaps=false;texture.wrapS=texture.wrapT=three.RepeatWrapping;
  return {texture,linear,width:canvas.width,height:canvas.height,active};
}

// Realtime only: approximate the textured emitting surface with a bounded set of
// oriented area lights. The path tracer uses actual mesh emission, never these proxies.
export function emissionLights(three, meshes, unitsPerMeter=1) {
  const candidates=[];
  const a=new three.Vector3(),b=new three.Vector3(),c=new three.Vector3();
  const ab=new three.Vector3(),ac=new three.Vector3(),normal=new three.Vector3();
  const fract=v=>v-Math.floor(v);
  for(const mesh of meshes) {
    if(!mesh.geometry || !mesh.visible)continue;
    let visible=true;for(let p=mesh.parent;p;p=p.parent)if(!p.visible){visible=false;break;}
    if(!visible)continue;
    mesh.updateWorldMatrix(true,false);
    const g=mesh.geometry,pos=g.attributes.position,uv=g.attributes.uv,idx=g.index;
    if(!pos||!uv)continue;
    const count=idx?idx.count:pos.count;
    const groups=g.groups.length?g.groups:[{start:0,count,materialIndex:0}];
    for(const group of groups) {
      const m=Array.isArray(mesh.material)?mesh.material[group.materialIndex]:mesh.material;
      const e=m?.userData?.pbrEmission;if(!e?.active||m.visible===false)continue;
      for(let i=group.start;i+2<Math.min(group.start+group.count,count);i+=3) {
        const ia=idx?idx.getX(i):i,ib=idx?idx.getX(i+1):i+1,ic=idx?idx.getX(i+2):i+2;
        a.fromBufferAttribute(pos,ia).applyMatrix4(mesh.matrixWorld);
        b.fromBufferAttribute(pos,ib).applyMatrix4(mesh.matrixWorld);
        c.fromBufferAttribute(pos,ic).applyMatrix4(mesh.matrixWorld);
        ab.subVectors(b,a);ac.subVectors(c,a);normal.crossVectors(ab,ac);
        const area=normal.length()/2;if(area<1e-10)continue;
        normal.normalize();if(mesh.matrixWorld.determinant()<0)normal.negate();
        const u0=uv.getX(ia),v0=uv.getY(ia),u1=uv.getX(ib),v1=uv.getY(ib),u2=uv.getX(ic),v2=uv.getY(ic);
        const n=Math.max(4,Math.min(32,Math.ceil(Math.max(Math.abs(u1-u0)*e.width,Math.abs(u2-u0)*e.width,Math.abs(v1-v0)*e.height,Math.abs(v2-v0)*e.height))));
        let r=0,gc=0,bl=0,sw=0,su=0,sv=0,lit=0;
        for(let x=0;x<n;x++)for(let y=0;y<n;y++){
          let u=(x+.5)/n,v=(y+.5)/n;if(u+v>1){u=1-u;v=1-v;}
          const tx=Math.min(e.width-1,Math.floor(fract(u0+(u1-u0)*u+(u2-u0)*v)*e.width));
          const ty=e.height-1-Math.min(e.height-1,Math.floor(fract(v0+(v1-v0)*u+(v2-v0)*v)*e.height));
          const j=(ty*e.width+tx)*3,rr=e.linear[j],gg=e.linear[j+1],bb=e.linear[j+2];
          const w=Math.max(rr,gg,bb);if(w<=0)continue;
          r+=rr;gc+=gg;bl+=bb;sw+=w;su+=u*w;sv+=v*w;lit++;
        }
        if(!lit)continue;
        const emittingArea=area*lit/(n*n),peak=Math.max(r,gc,bl)/lit;
        const center=a.clone().addScaledVector(ab,su/sw).addScaledVector(ac,sv/sw);
        const color=new three.Color().setRGB(r/(lit*peak),gc/(lit*peak),bl/(lit*peak));
        candidates.push({center,normal:normal.clone(),color,area:emittingArea,intensity:peak*EMISSION_GAIN,score:emittingArea*peak,side:m.side});
      }
    }
  }
  candidates.sort((a,b)=>b.score-a.score);
  const lights=[];
  for(const q of candidates.slice(0,24)) {
    const size=Math.sqrt(q.area), offset=Math.max(unitsPerMeter*.001,size*.002);
    const sides=q.side===three.DoubleSide?[1,-1]:[q.side===three.BackSide?-1:1];
    for(const side of sides){
      const n=q.normal.clone().multiplyScalar(side),light=new three.RectAreaLight(q.color,q.intensity,size,size);
      light.position.copy(q.center).addScaledVector(n,offset);
      light.lookAt(light.position.clone().add(n));
      light.userData.previewOnly=true;light.userData.pbrEmissionProxy=true;lights.push(light);
    }
  }
  return lights;
}
