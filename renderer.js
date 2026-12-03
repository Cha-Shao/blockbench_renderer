// WebGPU-only path tracing; Blockbench's native viewport remains independent.
import * as T from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js';
import { PhysicalSpotLight, PhysicalCamera, FogVolumeMaterial } from 'three-gpu-pathtracer';
import { WebGPUPathTracer } from 'three-gpu-pathtracer/webgpu';
import { GenerateMeshBVHWorker } from 'three-mesh-bvh/worker';
import { EmbeddedOIDN } from './oidn.js';
import { FocusPeaking } from './focus.js';
import { emissionMap, emissionLights, EMISSION_GAIN } from './emission.js';
export { emissionMap, emissionLights, EMISSION_GAIN };
const LIMITS = {high: 8192};
const validAperture=v=>v!=null&&v!==''&&Number.isFinite(Number(v))?Math.min(2147483647,Math.max(.1,Number(v))):22;
const validFocus=(v,fallback)=>Number.isFinite(Number(v))&&Number(v)>0?Math.min(10000,Math.max(.01,Number(v))):Math.min(10000,Math.max(.01,fallback));
// A disabled lens has an exactly zero aperture radius; retain the selected f-number.
class ModelCamera extends PhysicalCamera {
  get bokehSize(){return this.dofEnabled?super.bokehSize:0;}
  set bokehSize(size){super.bokehSize=size;}
}
function physicalCamera(fov,aspect,lens){
  const c=new ModelCamera(fov,aspect,.001,10000);
  c.filmGauge=24*Math.max(1,aspect); // fixed 24 mm vertical gate, same as UI
  c.fStop=lens.fStop;c.focusDistance=lens.focusDistance;c.dofEnabled=lens.dofEnabled;
  return c;
}
export function dimensions(width, height, mode) {
  const w = Math.max(64, Math.min(LIMITS[mode] || 8192, Math.round(Number(width) || 512)));
  const h = Math.max(64, Math.min(LIMITS[mode] || 8192, Math.round(Number(height) || 512)));
  return [w, h];
}
export function sampleCount(value) { return Math.max(20, Math.min(4096, Math.floor(Number(value) || 50))); }
export function installAreaLightTables(legacy) {
  RectAreaLightTexturesLib.init();
  for(const key of ['LTC_FLOAT_1','LTC_FLOAT_2','LTC_HALF_1','LTC_HALF_2'])if(!legacy.UniformsLib[key]){const source=RectAreaLightTexturesLib[key],tex=new legacy.DataTexture(source.image.data,64,64,legacy.RGBAFormat,source.type);tex.minFilter=legacy.LinearFilter;tex.magFilter=legacy.NearestFilter;tex.needsUpdate=true;legacy.UniformsLib[key]=tex;}
}
function environment(brightness, color = '#ffffff') {
  const tint = new T.Color(/^#[0-9a-f]{6}$/i.test(color) ? color : '#ffffff');
  const w = 256, h = 128, pixels = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const sky = 0.12 + 0.55 * (1 - y / h);
    const box = y > 22 && y < 54 && ((x > 24 && x < 55) || (x > 160 && x < 181));
    pixels[i] = tint.r * brightness * (box ? 5 : sky * 0.86);
    pixels[i + 1] = tint.g * brightness * (box ? 4.8 : sky * 0.93);
    pixels[i + 2] = tint.b * brightness * (box ? 4.5 : sky);
    pixels[i + 3] = 1;
  }
  const texture = new T.DataTexture(pixels, w, h, T.RGBAFormat, T.FloatType);
  texture.mapping = T.EquirectangularReflectionMapping; texture.needsUpdate = true;
  return texture;
}
const coord = a => new T.Vector3(a[0] / 16, -a[2] / 16, a[1] / 16);

export class RenderSession {
  get samplesGoal(){return this._samplesGoal;}
  set samplesGoal(v){this._samplesGoal=sampleCount(v);if(this.pathTracer)this.pathTracer.maxSamples=this._samplesGoal;}
  constructor(canvas,onStatus=()=>{},onDenoiseState=()=>{}){
    this.canvas=canvas;this.status=onStatus;this.onDenoiseState=onDenoiseState;this.mode='high';this.backend='webgpu';
    this.resources=new Set();this.peaking=new FocusPeaking();this.generation=0;this.disposed=false;this.ready=false;this.failed=false;this.paused=false;this.frame=0;
    if(!navigator.gpu)throw Error('当前环境不支持 WebGPU，请更新显卡驱动或使用旧版插件');
  }
  onStatus(s){this.status(s);}
  keep(r){this.resources.add(r);return r;}
  validateOutputSize(width,height,denoise=this.denoiseEnabled){
    if(!this.device)return;
    const limits=this.device.limits,pixels=width*height,maxBuffer=Math.min(limits.maxBufferSize,limits.maxStorageBufferBindingSize);
    if(width>limits.maxTextureDimension2D||height>limits.maxTextureDimension2D)throw Error('输出尺寸超过当前 GPU 的纹理上限，请降低宽高');
    // Wavefront uses a u32 pixel queue; OIDN additionally writes a full RGBA32F output buffer.
    if((pixels+16)*4>maxBuffer)throw Error('输出尺寸超过当前 GPU 的光追缓冲区上限，请降低宽高');
    if(denoise&&pixels*16>maxBuffer)throw Error('输出尺寸超过当前 GPU 的降噪缓冲区上限，请降低宽高或关闭降噪');
  }
  async init(){
    if(this.renderer)return;
    this.onStatus('正在初始化 WebGPU…');
    const adapter=await navigator.gpu.requestAdapter({powerPreference:'high-performance'});if(!adapter)throw Error('无可用 WebGPU 适配器');
    this.adapterInfo={vendor:adapter.info?.vendor,architecture:adapter.info?.architecture,isFallbackAdapter:adapter.info?.isFallbackAdapter};
    const requiredLimits={};
    for(const k of ['maxStorageBufferBindingSize','maxBufferSize','maxStorageBuffersPerShaderStage','maxStorageTexturesPerShaderStage','maxComputeWorkgroupStorageSize','maxComputeWorkgroupsPerDimension','maxComputeWorkgroupSizeX','maxComputeInvocationsPerWorkgroup','maxTextureArrayLayers','maxTextureDimension2D'])if(adapter.limits[k]!=null)requiredLimits[k]=adapter.limits[k];
    const requiredFeatures=Array.from(adapter.features).filter(f=>['timestamp-query','shader-f16','float32-filterable','bgra8unorm-storage','float32-blendable','subgroups'].includes(f));
    const device=await adapter.requestDevice({requiredFeatures,requiredLimits});if(this.disposed){device.destroy();throw Error('渲染窗口已关闭');}
    this.device=device;
    const renderer=this.renderer=new T.WebGPURenderer({canvas:this.canvas,alpha:true,antialias:false,device,trackTimestamp:device.features.has('timestamp-query')});
    renderer.setPixelRatio(1);renderer.outputColorSpace=T.SRGBColorSpace;renderer.toneMapping=T.ACESFilmicToneMapping;
    device.addEventListener('uncapturederror',e=>{console.error('WebGPU validation: '+e.error.message);if(!this.disposed){this.failed=true;this.onStatus('渲染失败：'+e.error.message);}});
    device.lost.then(info=>{if(!this.disposed){this.failed=true;this.onStatus('GPU 上下文丢失：'+info.message);}});
    await renderer.init();if(this.disposed)throw Error('渲染窗口已关闭');if(!renderer.backend.isWebGPUBackend)throw Error('WebGPU 初始化失败');
  }
  async loadTexture(url,color,token){
    const tex=await new T.TextureLoader().loadAsync(url);
    if(this.disposed||token!==this.generation){tex.dispose();throw Error('渲染窗口已关闭或刷新');}
    if(tex.image.width>this.device.limits.maxTextureDimension2D||tex.image.height>this.device.limits.maxTextureDimension2D){tex.dispose();throw Error('贴图尺寸超过 GPU 上限，无法无损渲染');}
    tex.colorSpace=color?T.SRGBColorSpace:T.NoColorSpace;tex.magFilter=tex.minFilter=T.NearestFilter;tex.generateMipmaps=false;tex.wrapS=tex.wrapT=T.RepeatWrapping;return this.keep(tex);
  }
  async load(data,options){
    if(this.disposed)return;if(this.loading)throw Error('场景正在加载');this.loading=true;
    try{await this.loadScene(data,options);}finally{this.loading=false;if(this.disposed)this.release();}
  }
  clearScene(){
    cancelAnimationFrame(this.frame);this.ready=false;this.controls?.dispose();this.controls=null;
    if(this.pathTracer){this.pathTracer.setDenoiser(null);this.pathTracer.dispose();this.pathTracer=null;}
    this.denoiser?.dispose();this.denoiser=null;
    for(const r of this.resources)r.dispose();this.resources.clear();this.scene=null;this.peaking.resetScene();
  }
  async loadScene(data,options){
    const token=++this.generation;this.clearScene();this.data=data;this.options={...options};this.failed=false;this.samplesGoal=options.samples;
    this.fogCount=0;
    this.denoiseEnabled=options.denoise!==false;this.denoiseError=null;this.denoiseStarted=0;
    await this.init();if(this.disposed||token!==this.generation)return;
    this.validateOutputSize(...dimensions(options.width,options.height,'high'));
    this.onStatus('正在读取材质和模型…');
    const scene=this.scene=new T.Scene();
    this.rawEnvironment=this.keep(environment(Number(options.world)||0,options.worldColor));scene.environment=this.rawEnvironment;scene.background=options.transparent?null:new T.Color('#252a35');
    const materialTable = {};
    for (const [id, maps] of Object.entries(data.materials)) {
      const m = this.keep(new T.MeshStandardMaterial({roughness: 0.5, metalness: maps.metallic ? 1 : 0, side: T.DoubleSide}));
      let brightness;
      for (const [channel, url] of Object.entries(maps)) {
        const texture = await this.loadTexture(url, channel === 'color', token);
        if (channel === 'color') { m.map = texture; m.transparent = true; m.alphaTest = 0; }
        if (channel === 'roughness') { m.roughnessMap = texture; m.roughness = 1; }
        if (channel === 'metallic') m.metalnessMap = texture;
        if (channel === 'brightness') brightness = texture;
      }
      if (brightness && m.map) {
        const e = emissionMap(T, m.map.image, brightness.image);
        m.emissiveMap = this.keep(e.texture); m.emissive.set('#ffffff'); m.emissiveIntensity = EMISSION_GAIN;
        m.userData.pbrEmission = e;
      }
      materialTable[id] = m;
    }
    if (token !== this.generation || this.disposed) return;
    for (const item of data.meshes) {
      if (item.vertices.length < 3) continue;
      const geometry = this.keep(new T.BufferGeometry());
      geometry.setAttribute('position', new T.Float32BufferAttribute(item.vertices.flat(), 3));
      geometry.setAttribute('uv', new T.Float32BufferAttribute(item.uvs.flat(), 2));
      geometry.computeVertexNormals();
      const material = materialTable[item.material] || this.keep(new T.MeshStandardMaterial({color: item.color || '#ffffff', roughness: 0.6, side: T.DoubleSide}));
      const mesh = new T.Mesh(geometry, material); mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh);
    }
    for(const volume of data.volumes||[]){
      const density=Math.max(0,Number(volume.density)||0);if(!density)continue;
      const geometry=this.keep(new T.BoxGeometry(1,1,1));
      const material=this.keep(new FogVolumeMaterial({color:'#ffffff'}));material.density=density;
      const mesh=new T.Mesh(geometry,material);
      const basis=new T.Matrix4().makeRotationX(Math.PI/2).scale(new T.Vector3(1/16,1/16,1/16));
      mesh.matrix.copy(basis.multiply(new T.Matrix4().fromArray(volume.matrix)));
      mesh.matrixAutoUpdate=false;mesh.userData.fogVolume=true;scene.add(mesh);this.fogCount++;
    }
    const bounds = new T.Box3().setFromObject(scene);
    if (bounds.isEmpty()) throw Error('当前工程没有可见模型');
    const size = bounds.getSize(new T.Vector3()), center = bounds.getCenter(new T.Vector3()), span = Math.max(size.x, size.y, size.z, 0.1);
    const lights = data.lights.length ? data.lights : [
      {name: '默认主光', type: 'AREA', color: '#fff2de', power: 100, size: span * 24, position: [(center.x + span * 2) * 16, (center.z + span * 3) * 16, -(center.y + span * 2) * 16], target: [center.x * 16, center.z * 16, -center.y * 16]},
      {name: '默认轮廓光', type: 'AREA', color: '#c8dcff', power: 100, size: span * 16, position: [(center.x - span * 2) * 16, (center.z + span) * 16, -(center.y - span * 2) * 16], target: [center.x * 16, center.z * 16, -center.y * 16]}
    ];
    for (const l of lights) this.addLight(l, span);
    [this.width,this.height]=dimensions(options.width,options.height,'high');
    this.renderer.setSize(this.width,this.height,false);
    const aspect = this.width / this.height, c = data.camera;
    this.lens={fStop:validAperture(c.fStop),dofEnabled:typeof c.dofEnabled==='boolean'?c.dofEnabled:c.fStop!=null,focusDistance:validFocus(c.focusDistance,new T.Vector3().fromArray(c.position).distanceTo(new T.Vector3().fromArray(c.target)))};
    this.camera = c.ortho ? new T.OrthographicCamera(-c.scale * aspect / 2, c.scale * aspect / 2, c.scale / 2, -c.scale / 2, 0.001, 10000) : physicalCamera(c.fov,aspect,this.lens);
    this.camera.up.set(0, 0, 1); this.camera.position.fromArray(c.position);
    this.camera.lookAt(new T.Vector3().fromArray(c.target)); this.camera.updateMatrixWorld();
    this.controls = new OrbitControls(this.camera, this.canvas); this.controls.target.fromArray(c.target); this.controls.update();

    this.onStatus('正在建立 WebGPU 光追加速结构…');
    const pt=this.pathTracer=new WebGPUPathTracer(this.renderer);
    pt.maxBounces=6;pt.maxFogBounces=1;pt.maxSamples=this.samplesGoal;pt.clampIndirect=0;pt.filterGlossyFactor=.5;pt.dynamicLowRes=true;pt.interpolateDisplay=false;
    pt.adaptiveFrameBudget=this.device.features.has('timestamp-query');pt.targetFrameTime=24;pt.renderDelay=220;pt.fadeDuration=0;
    this.denoiser=new EmbeddedOIDN(this.onDenoiseState);
    this.denoiser.addEventListener('error',e=>{this.denoiseError=String(e.error?.message||e.error||'降噪失败');this.onDenoiseState('error',this.denoiseError);this.onStatus('WebGPU 降噪失败，请关闭降噪后重试');});
    pt.addEventListener('progress',e=>{
      if(this.disposed)return;
      if(e.stage==='building')this.onStatus('正在建立 WebGPU 光追加速结构…');
      else if(e.stage==='compiling')this.onStatus('正在编译 WebGPU 着色器…');
      else if(e.stage==='denoising'){this.onDenoiseState('running');this.onStatus(this.samplesGoal+'/'+this.samplesGoal+'采样 · 降噪 '+Math.round((e.progress||0)*100)+'%');}
      else if(e.stage==='rendering'&&e.samples){this.samples=Math.floor(e.samples.avg||0);this.minSamples=Math.floor(e.samples.min||0);this.onStatus(this.samples+'/'+this.samplesGoal+'采样 · WebGPU');}
    });
    pt.addEventListener('complete',()=>{if(this.disposed)return;this.completed=true;this.samples=this.minSamples=this.samplesGoal;this.onStatus(this.samplesGoal+'/'+this.samplesGoal+'采样 · WebGPU');if(this.denoiseEnabled)this.onDenoiseState('ready');});
    pt.setBVHWorker(GenerateMeshBVHWorker);await pt.setScene(scene,this.camera);
    if(this.disposed||token!==this.generation)return;
    if(this.denoiseEnabled)pt.setDenoiser(this.denoiser);
    this.controls.addEventListener('change',()=>{if(!this.ready)return;pt.updateCamera();this.resetState();this.peaking.dirty=true;});
    this.ready=true;this.resetState();this.animate();
  }
  addLight(l, span) {
    const color = new T.Color(l.color), power = Math.max(0, Number(l.power) || 0), width = Math.max(0.01, Number(l.size) / 16);
    let light;
    if (l.type === 'AREA') {const w=Math.max(0.001,Number(l.width??l.size)/16),h=Math.max(0.001,Number(l.height??l.size)/16);light = new T.RectAreaLight(color,power/(Math.PI*w*h),w,h);}
    else if (l.type === 'SUN') light = new T.DirectionalLight(color, power);
    else if (l.type === 'SPOT') {
      light = new PhysicalSpotLight(color, 1); light.power = power;
      light.angle = (Number(l.angle) || 45) * Math.PI / 360; light.penumbra = 0.2; light.radius = width;
    } else { light = new T.PointLight(color, 1); light.power = power; }
    light.position.copy(coord(l.position));
    const target = l.target ? coord(l.target) : light.position.clone().add(new T.Vector3(0,0,-1));
    if (light.target) { light.target.position.copy(target); this.scene.add(light.target); }
    else light.lookAt(target);
    if(l.type==='AREA'&&l.quaternion)light.quaternion.copy(new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),Math.PI/2).multiply(new T.Quaternion().fromArray(l.quaternion)));
    this.scene.add(light);
  }

  setEnvironmentOptions(options){
    if(!this.ready)return;
    const worldChanged=Number(options.world??this.options.world)!==Number(this.options.world)||(options.worldColor??this.options.worldColor??'#ffffff')!==(this.options.worldColor??'#ffffff');
    this.options={...this.options,...options};let previous;
    if(worldChanged){previous=this.rawEnvironment;this.rawEnvironment=this.keep(environment(Number(this.options.world)||0,this.options.worldColor));this.scene.environment=this.rawEnvironment;}
    this.scene.background=this.options.transparent?null:new T.Color('#252a35');this.pathTracer.updateEnvironment();
    if(previous){previous.dispose();this.resources.delete(previous);}this.resetState();
  }
  getCameraState() {
    if(!this.camera||!this.controls)return null;
    const c=this.camera;
    return {position:c.position.toArray(),target:this.controls.target.toArray(),ortho:!!c.isOrthographicCamera,fov:c.isPerspectiveCamera?c.fov:(this.data.camera.fov||45),scale:c.isOrthographicCamera?(c.top-c.bottom)/c.zoom:this.data.camera.scale||1,...this.lens};
  }
  setCameraOptions({fov,focal_length,projection,aperture,focus_distance,dof_enabled}) {
    if(!this.camera)return;
    const state=this.getCameraState(),ortho=projection==null?state.ortho:projection==='ortho',aspect=this.width/this.height;
    const angle=Math.max(1,Math.min(179,Number(focal_length)>0?2*Math.atan(24/(2*Number(focal_length)))*180/Math.PI:Number(fov)||state.fov));
    this.lens={fStop:aperture==null?state.fStop:validAperture(String(aperture).replace(/^f\//,'')),dofEnabled:dof_enabled==null?state.dofEnabled:!!dof_enabled,focusDistance:validFocus(focus_distance,state.focusDistance)};
    if(ortho!==state.ortho){
      const c=ortho?new T.OrthographicCamera(-state.scale*aspect/2,state.scale*aspect/2,state.scale/2,-state.scale/2,.001,10000):physicalCamera(angle,aspect,this.lens);
      c.up.set(0,0,1);c.position.fromArray(state.position);c.lookAt(this.controls.target);this.camera=c;this.controls.object=c;
      if(this.pathTracer)this.pathTracer.setCamera(c);
    }else if(this.camera.isPerspectiveCamera)this.camera.fov=angle;
    if(this.camera.isPerspectiveCamera){this.camera.fStop=this.lens.fStop;this.camera.focusDistance=this.lens.focusDistance;this.camera.dofEnabled=this.lens.dofEnabled;}
    if(ortho||!this.lens.dofEnabled)this.peaking.clear();
    this.peaking.dirty=true;this.data.camera.fov=angle;this.camera.updateProjectionMatrix();this.camera.updateMatrixWorld();this.controls.update();this.pathTracer?.updateCamera();this.reset();
  }

  setSize(width,height){
    const size=dimensions(width,height,'high');this.validateOutputSize(...size);[this.width,this.height]=size;this.renderer?.setSize(this.width,this.height,false);const c=this.camera;if(!c)return;
    const aspect=this.width/this.height;if(c.isPerspectiveCamera){c.aspect=aspect;c.filmGauge=24*Math.max(1,aspect);}else{const half=(c.top-c.bottom)/2;c.left=-half*aspect;c.right=half*aspect;}
    c.updateProjectionMatrix();this.pathTracer?.updateCamera();this.peaking.dirty=true;this.resetState();
  }
  setFocusPeaking(enabled,canvas){this.peaking.setEnabled(enabled,canvas);}
  updatePeaking(){
    if(!this.peaking.enabled||!this.peaking.dirty||!this.ready||this.pathTracer.lowResMode)return;
    if(!this.camera.isPerspectiveCamera||!this.lens.dofEnabled){this.peaking.clear();this.peaking.dirty=false;return;}
    this.peaking.update(this);
  }
  resetState(){this.completed=false;this.samples=this.minSamples=0;this.paused=false;this.denoiseStarted=0;this.denoiseError=null;this.started=performance.now();this.onDenoiseState('idle');}
  reset(){this.pathTracer?.reset();this.resetState();}
  setDenoise(enabled){if(!this.ready||this.denoiseEnabled===!!enabled)return;this.validateOutputSize(this.width,this.height,!!enabled);this.denoiseEnabled=!!enabled;this.pathTracer.setDenoiser(enabled?this.denoiser:null);this.resetState();}
  animate(){
    if(this.disposed)return;this.frame=requestAnimationFrame(()=>this.animate());if(!this.ready||this.failed)return;
    try{
      const pt=this.pathTracer;this.updatePeaking();pt.pause=this.paused;
      if(this.paused||this.completed||this.denoiseError)return;
      // Keep the queue clear while official OIDN runs. Present the completed result on the next frame.
      if(this.denoiseEnabled&&this.denoiser.running){if(!this.denoiseStarted)this.denoiseStarted=performance.now();if(performance.now()-this.denoiseStarted>120000*Math.max(1,this.width*this.height/(2048*2048))){this.denoiseError='OIDN 降噪超时，请关闭降噪后重试';this.denoiser.reset();this.onDenoiseState('error',this.denoiseError);this.onStatus(this.denoiseError);}return;}
      pt.renderSample();
      if(pt.compiling)this.onStatus('正在编译 WebGPU 着色器…');
      else if(pt.lowResMode)this.onStatus('交互预览 · WebGPU');
    }catch(e){this.failed=true;this.onStatus('渲染失败：'+e.message);}
  }
  getPNG(){
    if(!this.ready||this.failed)throw Error('画面尚未准备好');if(this.denoiseError)throw Error(this.denoiseError);
    if(!this.completed||this.pathTracer.lowResMode)throw Error('请等待完整分辨率采样及降噪完成');
    this.pathTracer.renderSample();return this.canvas.toDataURL('image/png');
  }
  release(){
    if(this.released)return;this.released=true;this.clearScene();this.peaking.dispose();
    const renderer=this.renderer,device=this.device;
    // Allow pending GPU timestamp maps to settle before destroying the device.
    if(device)device.queue.onSubmittedWorkDone().catch(()=>{}).finally(()=>{renderer?.dispose();device.destroy();});else renderer?.dispose();
  }
  dispose(){if(this.disposed)return;this.disposed=true;++this.generation;cancelAnimationFrame(this.frame);if(!this.loading)this.release();}
}
