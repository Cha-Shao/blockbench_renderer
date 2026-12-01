// Select real textured mesh lights using a packed CDF. Only select and
// evaluate the light; the common NEE path handles BSDF, visibility and MIS.
float emitterAreaPdf(uint vertex) {
  vec4 pdfs=texelFetch1D(materials,emitterLookupOffset+vertex/4u);
  uint lane=vertex%4u;
  return lane==0u?pdfs.x:lane==1u?pdfs.y:lane==2u?pdfs.z:pdfs.w;
}
vec4 emitterRecord(int index,int component){
  return texelFetch1D(materials,emitterRecordOffset+uint(index*4+component));
}
LightRecord sampleMeshEmitter(vec3 origin){
  LightRecord rec;rec.pdf=0.0;rec.type=5;rec.dist=0.0;rec.direction=vec3(0.0);rec.emission=vec3(0.0);
  if(emitterCount<=0)return rec;
  vec3 r=rand3(18);
  int lo=0,hi=emitterCount-1;
  for(int i=0;i<24;i++){
    if(lo>=hi)break;
    int mid=(lo+hi)/2;
    if(r.x<emitterRecord(mid,0).w)hi=mid;else lo=mid+1;
  }
  vec4 a=emitterRecord(lo,0),b=emitterRecord(lo,1),c=emitterRecord(lo,2),ids=emitterRecord(lo,3);
  float u=sqrt(r.y);
  vec3 bary=vec3(1.0-u,u*(1.0-r.z),u*r.z);
  vec3 point=a.xyz*bary.x+b.xyz*bary.y+c.xyz*bary.z;
  vec3 delta=point-origin;float dist=length(delta);
  if(dist<1e-5)return rec;
  vec3 dir=delta/dist,n=normalize(cross(b.xyz-a.xyz,c.xyz-a.xyz));
  float cosine=abs(dot(n,-dir));
  if(cosine<1e-6||b.w<=0.0)return rec;
  // Fetch only emission and coverage fields, not the entire 45-texel
  // material struct with all of its unused BSDF maps and transforms.
  uint base=uint(c.w)*45u;
  vec4 s0=texelFetch1D(materials,base),s2=texelFetch1D(materials,base+2u),s3=texelFetch1D(materials,base+3u),s13=texelFetch1D(materials,base+13u),s14=texelFetch1D(materials,base+14u);
  vec2 uv=textureSampleBarycoord(attributesArray,ATTR_UV,bary,uvec3(ids.xyz)).xy;
  vec3 emission=s3.rgb*s2.a;
  if(s3.a>=0.0)emission*=texture2D(textures,vec3((readTextureTransform(materials,base+23u)*vec3(uv,1.0)).xy,s3.a)).rgb;
  if(max(emission.r,max(emission.g,emission.b))<=0.0)return rec;
  float coverage=s13.g;
  if(s0.a>=0.0)coverage*=texture2D(textures,vec3((readTextureTransform(materials,base+15u)*vec3(uv,1.0)).xy,s0.a)).a;
  if((int(s14.b)&1)!=0)coverage*=textureSampleBarycoord(attributesArray,ATTR_COLOR,bary,uvec3(ids.xyz)).a;
  if(s13.r>=0.0)coverage*=texture2D(textures,vec3(uv,s13.r)).r;
  if(s13.b!=0.0)coverage=step(s13.b,coverage);
  else if(s14.a==0.0)coverage=1.0;
  if(coverage<=0.0)return rec;
  rec.pdf=b.w*dist*dist/cosine;rec.direction=dir;rec.dist=dist;rec.emission=emission*coverage;
  return rec;
}
