import * as T from 'three';
// Append mesh-light records to the existing float material atlas. This needs
// zero additional fragment samplers (WebGL2 only guarantees 16).
function packEmitterTable(pt,records,lookup,count,maxSize){
  const atlas=pt._pathTracer.material.materials;
  // The library stores exactly 45 RGBA texels per material, followed by padding.
  const recordOffset=pt._materials.length*45,lookupOffset=recordOffset+records.length/4;
  if(!count)return {count:0,recordOffset:0,lookupOffset:0};
  const texels=lookupOffset+Math.ceil(lookup.length/4);
  const size=Math.ceil(Math.sqrt(texels));
  if(size>maxSize){console.warn('Mesh-light table exceeds material texture capacity; using BSDF emission only');return {count:0,recordOffset:0,lookupOffset:0};}
  const packed=new Float32Array(size*size*4);
  packed.set(atlas.image.data.subarray(0,recordOffset*4));
  packed.set(records,recordOffset*4);packed.set(lookup,lookupOffset*4);
  atlas.dispose();atlas.image.data=packed;atlas.image.width=size;atlas.image.height=size;atlas.needsUpdate=true;
  return {count,recordOffset,lookupOffset,texels};
}
// All rendered Blockbench surface meshes are non-indexed triangles. The merged
// geometry preserves unique vertices per triangle. Exclude shared vertex triangles
// rather than assigning an ambiguous MIS PDF to an intersection.
export function buildEmitterTable(pt,maxSize){
  const g=pt._generator.geometry,pos=g.attributes.position,uv=g.attributes.uv,mi=g.attributes.materialIndex,idx=g.index;
  const mats=pt._materials;
  if(!mats.some(m=>m?.userData?.pbrEmission?.active))return {count:0,recordOffset:0,lookupOffset:0};
  const count=idx?idx.count:pos.count,records=[],lookup=new Float32Array(Math.ceil(pos.count/4)*4),seen=new Uint32Array(pos.count);
  const get=i=>idx?idx.getX(i):i;
  for(let i=0;i<count;i++)seen[get(i)]++;
  const a=new T.Vector3(),b=new T.Vector3(),c=new T.Vector3(),ab=new T.Vector3(),ac=new T.Vector3();
  const fract=v=>v-Math.floor(v);let total=0;
  // Summed-area table lets us reject completely dark UV bounding boxes.
  // Pad one original texel for texture-array resampling; if UVs wrap, retain
  // the triangle rather than accidentally removing emissive support.
  const integrals=new Map();
  function uvBound(e,us,vs){
    const minU=Math.min(...us),maxU=Math.max(...us),minV=Math.min(...vs),maxV=Math.max(...vs);
    const x0=Math.floor(minU*e.width)-1,x1=Math.ceil(maxU*e.width)+1,y0=Math.floor((1-maxV)*e.height)-1,y1=Math.ceil((1-minV)*e.height)+1;
    if(x0<0||y0<0||x1>e.width||y1>e.height)return null;
    let a=integrals.get(e);
    if(!a){const stride=e.width+1;a=new Float64Array(stride*(e.height+1));for(let y=0;y<e.height;y++){let row=0;for(let x=0;x<e.width;x++){const j=(y*e.width+x)*3;row+=.2126*e.linear[j]+.7152*e.linear[j+1]+.0722*e.linear[j+2];a[(y+1)*stride+x+1]=row+a[y*stride+x+1];}}integrals.set(e,a);}
    const stride=e.width+1,sum=a[y1*stride+x1]-a[y1*stride+x0]-a[y0*stride+x1]+a[y0*stride+x0];
    return Math.max(0,sum)/Math.max(1,(x1-x0)*(y1-y0));
  }
  for(let i=0;i+2<count;i+=3){
    const ia=get(i),ib=get(i+1),ic=get(i+2),m=mats[mi.getX(ia)],e=m?.userData?.pbrEmission;
    if(!e?.active||seen[ia]!==1||seen[ib]!==1||seen[ic]!==1||!uv)continue;
    a.fromBufferAttribute(pos,ia);b.fromBufferAttribute(pos,ib);c.fromBufferAttribute(pos,ic);
    const area=ab.subVectors(b,a).cross(ac.subVectors(c,a)).length()*.5;if(area<1e-12)continue;
    const u0=uv.getX(ia),v0=uv.getY(ia),u1=uv.getX(ib),v1=uv.getY(ib),u2=uv.getX(ic),v2=uv.getY(ic);
    const bound=uvBound(e,[u0,u1,u2],[v0,v1,v2]);if(bound===0)continue;
    let lum=0;
    for(let x=0;x<6;x++)for(let y=0;y<6;y++){
      let u=(x+.5)/6,v=(y+.5)/6;if(u+v>1){u=1-u;v=1-v;}
      const px=Math.min(e.width-1,Math.floor(fract(u0+(u1-u0)*u+(u2-u0)*v)*e.width)),py=Math.min(e.height-1,Math.floor((1-fract(v0+(v1-v0)*u+(v2-v0)*v))*e.height)),j=(py*e.width+px)*3;
      lum+=.2126*e.linear[j]+.7152*e.linear[j+1]+.0722*e.linear[j+2];
    }
    // Positive support for every eligible triangle, even when tiny bright texels
    // escaped the coarse importance estimate. Actual radiance is sampled on GPU.
    const weight=area*Math.max(.0001,lum/36,(bound||0)*.1)*m.emissiveIntensity;
    total+=weight;records.push({ia,ib,ic,area,weight,end:total,a:a.toArray(),b:b.toArray(),c:c.toArray(),mi:mi.getX(ia)});
  }
  const data=new Float32Array(Math.max(1,records.length)*16);
  for(let i=0;i<records.length;i++){
    const r=records[i],density=r.weight/(total*r.area),k=i*16;
    data.set([...r.a,i===records.length-1?1:r.end/total,...r.b,density,...r.c,r.mi,r.ia,r.ib,r.ic,0],k);
    for(const id of [r.ia,r.ib,r.ic])lookup[id]=density;
  }
  return packEmitterTable(pt,data,lookup,records.length,maxSize);
}
