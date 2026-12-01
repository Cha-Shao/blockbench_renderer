// Isolated Three.js r163 runtime. Bundled locally; does not replace Blockbench's THREE.
import * as T from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RectAreaLightUniformsLib } from 'three/examples/jsm/lights/RectAreaLightUniformsLib.js';
import { SmallOIDN } from './oidn.js';
import { emissionMap, emissionLights, EMISSION_GAIN } from './emission.js';
export { emissionMap, emissionLights, EMISSION_GAIN };
import { WebGLPathTracer, PhysicalSpotLight, FogVolumeMaterial, PhysicalCamera } from 'three-gpu-pathtracer';

import { FocusPeaking } from './focus.js';
import { RenderScheduler } from './scheduler.js';
import { AdaptiveTiles } from './adaptive.js';
import { buildEmitterTable } from './emitter-sampling.js';
import { prepareFogBoxes } from './volume-boxes.js';
const LIMITS = {low: 2048, high: 2048};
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
  const w = Math.max(64, Math.min(LIMITS[mode] || 2048, Math.round(Number(width) || 512)));
  const h = Math.max(64, Math.min(LIMITS[mode] || 2048, Math.round(Number(height) || 512)));
  return [w, h];
}
export function sampleCount(value) { return Math.max(20, Math.min(4096, Math.floor(Number(value) || 128))); }
export function installAreaLightTables(legacy) {
  RectAreaLightUniformsLib.init();
  for(const key of ['LTC_FLOAT_1','LTC_FLOAT_2','LTC_HALF_1','LTC_HALF_2'])if(!legacy.UniformsLib[key]){const source=T.UniformsLib[key],tex=new legacy.DataTexture(source.image.data,64,64,legacy.RGBAFormat,source.type);tex.minFilter=legacy.LinearFilter;tex.magFilter=legacy.NearestFilter;tex.needsUpdate=true;legacy.UniformsLib[key]=tex;}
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
  get samplesGoal() { return this._samplesGoal; }
  set samplesGoal(value) { this._samplesGoal = sampleCount(value); }
  constructor(canvas, onStatus = () => {}, onDenoiseState = () => {}) {
    this.canvas = canvas; this.onStatus = onStatus; this.mode = 'low'; this.disposed = false;
    this.resources = new Set(); this.generation = 0; this.frame = 0; this.started = performance.now();
    this.denoiseEnabled=true;this.denoiser=new SmallOIDN(onDenoiseState);this.peaking=new FocusPeaking();
    this.renderer = new T.WebGLRenderer({canvas, antialias: true, alpha: true, preserveDrawingBuffer: true});
    this.scheduler=new RenderScheduler(this.renderer);this.adaptive=new AdaptiveTiles(this.renderer);
    this.renderer.setPixelRatio(1); this.renderer.outputColorSpace = T.SRGBColorSpace;
    this.renderer.toneMapping = T.ACESFilmicToneMapping; this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = T.PCFSoftShadowMap;
    if (!this.renderer.extensions.has('EXT_color_buffer_float')) this.highUnsupported = '当前 GPU 不支持浮点渲染目标';
    this.renderer.debug.onShaderError = (gl,program,vertex,fragment) => { const log={program:gl.getProgramInfoLog(program),vertex:gl.getShaderInfoLog(vertex),fragment:gl.getShaderInfoLog(fragment),lost:gl.isContextLost()};console.error('GPU shader failure: '+JSON.stringify(log));if(this.meshEmitterSampling&&this.pathTracer?.isCompiling&&!log.lost){this.pendingEmitterFallback='发光着色器编译失败';return;}this.failed=true;this.onStatus('GPU 着色器编译失败，请切换低精档'); };
    this.contextLost = e => { e.preventDefault(); this.failed = true; this.onStatus('GPU 上下文丢失，请关闭后重新打开渲染窗口'); };
    canvas.addEventListener('webglcontextlost', this.contextLost);
    RectAreaLightUniformsLib.init();
  }
  keep(resource) { this.resources.add(resource); return resource; }
  async loadTexture(url, color, token) {
    const texture = await new T.TextureLoader().loadAsync(url);
    if (this.disposed || token !== this.generation) { texture.dispose(); throw Error('渲染窗口已关闭或刷新'); }
    texture.colorSpace = color ? T.SRGBColorSpace : T.NoColorSpace;
    texture.magFilter = texture.minFilter = T.NearestFilter; texture.generateMipmaps = false;
    texture.wrapS = texture.wrapT = T.RepeatWrapping;
    return this.keep(texture);
  }
  clearScene() {
    // v0.0.23's public dispose references a removed _renderQuad. Keep the workaround version-scoped.
    if (this.pathTracer) {
      const pt = this.pathTracer;
      pt._quad.material.dispose(); pt._quad.dispose();
      for (const tracer of [pt._pathTracer, pt._lowResPathTracer]) {
        tracer.material.dispose(); tracer._blendQuad.material.dispose(); tracer.dispose();
      }
      pt._internalBackground?.dispose();
      pt._generator.dispose?.();
    }
    this.pathTracer = null;this.emitterTable=null;this.meshEmitterSampling=false;this.pendingEmitterFallback=null;this.compileStarted=0;
    this.scheduler.dispose();this.resetAdaptive();this.scheduler.phase='final';this.scheduler.dragging=false;this.scheduler.lastMotion=-Infinity;this.scheduler.ema=0;
    this.denoiser.cancel();this.denoiser.clearGuides();
    this.scene?.traverse(o => o.shadow?.dispose());
    this.controls?.dispose(); this.controls = null;
    this.resources.forEach(r => r.dispose()); this.resources.clear();
    this.scene = null;this.peaking.clear();
  }
  async load(data, options) {
    const token = ++this.generation; this.ready = false; this.failed = false;
    cancelAnimationFrame(this.frame); this.clearScene();
    this.data = data; this.options = {...options}; this.samplesGoal = options.samples;
    this.denoiseEnabled=options.denoise!==false;
    this.onStatus('正在读取材质和模型…');
    const scene = this.scene = new T.Scene();
    const env = this.keep(environment(Number(options.world) || 0, options.worldColor));
    scene.environment = env; scene.background = options.transparent ? null : new T.Color('#252a35');
    const pmrem = new T.PMREMGenerator(this.renderer);
    const target = this.keep(pmrem.fromEquirectangular(env)); pmrem.dispose();
    this.rawEnvironment = env; this.previewEnvironment = target.texture;this.previewEnvironmentTarget=target;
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
    for (const light of emissionLights(T, scene.children.filter(o=>o.isMesh))) scene.add(light);
    for (const volume of data.volumes || []) {
      const density = Math.max(0, Number(volume.density) || 0);
      if (!density) continue;
      const geometry = this.keep(new T.BoxGeometry(1, 1, 1));
      const material = this.keep(new FogVolumeMaterial({density, color: '#ffffff'}));
      const mesh = new T.Mesh(geometry, material);
      // Preserve the complete Blockbench world transform, including rotated parent groups.
      const basis = new T.Matrix4().makeRotationX(Math.PI / 2).scale(new T.Vector3(1/16,1/16,1/16));
      mesh.matrix.copy(basis.multiply(new T.Matrix4().fromArray(volume.matrix)));
      mesh.matrixAutoUpdate = false; mesh.userData.fogVolume = true; scene.add(mesh);
    }
    const bounds = new T.Box3().setFromObject(scene);
    if (bounds.isEmpty()) throw Error('当前工程没有可见模型');
    const size = bounds.getSize(new T.Vector3()), center = bounds.getCenter(new T.Vector3()), span = Math.max(size.x, size.y, size.z, 0.1);
    const lights = data.lights.length ? data.lights : [
      {name: '默认主光', type: 'AREA', color: '#fff2de', power: 100, size: span * 24, position: [(center.x + span * 2) * 16, (center.z + span * 3) * 16, -(center.y + span * 2) * 16], target: [center.x * 16, center.z * 16, -center.y * 16]},
      {name: '默认轮廓光', type: 'AREA', color: '#c8dcff', power: 100, size: span * 16, position: [(center.x - span * 2) * 16, (center.z + span) * 16, -(center.y - span * 2) * 16], target: [center.x * 16, center.z * 16, -center.y * 16]}
    ];
    for (const l of lights) this.addLight(l, span);
    const aspect = Number(options.width) / Number(options.height), c = data.camera;
    this.lens={fStop:validAperture(c.fStop),dofEnabled:typeof c.dofEnabled==='boolean'?c.dofEnabled:c.fStop!=null,focusDistance:validFocus(c.focusDistance,new T.Vector3().fromArray(c.position).distanceTo(new T.Vector3().fromArray(c.target)))};
    this.camera = c.ortho ? new T.OrthographicCamera(-c.scale * aspect / 2, c.scale * aspect / 2, c.scale / 2, -c.scale / 2, 0.001, 10000) : physicalCamera(c.fov,aspect,this.lens);
    this.camera.up.set(0, 0, 1); this.camera.position.fromArray(c.position);
    this.camera.lookAt(new T.Vector3().fromArray(c.target)); this.camera.updateMatrixWorld();
    this.controls = new OrbitControls(this.camera, this.canvas); this.controls.target.fromArray(c.target); this.controls.update();
    this.controls.addEventListener('start',()=>{if(this.mode==='high')this.scheduler.start();});
    this.controls.addEventListener('end',()=>{if(this.mode==='high')this.scheduler.end();});
    this.controls.addEventListener('change', () => {
      this.denoiser.cancel();this.resetAdaptive();this.pathTracer?.updateCamera();this.started=performance.now();this.completed=false;this.dirty=true;this.peaking.dirty=true;
      if(this.mode==='high'){this.scheduler.motion();this.paused=false;}
    });
    this.setSize(options.width, options.height);
    this.ready = true; this.paused = false; this.setMode(options.mode || 'low');
    this.animate();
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
    light.castShadow = l.type !== 'AREA';
    if (light.shadow) {
      light.shadow.mapSize.set(1024, 1024); light.shadow.bias = -0.0001; light.shadow.normalBias = 0.015;
      light.shadow.camera.near = 0.01; light.shadow.camera.far = Math.max(100, span * 30);
      if (l.type === 'SUN') Object.assign(light.shadow.camera, {left: -span * 3, right: span * 3, top: span * 3, bottom: -span * 3});
    }
    this.scene.add(light);
    // Rasterized area lights do not cast shadows. A matching spotlight supplies the preview shadow.
    if (l.type === 'AREA') {
      const shadow = new T.SpotLight(color, 0.3 * power / Math.PI, 0, Math.PI * 0.45, 0.8, 2);
      shadow.position.copy(light.position); shadow.target.position.copy(target); shadow.castShadow = true;
      shadow.shadow.mapSize.set(1024, 1024); shadow.shadow.normalBias = 0.015;
      shadow.userData.previewOnly = true; this.scene.add(shadow, shadow.target);
    }
  }
  setEnvironmentOptions(options) {
    const worldChanged=Number(options.world??this.options.world)!==Number(this.options.world)||(options.worldColor??this.options.worldColor??'#ffffff')!==(this.options.worldColor??'#ffffff');
    this.options={...this.options,...options};
    let previous,preview;
    if(worldChanged){
      previous=this.rawEnvironment;preview=this.previewEnvironmentTarget;
      this.rawEnvironment=this.keep(environment(Number(this.options.world)||0,this.options.worldColor));
      const generator=new T.PMREMGenerator(this.renderer);
      this.previewEnvironmentTarget=this.keep(generator.fromEquirectangular(this.rawEnvironment));generator.dispose();
      this.previewEnvironment=this.previewEnvironmentTarget.texture;
      this.scene.environment=this.mode==='high'?this.rawEnvironment:this.previewEnvironment;
    }
    this.scene.background=this.options.transparent?null:new T.Color('#252a35');
    if(this.mode==='high')this.pathTracer?.updateEnvironment();
    for(const resource of [previous,preview])if(resource){resource.dispose();this.resources.delete(resource);}
    this.reset();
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
      if(this.pathTracer&&this.mode==='high')this.pathTracer.setCamera(c);
    }else if(this.camera.isPerspectiveCamera)this.camera.fov=angle;
    if(this.camera.isPerspectiveCamera){this.camera.fStop=this.lens.fStop;this.camera.focusDistance=this.lens.focusDistance;this.camera.dofEnabled=this.lens.dofEnabled;}
    if(this.mode==='high')this.scheduler.motion();
    if(ortho||!this.lens.dofEnabled)this.peaking.clear();
    this.peaking.dirty=true;this.data.camera.fov=angle;this.camera.updateProjectionMatrix();this.camera.updateMatrixWorld();this.controls.update();this.pathTracer?.updateCamera();this.reset();
  }
  setSize(width, height) {
    this.denoiser.cancel();
    const [w, h] = dimensions(width, height, this.mode); this.width = w; this.height = h;
    this.renderer.setSize(w, h, false);this.renderScale=1;this.resetAdaptive();this.scheduler.phase='final';this.scheduler.lastMotion=-Infinity;this.scheduler.dragging=false;this.denoiser.clearGuides();
    this.canvas.style.aspectRatio = `${w} / ${h}`;
    if (this.camera?.isPerspectiveCamera) {this.camera.aspect=w/h;this.camera.filmGauge=24*Math.max(1,w/h);}
    else if (this.camera) { const half = (this.camera.top - this.camera.bottom) / 2; this.camera.left = -half * w / h; this.camera.right = half * w / h; }
    this.peaking.dirty=true;this.camera?.updateProjectionMatrix(); this.pathTracer?.updateCamera(); this.pathTracer?.reset(); if(this.pathTracer)this.pathTracer.tiles.set(2,2); this.dirty = true;
  }
  setMode(mode) {
    if (!this.ready) return;
    if (mode === 'high' && this.highUnsupported) throw Error(this.highUnsupported);
    this.denoiser.cancel();this.scheduler.dispose();this.resetAdaptive();this.scheduler.phase='final';this.scheduler.dragging=false;this.scheduler.lastMotion=-Infinity;this.renderScale=1;this.renderer.setSize(this.width,this.height,false);
    this.mode = mode === 'high' ? 'high' : 'low'; this.failed = false; this.completed = false;
    this.scene.traverse(o => { if (o.userData.previewOnly) o.visible = this.mode === 'low'; if(o.userData.fogVolume) o.visible = this.mode === 'high'; });
    // Path tracer 0.0.23 treats alphaTest and stochastic opacity as mutually
    // exclusive. Disable the cutoff in high mode so PNG alpha is sampled as
    // fractional coverage, including for shadow rays. Keep a tiny raster
    // cutoff so fully transparent texels never write depth.
    const surfaceMaterials=new Set();
    this.scene.traverse(o=>{if(o.isMesh&&!o.userData.fogVolume)for(const m of Array.isArray(o.material)?o.material:[o.material])if(m?.map)surfaceMaterials.add(m);});
    for(const m of surfaceMaterials){const cutoff=this.mode==='high'?0:1/255;if(m.alphaTest!==cutoff){m.alphaTest=cutoff;m.needsUpdate=true;}}
    this.scene.environment = this.mode === 'high' ? this.rawEnvironment : this.previewEnvironment;
    if (this.mode === 'high') {
      this.onStatus('正在建立光追加速结构、编译 GPU 着色器…');
      if (!this.pathTracer) {
        this.pathTracer = new WebGLPathTracer(this.renderer);
        // The path tracer packs source maps into a separate texture array.
        // Its default linear filtering overrides the source maps' pixel filtering.
        const maps=this.pathTracer._pathTracer.material.textures;
        maps.magFilter=maps.minFilter=T.NearestFilter;maps.generateMipmaps=false;maps.needsUpdate=true;
        this.pathTracer.bounces = 6; this.pathTracer.tiles.set(2,2);
        this.pathTracer.multipleImportanceSampling = true;
        this.pathTracer.renderDelay = 0; this.pathTracer.minSamples = 1; this.pathTracer.fadeDuration = 0;
        this.pathTracer.filterGlossyFactor = 0.5;
        this.pathTracer.renderToCanvas=false; // present only completed sweeps, never each tile
        this.originalPresent=this.pathTracer.renderToCanvasCallback;
      }
      // Never shrink pixel-art atlases: a single lost texel can become a different
      // material, emission value or transparent hole. Match the original texel grid
      // whenever possible (all maps in a Blockbench atlas normally share dimensions).
      // The texture array uses a common grid; preserve exact dimensions for the active atlas.
      let textureWidth=1,textureHeight=1;
      this.scene.traverse(o=>{if(!o.isMesh)return;for(const m of Array.isArray(o.material)?o.material:[o.material])for(const key of ['map','roughnessMap','metalnessMap','emissiveMap','alphaMap']){const image=m?.[key]?.image;if(image?.width&&image?.height){textureWidth=Math.max(textureWidth,image.width);textureHeight=Math.max(textureHeight,image.height);}}});
      const maxSize=this.renderer.capabilities.maxTextureSize;
      if(textureWidth>maxSize||textureHeight>maxSize)throw Error('贴图尺寸超过 GPU 上限 '+maxSize+'，无法无损渲染');
      this.pathTracer.textureSize.set(textureWidth,textureHeight);
      this.pathTracer.setScene(this.scene, this.camera);
      this.emitterTable=buildEmitterTable(this.pathTracer,maxSize);
      const uniforms=this.pathTracer._pathTracer.material.uniforms;uniforms.emitterCount.value=this.emitterTable.count;uniforms.emitterRecordOffset.value=this.emitterTable.recordOffset;uniforms.emitterLookupOffset.value=this.emitterTable.lookupOffset;// Shared NEE fits the guaranteed 16-sampler budget.
      this.pendingEmitterFallback=null;this.emitterFallbackReason=null;this.compileStarted=0;
      this.meshEmitterSampling=!!this.emitterTable.count&&this.options.meshEmitterSampling!==false&&this.renderer.capabilities.maxTextures>=16;
      this.pathTracer._pathTracer.material.setDefine('FEATURE_MESH_EMITTERS',this.meshEmitterSampling?1:0);
      const fog=prepareFogBoxes(this.scene,this.pathTracer._materials);this.fogBounds=fog.bounds;uniforms.fogBoxCount.value=fog.count;uniforms.fogBoxInverse.value=fog.inverses;uniforms.fogBoxMaterial.value=fog.indices;
      this.pathTracer.reset();this.configurePhase('final');
    }
    this.paused = false; this.started = performance.now(); this.dirty = true;
  }
  disableMeshEmitters(reason){if(!this.meshEmitterSampling)return;this.meshEmitterSampling=false;this.pendingEmitterFallback=null;this.emitterFallbackReason=reason;this.compileStarted=0;this.pathTracer._pathTracer.material.setDefine('FEATURE_MESH_EMITTERS',0);this.reset();this.onStatus('正在切换兼容光追着色器…');}
  resetAdaptive(){this.adaptive.reset();if(this.pathTracer){const t=this.pathTracer._pathTracer;t.adaptiveSkip=null;t.adaptiveMask=null;t.material.stencilWrite=false;}}
  updateFogOrigin(){
    const m=this.pathTracer._pathTracer.material;
    if(!this.fogBounds?.length){m.uniforms.cameraMayBeInFog.value=false;return;}
    const box=new T.Box3().expandByPoint(this.camera.position);
    for(const x of [-1,1])for(const y of [-1,1])box.expandByPoint(new T.Vector3(x,y,-1).unproject(this.camera));
    box.expandByScalar((this.camera.bokehSize||0)*.0005+1e-4);
    m.uniforms.cameraMayBeInFog.value=this.fogBounds.some(b=>b.intersectsBox(box));
  }
  configurePhase(phase){
    this.resetAdaptive();
    const cfg=this.scheduler.configure(phase,this.width,this.height);
    this.renderScale=cfg.scale;
    this.renderer.setSize(Math.max(1,Math.round(this.width*cfg.scale)),Math.max(1,Math.round(this.height*cfg.scale)),false);
    this.pathTracer.tiles.set(cfg.tiles,cfg.tiles);this.pathTracer.bounces=cfg.bounces;
    this.pathTracer.reset();this.completed=false;this.denoiser.cancel();this.peaking.dirty=true;if(phase==='interactive')this.peaking.clear();
  }
  setFocusPeaking(enabled,canvas){this.peaking.setEnabled(enabled,canvas);}
  reset() { this.denoiser.cancel();this.resetAdaptive();this.pathTracer?.reset(); this.completed = false; this.paused = false; this.started = performance.now(); this.dirty = true; }
  redraw(){
    const pt=this.pathTracer;if(this.mode!=='high'||!pt||pt.samples<1)return;
    pt._quad.material.map=this.scheduler.phase==='final'&&this.denoiseEnabled&&this.denoiser.texture?this.denoiser.texture:pt.target.texture;
    pt._quad.material.opacity=1;this.originalPresent(pt.target,this.renderer,pt._quad);
  }
  setDenoise(enabled){this.denoiseEnabled=!!enabled;if(!enabled)this.denoiser.cancel();else if(this.completed)this.denoiser.run(this);this.redraw();}
  animate() {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(() => this.animate());
    if (!this.ready || this.failed) return;
    try {
      if(this.pendingEmitterFallback){this.disableMeshEmitters(this.pendingEmitterFallback);return;}
      if(!this.scheduler.poll())return;
      if(this.scheduler.desired()!=='interactive')this.peaking.update(this);
      if(this.paused)return;
      if (this.mode === 'low') {
        if (this.dirty) { this.renderer.render(this.scene, this.camera); this.dirty = false; this.onStatus(`渲染预览 · ${this.width} × ${this.height}`); }
      } else if (!this.completed) {
        const phase=this.scheduler.desired();
        if(phase!==this.scheduler.phase)this.configurePhase(phase);
        const pt=this.pathTracer,old=pt.samples;
        if(phase==='interactive'&&old>=1&&this.scheduler.scale!==this.renderScale)this.configurePhase(phase);
        if(phase==='interactive'&&pt.samples>=2)return;
        if(phase==='final'&&this.options.adaptive!==false&&this.samplesGoal>=128&&old>0&&Number.isInteger(old)){
          this.adaptive.inspect(pt,old);
          if(this.adaptive.pending)return;
          if(this.adaptive.frozen.size===pt.tiles.x*pt.tiles.y){this.completed=true;this.onStatus(`自适应采样完成 · ${old}/${this.samplesGoal}`);return;}
        }
        if(pt.isCompiling){
          if(!this.compileStarted)this.compileStarted=performance.now();
          if(this.meshEmitterSampling&&performance.now()-this.compileStarted>25000){this.disableMeshEmitters('发光着色器编译超时');return;}
          this.onStatus('正在编译 GPU 着色器…');return;
        }
        this.compileStarted=0;
        this.updateFogOrigin();this.scheduler.begin();
        let work=0;
        const budget=this.scheduler.budget();
        // Never cross a sweep boundary: adaptive statistics and tile changes
        // must use a completed, coherent image.
        do{
          const before=pt.samples;pt.renderSample();work++;
          if(pt.samples===before||Number.isInteger(pt.samples))break;
        }while(work<budget);
        const samples=Math.floor(pt.samples+1e-7),sweep=pt.samples>0&&Math.abs(pt.samples-samples)<1e-7&&pt.samples!==old;
        if(sweep){
          this.redraw();this.scheduler.tune();
          if(phase==='final'&&samples<16)pt.tiles.set(this.scheduler.tileGrid,this.scheduler.tileGrid);
        }
        this.completed=phase==='final'&&samples>=this.samplesGoal;
        if(this.failed){this.scheduler.submit(work);return;}
        const tileTotal=pt.tiles.x*pt.tiles.y,tileDone=Math.min(tileTotal,Math.round((pt.samples-samples)*tileTotal));
        const progress=tileDone>0?` · 区块 ${tileDone}/${tileTotal}`:'';
        this.onStatus(pt.isCompiling?'正在编译 GPU 着色器…':phase==='final'? `${samples}/${this.samplesGoal}采样${progress}${this.adaptive.frozenPixels?' · '+Math.round(100*this.adaptive.frozenPixels/(this.width*this.height))+'% 像素收敛':''}${this.emitterFallbackReason?' · 兼容光追':''}` : `交互预览 · ${Math.round(this.renderScale*100)}% · ${samples} spp`);
        this.scheduler.submit(pt.samples!==old?work:0);
      } else if(this.scheduler.phase==='final'&&this.denoiseEnabled){
        this.denoiser.run(this);
      }
    } catch (e) { if(this.scheduler.query&&!this.scheduler.fence)this.scheduler.submit();this.failed = true; this.onStatus('渲染失败：' + e.message + '；可切换低精档'); }
  }
  getPNG() {
    if (!this.ready || this.failed) throw Error('画面尚未准备好');
    if(this.mode==='high'&&this.scheduler.phase!=='final')throw Error('请停止操作并等待完整分辨率渲染');
    if (this.mode === 'high' && (!this.pathTracer || this.pathTracer.samples < 20)) throw Error('请等待至少完成 20 轮光追采样');
    if(this.mode==='high'&&this.denoiseEnabled&&!this.denoiser.texture){
      if(this.denoiser.error)throw Error('OIDN 降噪不可用，请关闭降噪后导出原图：'+this.denoiser.error);
      if(!this.completed)throw Error('请等待采样结束和 OIDN Small 降噪完成');
      this.denoiser.run(this);throw Error('OIDN Small 正在降噪，请稍后导出');
    }
    if (this.mode === 'low') this.renderer.render(this.scene, this.camera);
    else this.redraw();
    return this.canvas.toDataURL('image/png');
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true; ++this.generation; cancelAnimationFrame(this.frame);
    this.clearScene();
    this.denoiser.dispose();this.peaking.dispose();this.adaptive.dispose();
    this.canvas.removeEventListener('webglcontextlost', this.contextLost);
    this.renderer.dispose(); this.renderer.forceContextLoss();
  }
}
