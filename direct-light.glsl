float meshSelectionProbability(SurfaceRecord surf){
  #if FEATURE_MESH_EMITTERS
  if(emitterCount>0&&!surf.volumeParticle){
    return lights.count==0u&&(environmentIntensity==0.0||envMapInfo.totalSum==0.0)?1.0:.5;
  }
  #endif
  return 0.0;
}
vec3 directLightContribution(vec3 worldWo,SurfaceRecord surf,RenderState state,vec3 rayOrigin,float meshProb){
  LightRecord rec;rec.pdf=0.0;rec.direction=vec3(0.0);rec.dist=INFINITY;rec.emission=vec3(0.0);rec.type=6;
  #if FEATURE_MESH_EMITTERS
  if(meshProb>0.0&&rand(17)<meshProb){
    rec=sampleMeshEmitter(rayOrigin);rec.pdf*=meshProb;
  }else
  #endif
  {
    if(lightsDenom!=0.0&&rand(5)<float(lights.count)/lightsDenom){
      rec=randomLightSample(lights.tex,iesProfiles,lights.count,rayOrigin,rand3(6));
      rec.pdf*=(1.0-meshProb)/lightsDenom;
    }else if(envMapInfo.totalSum!=0.0&&environmentIntensity!=0.0){
      vec3 envColor,envDirection;
      rec.pdf=sampleEquirectProbability(rand2(7),envColor,envDirection)*(1.0-meshProb)/lightsDenom;
      rec.direction=invEnvRotation3x3*envDirection;
      rec.emission=environmentIntensity*envColor;
    }
  }
  vec3 result=vec3(0.0);
  if(rec.pdf>0.0&&(surf.volumeParticle||dot(surf.faceNormal,rec.direction)>=0.0)&&isDirectionValid(rec.direction,surf.normal,surf.faceNormal)){
    vec3 sampleColor;
    float bsdfPdf=bsdfResult(worldWo,rec.direction,surf,sampleColor);
    if(bsdfPdf>0.0&&all(greaterThanEqual(sampleColor,vec3(0.0)))){
      Ray lightRay;lightRay.origin=rayOrigin;lightRay.direction=rec.direction;
      vec3 attenuation;
      float maxDist=rec.type==5?max(0.0,rec.dist-max(0.0001,rec.dist*0.00001)):rec.dist;
      // Exactly one compiled shadow traversal and one BSDF evaluation for
      // mesh emitters, analytical lights and environment samples alike.
      if(!attenuateHit(state,lightRay,maxDist,attenuation)){
        bool delta=rec.type==SPOT_LIGHT_TYPE||rec.type==DIR_LIGHT_TYPE||rec.type==POINT_LIGHT_TYPE;
        float weight=delta||state.traversals<=1?1.0:misHeuristic(rec.pdf,bsdfPdf);
        result=attenuation*rec.emission*state.throughputColor*sampleColor*weight/rec.pdf;
      }
    }
  }
  return result;
}
