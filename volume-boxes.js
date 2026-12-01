import * as T from 'three';
// Dedicated oriented-box containment structure for the fog volumes. The
// original surface BVH still handles entry/exit and scattering boundaries.
// Overlapping/degenerate boxes retain the original BVH containment semantics.
export function prepareFogBoxes(scene,materials){
  const meshes=scene.children.filter(o=>o.userData.fogVolume&&o.visible);
  const bounds=meshes.map(o=>new T.Box3().setFromObject(o));
  const inverses=Array.from({length:16},()=>new T.Matrix4()),indices=new Int32Array(16);
  let supported=meshes.length<=16;
  for(let i=0;supported&&i<meshes.length;i++){
    const mesh=meshes[i],index=materials.indexOf(mesh.material);
    if(index<0||Math.abs(mesh.matrixWorld.determinant())<1e-12||bounds.slice(0,i).some(b=>b.intersectsBox(bounds[i]))){supported=false;break;}
    inverses[i].copy(mesh.matrixWorld).invert();indices[i]=index;
  }
  return {bounds,count:supported?meshes.length:-1,inverses,indices};
}
