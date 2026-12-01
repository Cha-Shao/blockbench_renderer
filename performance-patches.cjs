const fs=require('node:fs');
function replace(source,before,after){if(!source.includes(before))throw Error('Path tracer source changed: '+before.slice(0,100));return source.replace(before,after);}
module.exports={name:'renderer-performance-patches',setup(build){
  build.onLoad({filter:/PathTracingRenderer\.js$/},args=>{
    let s=fs.readFileSync(args.path,'utf8');
    s=replace(s,'this._primaryTarget = new WebGLRenderTarget( 1, 1, {','this._primaryTarget = new WebGLRenderTarget( 1, 1, { stencilBuffer: true,');
    s=replace(s,'// set the scissor and the viewport on the render target',`const skipTile = this.adaptiveSkip?.has(ty * tilesX + tx);
                if (!skipTile) {
                // set the scissor and the viewport on the render target`);
    s=replace(s,'// swap and blend alpha targets','} // skipped tiles retain their previous accumulation\n                // swap and blend alpha targets');
    s=replace(s,'if ( alpha ) {\n\n\t\t\t\t\tblendMaterial.target1', 'if ( alpha && x === tilesX - 1 && y === tilesY - 1 ) {\n                    blendMaterial.hasFrozenMask = !!this.adaptiveMask;\n                    blendMaterial.frozenMask = this.adaptiveMask || null;\n                    blendMaterial.tileInfo.set(pxTileW,pxTileH,tilesX,tilesY);\n                    blendMaterial.target1');
    s=replace(s,'_blendQuad.render( _renderer );\n\t\t\t\t\t_renderer.setRenderTarget( ogRenderTarget );','_blendQuad.render( _renderer );\n                    this._accumulatedTarget = blendTarget2;\n                    _renderer.setRenderTarget( ogRenderTarget );');
    s=replace(s,'return this._alpha ? this._blendTargets[ 1 ] : this._primaryTarget;','return this._alpha ? (this._accumulatedTarget || this._blendTargets[0]) : this._primaryTarget;');
    s=replace(s,'this.samples = 0;\n\t\tthis._task = null;', 'this.samples = 0;\n        this._accumulatedTarget = null;\n        this._task = null;');
    return {contents:s,loader:'js'};
  });
  build.onLoad({filter:/BlendMaterial\.js$/},args=>{
    let s=fs.readFileSync(args.path,'utf8');
    s=replace(s,"import { NoBlending }", "import { NoBlending, Vector4 }");
    s=replace(s,'opacity: { value: 1.0 },','opacity: { value: 1.0 }, hasFrozenMask:{value:false}, frozenMask:{value:null}, tileInfo:{value:new Vector4(1,1,1,1)},');
    s=replace(s,'uniform float opacity;','uniform float opacity; uniform bool hasFrozenMask; uniform sampler2D frozenMask; uniform vec4 tileInfo;');
    s=replace(s,'vec4 color2 = texture2D( target2, vUv );','vec4 color2 = texture2D( target2, vUv );\n                    if(hasFrozenMask&&texelFetch(frozenMask,ivec2(gl_FragCoord.xy),0).r>0.5){gl_FragColor=color1;return;}');
    return {contents:s,loader:'js'};
  });
  build.onLoad({filter:/WebGLPathTracer\.js$/},args=>{
    let s=fs.readFileSync(args.path,'utf8');
    const before='pathTracer.alpha = pathTracer.material.backgroundAlpha !== 1 || ! supportsFloatBlending( renderer );\n\t\tlowResPathTracer.alpha = pathTracer.alpha;';
    s=replace(s,before,'');
    s=replace(s,'// render the path tracing sample after enough time has passed',before+'\n        // render the path tracing sample after enough time has passed');
    return {contents:s,loader:'js'};
  });
  build.onLoad({filter:/PhysicalPathTracingMaterial\.js$/},args=>{
    let s=fs.readFileSync(args.path,'utf8');
    s=replace(s,'// camera uniforms','cameraMayBeInFog: { value: true }, fogBoxCount: { value: -1 }, fogBoxInverse: { value: Array.from({length:16},()=>new Matrix4()) }, fogBoxMaterial: { value: new Int32Array(16) },\n                // camera uniforms');
    s=replace(s,'uniform int bounces;','uniform bool cameraMayBeInFog;\n                uniform int bounces;');
    s=replace(s,'state.fogMaterial.fogVolume = bvhIntersectFogVolumeHit(','if (cameraMayBeInFog) state.fogMaterial.fogVolume = bvhIntersectFogVolumeHit(');
    s=replace(s,'FEATURE_MIS: 1,','FEATURE_MIS: 1, FEATURE_MESH_EMITTERS: 0,');
    s=replace(s,'// light uniforms','emitterCount: { value: 0 }, emitterRecordOffset: { value: 0 }, emitterLookupOffset: { value: 0 },\n                // light uniforms');
    s=replace(s,'uniform LightsInfo lights;','uniform LightsInfo lights;\n                uniform int emitterCount;\n                uniform uint emitterRecordOffset;\n                uniform uint emitterLookupOffset;');
    s=replace(s,'${ RenderGLSL.direct_light_contribution_function }','#if FEATURE_MESH_EMITTERS\n'+fs.readFileSync(require('node:path').join(__dirname,'emitter-sampling.glsl'),'utf8')+'\n#endif\n'+fs.readFileSync(require('node:path').join(__dirname,'direct-light.glsl'),'utf8'));
    s=replace(s,'ScatterRecord scatterRec;','ScatterRecord scatterRec;\n                    bool lastEmitterNee = false;\n                    float lastMeshProbability = 0.0;\n                    vec3 lastEmitterOrigin = vec3(0.0);');
    s=replace(s,'gl_FragColor.rgb += directLightContribution( - ray.direction, surf, state, hitPoint );',`float meshProb = meshSelectionProbability(surf);
                        vec3 emitterOrigin = surf.volumeParticle?hitPoint:stepRayOrigin(ray.origin,ray.direction,surf.faceNormal,surfaceHit.dist);
                        gl_FragColor.rgb += directLightContribution(-ray.direction,surf,state,emitterOrigin,meshProb);`);
    s=replace(s,'gl_FragColor.rgb += ( surf.emission * state.throughputColor );',`float emitterWeight = 1.0;
                        #if FEATURE_MIS && FEATURE_MESH_EMITTERS
                        if (emitterCount > 0 && lastEmitterNee && !surf.volumeParticle && max(surf.emission.r,max(surf.emission.g,surf.emission.b)) > 0.0) {
                            float areaPdf = emitterAreaPdf(surfaceHit.faceIndices.x);
                            if (areaPdf > 0.0) {
                                vec3 delta = ray.origin + ray.direction * surfaceHit.dist - lastEmitterOrigin;
                                float distanceSquared = dot(delta,delta);
                                float cosine = abs(dot(surfaceHit.faceNormal,-ray.direction));
                                if (cosine > 1e-6) emitterWeight = misHeuristic(lastEmitterBsdfPdf,lastMeshProbability*areaPdf*distanceSquared/cosine);
                            }
                        }
                        lastEmitterNee = meshProb>0.0 && !isBelowSurface;
                        lastEmitterOrigin = emitterOrigin;
                        lastEmitterBsdfPdf = scatterRec.pdf;\n                        lastMeshProbability = meshProb;
                        #endif
                        gl_FragColor.rgb += ( surf.emission * state.throughputColor * emitterWeight );`);
    s=replace(s,'bool lastEmitterNee = false;','bool lastEmitterNee = false;\n                    float lastEmitterBsdfPdf = 0.0;');
    s=replace(s,'lightRec.pdf / lightsDenom','lightRec.pdf * (1.0-lastMeshProbability) / lightsDenom');
    s=replace(s,'envPdf /= lightsDenom;','envPdf *= (1.0-lastMeshProbability)/lightsDenom;');
    // Use absolute surviving throughput rather than relative per-bounce
    // attenuation. Terminate zero/nonfinite paths and compensate the full
    // surviving weight, with no biased contribution clamp.
    const rrStart=s.indexOf('#if FEATURE_RUSSIAN_ROULETTE',s.indexOf('// handle throughput color transformation'));
    const rrEnd=s.indexOf('// prepare for next ray',rrStart);
    if(rrStart<0||rrEnd<0)throw Error('Path tracer RR block changed');
    s=s.slice(0,rrStart)+`vec3 nextThroughput = state.throughputColor * scatterRec.color / scatterRec.pdf;
                        float energy = max(nextThroughput.r,max(nextThroughput.g,nextThroughput.b));
                        if (energy <= 0.0 || any(isnan(nextThroughput)) || any(isinf(nextThroughput))) break;
                        #if FEATURE_RUSSIAN_ROULETTE
                        if(i>=2 && i+1<bounces){
                            float survive = clamp(energy,0.05,1.0);
                            if(rand(8)>survive)break;
                            nextThroughput/=survive;
                        }
                        #endif
                        state.throughputColor=nextThroughput;
                        `+s.slice(rrEnd);
    return {contents:s,loader:'js'};
  });
  build.onLoad({filter:/inside_fog_volume_function\.glsl\.js$/},args=>{
    let s=fs.readFileSync(args.path,'utf8');
    s=replace(s,'#ifndef FOG_CHECK_ITERATIONS','uniform int fogBoxCount;\n uniform mat4 fogBoxInverse[16];\n uniform int fogBoxMaterial[16];\n #ifndef FOG_CHECK_ITERATIONS');
    s=replace(s,'material.fogVolume = false;',`material.fogVolume = false;
    if(fogBoxCount>=0){
        for(int i=0;i<16;i++){
            if(i>=fogBoxCount)break;
            vec3 local=(fogBoxInverse[i]*vec4(rayOrigin,1.0)).xyz;
            if(all(lessThan(abs(local),vec3(0.5)))){
                material=readMaterialInfo(materials,uint(fogBoxMaterial[i]));
                return true;
            }
        }
        return false;
    }`);
    return {contents:s,loader:'js'};
  });
  build.onLoad({filter:/attenuate_hit_function\.glsl\.js$/},args=>{
    let s=fs.readFileSync(args.path,'utf8');
    s=replace(s,'if ( hitType == FOG_HIT ) {\n\n\t\t\t\tresult = true;', 'if ( hitType == FOG_HIT ) {\n\n                // A volume collision beyond the sampled light cannot block it.\n                result = distance(startPoint, ray.origin + ray.direction * surfaceHit.dist) <= rayDist;');
    return {contents:s,loader:'js'};
  });
}};
