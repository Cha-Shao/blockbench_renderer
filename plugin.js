/* Blockbench desktop plugin. MIT License. */
(function () {
 'use strict';
 const ID = 'blockbench_renderer';
 /* LIGHT_SYSTEM */
 /* VOLUME_SYSTEM */
 /* VIEWPORT_SYSTEM */
 let lightSystem;
 let volumeSystem;
 let viewportSystem;
 let nativeRuntime;
 function captureFillCoverage(ctx, coverage, before) {
   const width=ctx.canvas.width,height=ctx.canvas.height,restorers=[];
   const mask=document.createElement('canvas');mask.width=width;mask.height=height;
   const maskCtx=mask.getContext('2d');maskCtx.setTransform(ctx.getTransform());
   const mark=(x,y)=>{if(x<0||y<0||x>=width||y>=height)return;const pixel=y*width+x;if(!Painter.lock_alpha||before.data[pixel*4+3]>0)coverage[pixel]=1;};
   function replace(name,wrap){const original=ctx[name],descriptor=Object.getOwnPropertyDescriptor(ctx,name);if(typeof original!=='function')return;ctx[name]=wrap(original);restorers.push(()=>{if(descriptor)Object.defineProperty(ctx,name,descriptor);else delete ctx[name];});}
   // Face / element / selection fills use paths and clipping. Replay only their geometry onto a mask.
   for(const name of ['save','restore','beginPath','closePath','rect','roundRect','moveTo','lineTo','arc','arcTo','ellipse','bezierCurveTo','quadraticCurveTo','clip','translate','scale','rotate','transform','setTransform','resetTransform']) {
     if(typeof maskCtx[name]!=='function')continue;
     replace(name,original=>function(...args){const result=original.apply(this,args);maskCtx[name](...args);return result;});
   }
   for(const name of ['fill','fillRect'])replace(name,original=>function(...args){
     const result=original.apply(this,args);
     if(BarItems.slider_brush_opacity.get()>0){maskCtx.fillStyle='#ffffff';maskCtx.globalAlpha=1;maskCtx.globalCompositeOperation='source-over';maskCtx[name](...args);}
     return result;
   });
   // Connected-color fills write selected pixels directly to ImageData, including identical RGBA.
   replace('getImageData',original=>function(x,y,w,h,...args){
     const image=original.call(this,x,y,w,h,...args),pixels=image.data;
     const proxy=new Proxy(pixels,{
       get(target,key){const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;},
       set(target,key,value){const index=typeof key==='string'&&/^\d+$/.test(key)?Number(key):-1;
         if(index>=0&&index<target.length&&BarItems.slider_brush_opacity.get()>0){const pixel=Math.floor(index/4);mark(Math.trunc(x)+pixel%image.width,Math.trunc(y)+Math.floor(pixel/image.width));}
         return Reflect.set(target,key,value,target);
       }
     });
     Object.defineProperty(image,'data',{value:proxy,configurable:true});return image;
   });
   return ()=>{
     for(const restore of restorers.reverse())restore();
     const pixels=maskCtx.getImageData(0,0,width,height).data;
     for(let p=0;p<coverage.length;p++)if(pixels[p*4+3])mark(p%width,Math.floor(p/width));
   };
 }
 function getNativeRuntime(){if(!nativeRuntime){const runtime = NATIVE_RENDERER;nativeRuntime=runtime;}return nativeRuntime;}
 let renderSettingsPanel;
 let actions = [], panel, box, timer, originalEdit, originalInit, processHandle, originalColorPicker;
 const paintSliders = {};
 let originalTemplate, templateSync;
 const pbrChannels=['metallic','roughness','brightness'];
 function facePixels(face,texture,width=texture.canvas.width,height=texture.canvas.height) {
   const sx=width/texture.getUVWidth(),sy=height/texture.getUVHeight();
   if(Array.isArray(face.uv)) {
     const [x,y,X,Y]=face.uv,points=[[x,y],[X,y],[X,Y],[x,Y]];
     for(let i=0;i<((face.rotation||0)/90)%4;i++)points.push(points.shift());
     return points.map(p=>[p[0]*sx,p[1]*sy]);
   }
   return face.getSortedVertices().map(v=>[face.uv[v][0]*sx,face.uv[v][1]*sy]);
 }
 function remapPixels(target,source,from,to,value) {
   // Rasterize the same face triangles in its old and new UV positions.
   const w=target.width,h=target.height,d=target.data;
   for(let i=1;i<to.length-1;i++) {
     const ids=[0,i,i+1],[a,b,c]=ids.map(j=>to[j]);
     const det=(b[1]-c[1])*(a[0]-c[0])+(c[0]-b[0])*(a[1]-c[1]);if(Math.abs(det)<1e-8)continue;
     const left=Math.max(0,Math.floor(Math.min(a[0],b[0],c[0]))),right=Math.min(w,Math.ceil(Math.max(a[0],b[0],c[0])));
     const top=Math.max(0,Math.floor(Math.min(a[1],b[1],c[1]))),bottom=Math.min(h,Math.ceil(Math.max(a[1],b[1],c[1])));
     for(let y=top;y<bottom;y++)for(let x=left;x<right;x++) {
       const u=((b[1]-c[1])*(x+.5-c[0])+(c[0]-b[0])*(y+.5-c[1]))/det;
       const v=((c[1]-a[1])*(x+.5-c[0])+(a[0]-c[0])*(y+.5-c[1]))/det,z=1-u-v;
       if(u< -1e-6||v< -1e-6||z< -1e-6)continue;
       const n=(y*w+x)*4;let sample=value;
       if(source&&from?.length===to.length) {
         const p=ids.map(j=>from[j]),px=Math.floor(u*p[0][0]+v*p[1][0]+z*p[2][0]),py=Math.floor(u*p[0][1]+v*p[1][1]+z*p[2][1]);
         if(px>=0&&py>=0&&px<source.width&&py<source.height)sample=source.data[(py*source.width+px)*4];
       }
       d[n]=d[n+1]=d[n+2]=sample;d[n+3]=255;
     }
   }
 }
 function syncTemplateMaps({texture,elements,resolution_multiplier=1}) {
   if(!templateSync||!texture||isMap(texture))return;
   const state=templateSync,defaults=values();state.result=[];
   for(const channel of pbrChannels) {
     const existing=map(texture,channel,false),old=state.maps.get(texture.uuid)?.[channel];
     const canvas=document.createElement('canvas');canvas.width=Math.max(texture.canvas.width,Math.round(texture.getUVWidth()*resolution_multiplier));canvas.height=Math.max(texture.canvas.height,Math.round(texture.getUVHeight()*resolution_multiplier));
     const ctx=canvas.getContext('2d'),fallback=channel==='roughness'?128:0;
     ctx.fillStyle=`rgb(${fallback},${fallback},${fallback})`;ctx.fillRect(0,0,canvas.width,canvas.height);
     if(old){const copy=document.createElement('canvas');copy.width=old.width;copy.height=old.height;copy.getContext('2d').putImageData(old,0,0);ctx.drawImage(copy,0,0);}
     const output=ctx.getImageData(0,0,canvas.width,canvas.height);
     for(const element of elements)for(const [key,face]of Object.entries(element.faces||{})) {
       if(face.getTexture()!==texture)continue;
       const before=state.faces.get(element.uuid+':'+key),source=before&&state.maps.get(before.texture)?.[channel];
       remapPixels(output,source,before?.points,facePixels(face,texture,canvas.width,canvas.height),source?fallback:Math.round(defaults[channel]*255));
     }
     ctx.putImageData(output,0,0);
     const result=existing||createMap(texture,channel,canvas);
     if(existing)result.updateSource(canvas.toDataURL());
     result.uv_width=texture.getUVWidth();result.uv_height=texture.getUVHeight();
     state.result.push(result);
   }
 }
 let writing = false, lightPreview, renderWindow, pluginInstance, fileSystem;
 const listeners = [];
 const clamp = v => Math.max(0, Math.min(1, Number(v) || 0));
 const baseName = t => t.name.replace(/\.png$/i, '').replace(/_(roughness|metallic|brightness)$/i, '');
 const isMap = t => !!t?.pbr_map_channel || /_(roughness|metallic|brightness)(\.png)?$/i.test(t?.name||'');
 const textureGroup = t => t?.group || '';
 function createMap(t,channel,canvas) {
   return new Texture({name:baseName(t)+'_'+channel+'.png',group:textureGroup(t),pbr_map_owner:t.uuid,pbr_map_channel:channel,uv_width:t.getUVWidth(),uv_height:t.getUVHeight(),keep_size:true}).fromDataURL(canvas.toDataURL()).add(false);
 }
 const notify = s => Blockbench.showQuickMessage(s, 3500);
 function on(event, fn) { Blockbench.on(event, fn); listeners.push([event, fn]); }
 function source() { return Texture.selected && !isMap(Texture.selected) ? Texture.selected : null; }
 function map(t, channel, create = true) {
   if(!t||isMap(t))return null;
   const name = baseName(t) + '_' + channel, group=textureGroup(t);
   const members=Texture.all.filter(x=>textureGroup(x)===group);
   let result=members.find(x=>x.pbr_map_owner===t.uuid&&x.pbr_map_channel===channel);
   // Old projects have name-only maps. Adopt only unambiguous matches inside this group.
   if(!result&&members.filter(x=>!isMap(x)&&baseName(x)===baseName(t)).length===1)result=members.find(x=>!x.pbr_map_owner&&x.name.replace(/\.png$/i,'')===name);
   if (!result && create) {
     const c = document.createElement('canvas'); c.width = t.width; c.height = t.height;
     const ctx = c.getContext('2d'), v = channel === 'roughness' ? 128 : 0;
     ctx.fillStyle = `rgb(${v},${v},${v})`; ctx.fillRect(0, 0, c.width, c.height);
     result = createMap(t,channel,c);
   }
   return result;
 }
 function values() { return {metallic: clamp(paintSliders.metallic.get()), roughness: clamp(paintSliders.roughness.get()), brightness: clamp(paintSliders.brightness.get())}; }
 function fillMaps(groupWide=false) {
   const selected=Texture.selected, t=source();
   const group=selected?.getGroup?.();
   const bases=groupWide&&group?group.getTextures().filter(x=>!isMap(x)):t?[t]:[];
   if(!bases.length)return notify(groupWide?'请先选择纹理组中的贴图':'请先选择基础颜色贴图');
   if(groupWide&&!group)return notify('请先选择纹理组中的贴图');
   const existing=[...new Set(bases.flatMap(t=>pbrChannels.map(k=>map(t,k,false)).filter(Boolean)))];
   Undo.initEdit({textures:existing,bitmap:true});
   const v=values(),maps=[];
   for(const base of bases)for(const key of pbrChannels){
     const m=map(base,key);maps.push(m);
     m.edit(c=>{const ctx=c.getContext('2d'),n=Math.round(v[key]*255);ctx.fillStyle=`rgb(${n},${n},${n})`;ctx.fillRect(0,0,c.width,c.height);},{no_undo:true});
   }
   Undo.finishEdit(groupWide?'设置纹理组 PBR 材质':'设置 PBR 材质',{textures:[...new Set(maps)],bitmap:true});
   viewportSystem?.invalidate();
 }
 function saveMaps() {
   const t = source(); if (!t) return notify('请先选择基础颜色贴图');
   const fs = fileSystem || (fileSystem = require('fs', {message: '保存粗糙度、金属度和自发光 PNG。内置渲染不需要此权限。'})), path = require('path');
   if (!fs) return notify('未允许保存文件');
   const save = dir => {
     const group=t.getGroup?.();
     if(group){const safe=group.name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'')||'group';dir=path.join(dir,safe+'_'+group.uuid.slice(0,8));fs.mkdirSync(dir,{recursive:true});}
     for (const k of ['roughness', 'metallic', 'brightness']) {
       const m = map(t, k), file = path.join(dir, baseName(t) + '_' + k + '.png');
       fs.writeFileSync(file, Buffer.from(m.getBase64(), 'base64')); m.path = file; m.saved = true;
     }
     notify('已保存粗糙度、金属度和自发光 PNG');
   };
   if (t.path && fs.existsSync(t.path)) save(path.dirname(t.path));
   else { const dir = Blockbench.pickDirectory({title: '选择 PBR 贴图保存目录'}); if (dir) save(dir); }
 }
 function refreshLights() { lightSystem?.refresh(); }
 function exportScene(dir) {
   const fs = dir ? require('fs') : null, path = dir ? require('path') : null, materials = {}, meshes = [];
   Texture.all.filter(t => !isMap(t)).forEach(t => {
     const entry = {};
     for (const k of ['color', 'roughness', 'metallic', 'brightness']) {
       const m = k === 'color' ? t : map(t, k, false); if (!m) continue;
       if (dir) { const file = path.join(dir, t.uuid + '_' + k + '.png'); fs.writeFileSync(file, Buffer.from(m.getBase64(), 'base64')); entry[k] = file; }
       else entry[k] = m.getDataURL();
     }
     materials[t.uuid] = entry;
   });
   Project.model_3d.updateMatrixWorld(true);
   Project.model_3d.traverse(obj => {
     if (!obj.isMesh || !obj.geometry || !obj.visible) return;
     for (let p=obj;p;p=p.parent) if(p.type==='pbr_light'||p.type==='pbr_volume'||p.userData?.pbrLightGuide) return;
     for (let p = obj.parent; p; p = p.parent) if (!p.visible) return;
     const g = obj.geometry, pos = g.attributes.position, uv = g.attributes.uv;
     if (!pos) return;
     const idx = g.index, count = idx ? idx.count : pos.count;
     const groups = g.groups.length ? g.groups : [{start: 0, count, materialIndex: 0}];
     const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
     for (const group of groups) {
       const mat = Array.isArray(obj.material) ? mats[group.materialIndex] : mats[0]; if (!mat || mat.visible === false) continue;
       const texture = Texture.all.find(t => !isMap(t) && (t.uuid===mat.userData?.pbrTextureUUID || t.getOwnMaterial()?.map === mat.map));
       const vertices = [], uvs = [];
       for (let i = group.start; i < Math.min(group.start + group.count, count); i++) {
         const n = idx ? idx.getX(i) : i;
         const v = new THREE.Vector3().fromBufferAttribute(pos, n).applyMatrix4(obj.matrixWorld);
         vertices.push([v.x / 16, -v.z / 16, v.y / 16]);
         uvs.push(uv ? [uv.getX(n), uv.getY(n)] : [0, 0]);
       }
       if (obj.matrixWorld.determinant() < 0) for (let i = 0; i + 2 < vertices.length; i += 3) { [vertices[i+1], vertices[i+2]] = [vertices[i+2], vertices[i+1]]; [uvs[i+1], uvs[i+2]] = [uvs[i+2], uvs[i+1]]; }
       meshes.push({vertices, uvs, material: texture?.uuid, color: mat.color ? '#' + mat.color.getHexString() : '#ffffff'});
     }
   });
   const preview = Preview.selected, c = preview.camera; c.updateMatrixWorld(true);
   const position = new THREE.Vector3(); c.getWorldPosition(position);
   const convert = v => [v.x / 16, -v.z / 16, v.y / 16];
   return {meshes, materials, volumes: volumeSystem ? volumeSystem.getVolumes() : [], lights: lightSystem ? lightSystem.getLights() : [], camera: {position: convert(position), target: convert(preview.controls.target), ortho: c.isOrthographicCamera, fov: c.fov || 45, scale: c.isOrthographicCamera ? (c.top - c.bottom) / c.zoom / 16 : 1}};
 }
 function savedRenderDimension(axis) {
   const value=Number(localStorage.getItem(ID + '_render_' + axis));
   return Number.isFinite(value)&&value>0 ? Math.max(64,Math.min(8192,Math.round(value))) : 512;
 }
 function rememberRenderSize(size) {
   for(const axis of ['width','height']) {
     const value=Number(size[axis]);
     if(Number.isFinite(value)&&value>0)localStorage.setItem(ID + '_render_' + axis,String(Math.max(64,Math.min(8192,Math.round(value)))));
   }
 }
 function renderColor(value) {
   const color=typeof value==='string'?value:value?.toHexString?.();
   return /^#[0-9a-f]{6}$/i.test(color||'')?color.toLowerCase():'#ffffff';
 }
 function savedRenderSettings() {
   let v={};try{v=JSON.parse(localStorage.getItem(ID+'_render_settings')||'{}')||{};}catch{}
   return {samples:['20','50','100','200','500'].includes(String(v.samples))?String(v.samples):'50',denoise:v.denoise!==false,world:Number.isFinite(v.world)?Math.max(0,Math.min(10,v.world)):0.7,worldColor:renderColor(v.worldColor),transparent:v.transparent===true};
 }
 function rememberRenderSettings(v) {
   rememberRenderSize(v);
   localStorage.setItem(ID+'_render_settings',JSON.stringify({samples:String(v.samples),denoise:v.denoise!==false,world:Math.max(0,Math.min(10,Number(v.world)||0)),worldColor:renderColor(v.worldColor),transparent:!!v.transparent}));
 }
 function rememberRenderCamera(windowState=renderWindow) {
   const state=windowState?.session?.getCameraState();
   if(!state||!windowState.project)return;
   if(JSON.stringify(windowState.project.pbr_render_camera)!==JSON.stringify(state)) {
     windowState.project.pbr_render_camera=state;windowState.project.saved=false;
   }
 }
 function validRenderCamera(c) {
   return c&&['position','target'].every(k=>Array.isArray(c[k])&&c[k].length===3&&c[k].every(Number.isFinite))&&Number.isFinite(c.fov)&&c.fov>=1&&c.fov<=179&&Number.isFinite(c.scale)&&c.scale>0;
 }
 function closeRenderWindow() {
   if (!renderWindow) return;
   rememberRenderSettings(Object.assign({},...renderWindow.forms.map(f=>f.getResult())));
   rememberRenderCamera();
   renderWindow.layoutObserver?.disconnect();
   clearTimeout(renderWindow.refreshTimer); renderWindow.session?.dispose(); renderWindow.forms?.forEach(f => f.delete()); renderWindow.host?.remove(); renderSettingsPanel?.node.replaceChildren();
   pluginInstance.renderSession = null; renderWindow = null;
 }
 function nativeRender(mode = 'high') {
   if (!Project) return;
   if (renderWindow) return;
   const runtime = getNativeRuntime();
   const initialScene=exportScene();
   if(validRenderCamera(Project.pbr_render_camera))initialScene.camera=JSON.parse(JSON.stringify(Project.pbr_render_camera));
   const initialCamera=initialScene.camera, remembered=savedRenderSettings();
   const root = document.createElement('div'); root.className = 'pbr_render_layout';
   root.innerHTML = `<style>
     #pbr_native_render {position:absolute;inset:0;z-index:10;display:flex;flex-direction:column;box-sizing:border-box;background:var(--color-back);overflow:hidden}
     #pbr_native_render .pbr_render_layout {padding:12px;box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);gap:20px;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden}
     #panel_pbr_render_settings .pbr_settings {display:flex;flex-direction:column;gap:22px;padding:12px;min-width:0;min-height:0;overflow:auto}
     #panel_pbr_render_settings .pbr_section {display:flex;flex-direction:column;gap:12px}
     #panel_pbr_render_settings .pbr_section h3 {font-size:14px;font-weight:600;margin:0;padding-bottom:8px;border-bottom:1px solid var(--color-border)}
     #panel_pbr_render_settings .pbr_settings .form_bar {margin-bottom:12px}
     #panel_pbr_render_settings .pbr_settings .numeric_input,#panel_pbr_render_settings .pbr_settings .bb-select {width:100%;max-width:100%;box-sizing:border-box}
     #pbr_native_render .pbr_preview {min-width:0;min-height:0;display:grid;grid-template-rows:20px minmax(0,1fr) auto;gap:10px;overflow:hidden}
     #pbr_native_render [name=status] {min-width:0;font-size:12px;color:var(--color-subtle_text);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
     #pbr_native_render [name=viewport] {min-width:0;min-height:0;position:relative;background:var(--color-back);display:flex;align-items:center;justify-content:center;overflow:hidden}
     #pbr_native_render canvas {display:block;flex:none;touch-action:none;image-rendering:pixelated}
     #pbr_native_render canvas[name=render_image] {background:repeating-conic-gradient(#333 0% 25%,#3b3b3b 0% 50%) 0/20px 20px}
     #pbr_native_render canvas[name=focus_peaking] {position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);pointer-events:none;z-index:1}
     #pbr_native_render [name=preview_overlay] {position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;padding:16px;box-sizing:border-box;pointer-events:none;background:rgba(18,18,18,.72);color:#f5f5f5;text-align:center}
     #pbr_native_render [name=preview_overlay][hidden] {display:none}
     #pbr_native_render .pbr_overlay_title {font-size:17px;font-weight:600;line-height:1.4}
     #pbr_native_render .pbr_overlay_detail {font-size:12px;line-height:1.5;opacity:.75;max-width:90%;overflow-wrap:anywhere}
     #pbr_native_render .pbr_overlay_spinner {width:24px;height:24px;border:2px solid rgba(255,255,255,.2);border-top-color:var(--color-accent,#fff);border-radius:50%;box-sizing:border-box;animation:pbr_preview_spin .8s linear infinite;margin-bottom:4px}
     #pbr_native_render [name=preview_overlay][data-state=error] .pbr_overlay_spinner {display:none}
     @keyframes pbr_preview_spin {to {transform:rotate(360deg)}}
     @media (prefers-reduced-motion:reduce) {#pbr_native_render .pbr_overlay_spinner {animation:none}}
     #pbr_native_render .pbr_buttons {display:flex;flex-wrap:wrap;gap:8px;min-width:0}
     #pbr_native_render .pbr_buttons button[aria-pressed="true"] {background:var(--color-accent);color:var(--color-accent_text)}
     #pbr_native_render .pbr_buttons button {flex:1 1 80px;min-width:0;min-height:30px}
   </style>
   <aside class="pbr_settings">
     <section class="pbr_section" name="render"><h3>渲染</h3>
     </section>
     <section class="pbr_section" name="output"><h3>输出</h3>
     </section>
     <section class="pbr_section" name="camera"><h3>摄像机</h3></section>
     <section class="pbr_section" name="environment"><h3>环境</h3>
     </section>
   </aside>
   <main class="pbr_preview"><div name="status"></div><div name="viewport"><canvas name="render_image"></canvas><canvas name="focus_peaking"></canvas><div name="preview_overlay" data-state="preparing" role="status" aria-live="polite"><div class="pbr_overlay_spinner" aria-hidden="true"></div><div class="pbr_overlay_title">准备中…</div><div class="pbr_overlay_detail">正在读取材质和模型…</div></div></div>
     <div class="pbr_buttons"><button name="pause">暂停</button><button name="export">导出 PNG</button></div>
   </main>`;
   const forms = [new InputForm({
     samples: {label: '采样次数', type: 'select', full_width: true, options: {'20':'20','50':'50','100':'100','200':'200','500':'500'}, value: remembered.samples},
     denoise: {label:'降噪',type:'checkbox',value:remembered.denoise}
   }), new InputForm({
     width: {label: '宽', type: 'number', full_width: true, min:64, max:8192, step:1, force_step:true, value:savedRenderDimension('width')},
     height: {label: '高', type: 'number', full_width: true, min:64, max:8192, step:1, force_step:true, value:savedRenderDimension('height')}
   }), new InputForm({
     world: {label:'环境光', type:'number', full_width:true, min:0, max:10, step:0.1, value:remembered.world},
     worldColor: {label:'环境光颜色', type:'color', value:remembered.worldColor},
     transparent: {label:'透明背景', type:'checkbox', value:remembered.transparent}
   }), new InputForm({
     projection:{label:'投影',type:'select',options:{perspective:'透视',ortho:'正交'},value:initialCamera.ortho?'ortho':'perspective'},
     focal_length:{label:'焦距（mm）',description:'按全画幅 36×24 mm 换算，使用 24 mm 画幅高度',type:'number',min:1,max:1000,step:1,value:Number((24/(2*Math.tan(initialCamera.fov*Math.PI/360))).toFixed(2)),condition:result=>result.projection==='perspective'},
     dof_enabled:{label:'景深',type:'checkbox',value:typeof initialCamera.dofEnabled==='boolean'?initialCamera.dofEnabled:initialCamera.fStop!=null,condition:result=>result.projection==='perspective'},
     aperture:{label:'光圈',type:'number',min:.1,max:2147483647,step:.1,value:Math.min(2147483647,Math.max(.1,Number(initialCamera.fStop)||22)),condition:result=>result.projection==='perspective'&&result.dof_enabled},
     focus_distance:{label:'对焦距离（m）',description:'沿摄像机光轴的距离，16 个 BB 单位 = 1 m',type:'number',min:.01,max:10000,step:.01,value:Number(Math.max(.01,initialCamera.focusDistance||Math.hypot(...initialCamera.position.map((v,i)=>v-initialCamera.target[i]))).toFixed(2)),condition:result=>result.projection==='perspective'&&result.dof_enabled},
     focus_peaking:{label:'对焦峰值显示',type:'checkbox',value:localStorage.getItem(ID+'_focus_peaking')==='true',condition:result=>result.projection==='perspective'&&result.dof_enabled}
   })];
   ['render','output','environment','camera'].forEach((name,i) => root.querySelector('[name=' + name + ']').append(forms[i].node));
   const settings=root.querySelector('.pbr_settings');renderSettingsPanel.node.replaceChildren(settings);renderSettingsPanel.update();
   const status = root.querySelector('[name=status]'),overlay=root.querySelector('[name=preview_overlay]');
   const overlayTitle=overlay.querySelector('.pbr_overlay_title'),overlayDetail=overlay.querySelector('.pbr_overlay_detail');
   const updateStatus=s=>{
     status.textContent=s;
     const error=/^(渲染(?:准备)?失败|GPU 着色器编译失败|GPU 上下文丢失|无法创建 GPU 渲染器)/.test(s);
     const preparing=/^正在(?:读取|建立|编译|切换|初始化)/.test(s);
     if(error||preparing){
       overlay.dataset.state=error?'error':'preparing';
       overlayTitle.textContent=error?'渲染失败':'准备中…';
       overlayDetail.textContent=s;
       overlay.hidden=false;
     }else if(/^渲染预览|^自适应采样完成/.test(s)||Number(s.match(/^(\d+)\/\d+采样/)?.[1])>=1||Number(s.match(/ · (\d+) spp/)?.[1])>=1){
       // The renderer presents only completed sweeps, not partial tiles.
       overlay.hidden=true;
     }else if(!overlay.hidden&&overlay.dataset.state==='preparing'&&(/采样|spp/.test(s))){
       overlayDetail.textContent='正在生成首张预览…';
     }
   };
   const host=document.createElement('div');host.id='pbr_native_render';host.append(root);document.querySelector('#center').append(host);
   let session;
   try { session = new runtime.RenderSession(root.querySelector('canvas'), updateStatus,(state,error)=>{const bar=forms[0].form_data.denoise.bar,label=bar.querySelector('.name_space_left');if(label)label.textContent='降噪';bar.title=error||({idle:'OIDN HDR · HDR + 底色 + 法线',loading:'加载中',running:'处理中',ready:'降噪完成',error:'降噪不可用'})[state]||'';}); }
   catch (e) { host.remove();forms.forEach(f=>f.delete());notify('无法创建 GPU 渲染器：' + e.message); return; }
   renderWindow = {host, session, root, forms,project:Project}; pluginInstance.renderSession = session;
   const viewport=root.querySelector('[name=viewport]'),canvas=root.querySelector('[name=render_image]'),peak=root.querySelector('[name=focus_peaking]');
   const fitPreview=()=>{const output=forms[1].getResult(),aspect=Number(output.width)/Number(output.height),width=Math.max(1,Math.min(viewport.clientWidth,viewport.clientHeight*aspect));canvas.style.width=peak.style.width=overlay.style.width=width+'px';canvas.style.height=peak.style.height=overlay.style.height=width/aspect+'px';};
   const layoutObserver=new ResizeObserver(fitPreview);layoutObserver.observe(viewport);layoutObserver.observe(canvas);renderWindow.layoutObserver=layoutObserver;
   fitPreview();
   const syncPause=()=>{const button=root.querySelector('[name=pause]');button.textContent=session.paused?'继续':'暂停';button.setAttribute('aria-pressed',String(!!session.paused));};
   syncPause();
   const options = () => { const v = Object.assign({}, ...forms.map(f => f.getResult())); return {...v, worldColor:renderColor(v.worldColor), mode:'high', samples:Number(v.samples)}; };
   let loading = false;
   const refresh = async () => {
     if (loading) return;
     loading = true; settings.inert = true; root.querySelectorAll('button').forEach(el => el.disabled = true);
     try {
       updateStatus('正在读取材质和模型…');
       // Give the browser a chance to paint the preparation overlay before scene setup.
       await new Promise(resolve=>setTimeout(resolve,0));
       if(session.disposed)return;
       const data=exportScene(),camera=session.getCameraState()||initialCamera;
       const lens=forms[3].getResult();
       data.camera={...camera,fov:2*Math.atan(24/(2*(Number(lens.focal_length)||29)))*180/Math.PI,fStop:lens.aperture??camera.fStop,dofEnabled:lens.dof_enabled??camera.dofEnabled??(camera.fStop!=null),focusDistance:lens.focus_distance??camera.focusDistance};
       await session.load(data, options());
       session.setFocusPeaking(lens.focus_peaking??(localStorage.getItem(ID+'_focus_peaking')==='true'),peak);
       fitPreview();
       session.controls.addEventListener('change',()=>rememberRenderCamera());
     }
     catch (e) { updateStatus('渲染准备失败：' + e.message); }
     finally { loading = false; settings.inert = false; root.querySelectorAll('button').forEach(el => el.disabled = false); syncPause(); }
   };
   forms[0].on('change', ({changed_keys = []}) => { if (loading) return; rememberRenderSettings(options()); if (changed_keys.includes('samples')) { session.samplesGoal = options().samples;session.reset(); syncPause(); } if(changed_keys.includes('denoise')){try{session.setDenoise(options().denoise);}catch(e){loading=true;try{forms[0].setValues({denoise:session.denoiseEnabled});rememberRenderSettings(options());}finally{loading=false;}notify(e.message);}} });
   forms[1].on('change', () => { if (loading) return; const o=options();try{session.setSize(o.width,o.height);rememberRenderSettings(o);fitPreview();session.reset();syncPause();}catch(e){loading=true;try{if(session.width&&session.height)forms[1].setValues({width:session.width,height:session.height});}finally{loading=false;}notify(e.message);} });
   forms[2].on('change', () => { if (loading) return; rememberRenderSettings(options()); clearTimeout(renderWindow.refreshTimer); renderWindow.refreshTimer=setTimeout(()=>{session.setEnvironmentOptions(options());syncPause();},200); });
   forms[3].on('change',({changed_keys=[]}={})=>{if(loading)return;const v=forms[3].getResult();if(!changed_keys.length||changed_keys.some(k=>k!=='focus_peaking')){session.setCameraOptions(v);rememberRenderCamera();syncPause();}if(!changed_keys.length||changed_keys.includes('focus_peaking')||changed_keys.includes('dof_enabled')||changed_keys.includes('projection')){if(v.focus_peaking!=null&&(!changed_keys.length||changed_keys.includes('focus_peaking')))localStorage.setItem(ID+'_focus_peaking',String(!!v.focus_peaking));session.setFocusPeaking(v.focus_peaking??(localStorage.getItem(ID+'_focus_peaking')==='true'),peak);}});
   root.querySelector('[name=pause]').onclick = e => { session.paused = !session.paused; syncPause(); };
   root.querySelector('[name=export]').onclick = () => { try { Blockbench.export({type: 'PNG', extensions: ['png'], savetype: 'image', name: baseName({name: Project.name || 'render'}) + '_' + session.mode, content: session.getPNG()}); } catch (e) { notify(e.message); } };
   refresh();
 }
 function render() {
   if (processHandle) return notify('已有渲染任务进行中');
   const dialog = new Dialog({id: 'cycles_render_options', title: 'Cycles 光追渲染', form: {
     blender: {label: 'Blender 可执行文件', type: 'text', value: localStorage.getItem(ID + '_blender') || 'blender'},
     width: {label: '宽度', type: 'number', min: 64, max: 8192, value: 1024}, height: {label: '高度', type: 'number', min: 64, max: 8192, value: 1024},
     samples: {label: '采样数', type: 'number', min: 1, max: 4096, value: 128}, transparent: {label: '透明背景', type: 'checkbox', value: true},
     world: {label: '环境亮度', type: 'number', min: 0, max: 10, value: savedRenderSettings().world}, worldColor: {label:'环境光颜色', type:'color', value:savedRenderSettings().worldColor}
   }, onConfirm(v) {
     const output = Blockbench.pickDirectory({title: '选择渲染输出文件夹'}); if (!output) return;
     dialog.hide(); localStorage.setItem(ID + '_blender', v.blender);
     const fs = require('fs'), path = require('path'), os = require('os');
     const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blockbench-cycles-'));
     try {
       const data = exportScene(dir); data.options = {...v, worldColor:renderColor(v.worldColor)}; data.output = path.join(output, 'render_' + Date.now() + '.png');
       fs.writeFileSync(path.join(dir, 'scene.json'), JSON.stringify(data)); fs.writeFileSync(path.join(dir, 'render.py'), PYTHON);
       const child = require('child_process').spawn(v.blender.replace(/^"|"$/g, ''), ['--background', '--python', path.join(dir, 'render.py'), '--', path.join(dir, 'scene.json')], {windowsHide: true});
       processHandle = child; let log = '';
       child.stdout.on('data', d => { log = (log + d).slice(-20000); }); child.stderr.on('data', d => { log = (log + d).slice(-20000); });
       child.on('error', e => { processHandle = null; notify('无法启动 Blender：请检查可执行文件路径'); fs.writeFileSync(path.join(dir, 'error.txt'), String(e)); });
       child.on('close', code => { processHandle = null; if (code === 0 && fs.existsSync(data.output)) { Blockbench.showItemInFolder(data.output); notify('Cycles 渲染完成'); } else { fs.writeFileSync(path.join(dir, 'error.txt'), log); Blockbench.showItemInFolder(path.join(dir, 'error.txt')); notify('渲染失败，请查看日志'); } });
       notify('Cycles 正在后台渲染，可继续编辑');
     } catch (e) { notify('导出失败：' + e.message); }
   }}); dialog.show();
 }
 const PYTHON = `import bpy, json, sys, math
from mathutils import Vector
d=json.load(open(sys.argv[sys.argv.index('--')+1], encoding='utf-8'))
bpy.ops.object.select_all(action='SELECT'); bpy.ops.object.delete(use_global=False)
s=bpy.context.scene; s.render.engine='CYCLES'; s.cycles.samples=int(d['options']['samples']); s.cycles.use_denoising=True
s.render.resolution_x=int(d['options']['width']); s.render.resolution_y=int(d['options']['height']); s.render.resolution_percentage=100
s.render.film_transparent=d['options']['transparent']; s.render.image_settings.file_format='PNG'; s.render.image_settings.color_mode='RGBA'
s.world.use_nodes=True; bg=s.world.node_tree.nodes['Background']; bg.inputs['Strength'].default_value=d['options']['world']; h=d['options'].get('worldColor','#ffffff').lstrip('#'); rgb=[int(h[i:i+2],16)/255 for i in (0,2,4)]; bg.inputs['Color'].default_value=tuple(v/12.92 if v<=0.04045 else ((v+0.055)/1.055)**2.4 for v in rgb)+(1,)
materials={}
for key, maps in d['materials'].items():
 m=bpy.data.materials.new(key); m.use_nodes=True; n=m.node_tree.nodes; p=n.get('Principled BSDF')
 for channel, file in maps.items():
  t=n.new('ShaderNodeTexImage'); t.image=bpy.data.images.load(file, check_existing=True); t.interpolation='Closest'
  if channel!='color': t.image.colorspace_settings.name='Non-Color'
  if channel=='brightness':
   gain=n.new('ShaderNodeMath'); gain.operation='MULTIPLY'; gain.inputs[1].default_value=12; m.node_tree.links.new(t.outputs['Color'],gain.inputs[0]); m.node_tree.links.new(gain.outputs[0],p.inputs['Emission Strength'])
  else: m.node_tree.links.new(t.outputs['Color'],p.inputs[{'color':'Base Color','roughness':'Roughness','metallic':'Metallic'}[channel]])
  if channel=='color':
   m.node_tree.links.new(t.outputs['Alpha'],p.inputs['Alpha'])
   if 'brightness' in maps: m.node_tree.links.new(t.outputs['Color'],p.inputs['Emission Color'])
 materials[key]=m
for item in d['meshes']:
 mesh=bpy.data.meshes.new('Blockbench'); verts=item['vertices']; mesh.from_pydata(verts,[],[(i,i+1,i+2) for i in range(0,len(verts)-2,3)]); mesh.update()
 ob=bpy.data.objects.new('Model',mesh); s.collection.objects.link(ob); layer=mesh.uv_layers.new()
 for poly in mesh.polygons:
  for li in poly.loop_indices: layer.data[li].uv=item['uvs'][mesh.loops[li].vertex_index]
 if item.get('material') in materials: mesh.materials.append(materials[item['material']])
def coord(v): return Vector((v[0]/16,-v[2]/16,v[1]/16))
for item in d['lights']:
 light=bpy.data.lights.new(item['name'],item['type']); light.energy=item['power']; h=item['color'].lstrip('#'); rgb=[int(h[i:i+2],16)/255 for i in (0,2,4)]; light.color=[v/12.92 if v<=0.04045 else ((v+0.055)/1.055)**2.4 for v in rgb]
 ob=bpy.data.objects.new(item['name'],light); s.collection.objects.link(ob); ob.location=coord(item['position']); direction=coord(item['target'])-ob.location
 if direction.length: ob.rotation_euler=direction.to_track_quat('-Z','Y').to_euler()
 if item['type']=='AREA': light.shape='RECTANGLE'; light.size=item.get('width',item['size'])/16; light.size_y=item.get('height',item['size'])/16
 if item['type'] in ('POINT','SPOT'): light.shadow_soft_size=item['size']/16
 if item['type']=='SPOT': light.spot_size=math.radians(item['angle'])
c=d['camera']; cam=bpy.data.cameras.new('Camera'); ob=bpy.data.objects.new('Camera',cam); s.collection.objects.link(ob); ob.location=c['position']; direction=Vector(c['target'])-ob.location; ob.rotation_euler=direction.to_track_quat('-Z','Y').to_euler(); s.camera=ob
cam.clip_start=0.001; cam.clip_end=10000
if c['ortho']: cam.type='ORTHO'; cam.ortho_scale=c['scale']*max(1,s.render.resolution_x/s.render.resolution_y)
else: cam.sensor_fit='VERTICAL'; cam.angle=math.radians(c['fov'])
s.render.filepath=d['output']; bpy.ops.wm.save_as_mainfile(filepath=d['output']+'.blend'); bpy.ops.render.render(write_still=True)
`;
 Plugin.register(ID, {title: 'Blockbench Renderer', author: 'Codex', description: 'PBR 绘画、大纲光源、实时 PBR 显示模式与 GPU 路径追踪渲染', icon: 'light_mode', version: '0.4.0', min_version: '5.0.0', variant: 'desktop',
 onload() {
   pluginInstance = this;
   this.cameraProperty = new Property(ModelProject,'object','pbr_render_camera',{default:{}});
   this.mapOwnerProperty=new Property(Texture,'string','pbr_map_owner',{default:''});
   this.mapChannelProperty=new Property(Texture,'string','pbr_map_channel',{default:''});
   this.projectProperty = new Property(ModelProject, 'array', 'cycles_lights', {default: []});
   box = document.createElement('div'); box.id = 'cycles_paint_controls'; box.style.cssText = 'padding:8px;display:grid;gap:6px';
   box.innerHTML = '<div name="pbr_numbers" style="display:flex;gap:12px;flex-wrap:wrap"></div><label><input name="paint" type="checkbox"> 随颜色笔画写入 PBR</label><button name="fill">应用到整张材质</button><button name="fill_group">应用到整个纹理组</button><button name="save">保存 PBR 贴图</button>';
   for(const [key,label,initial] of [['metallic','金属度',0],['roughness','粗糙度',0.5],['brightness','自发光',0]]) {
     const row=document.createElement('label');row.style.cssText='display:flex;align-items:center;gap:8px';
     row.append(document.createTextNode(label));box.querySelector('[name=pbr_numbers]').append(row);
     const slider=new NumSlider('pbr_paint_'+key,{name:label,settings:{min:0,max:1,default:initial,step:0.01,show_bar:true},getInterval:event=>event?.shiftKey?0.001:0.01});
     slider.setWidth(90).toElement(row);slider.setValue(initial);paintSliders[key]=slider;actions.push(slider);
   }
   originalColorPicker=Painter.colorPicker;
   Painter.colorPicker=function(t,x,y,event) {
     const result=originalColorPicker.apply(this,arguments);
     if(!t||isMap(t)||!Number.isFinite(x)||!Number.isFinite(y))return result;
     if(settings.color_picker_tool_switch.value&&t.ctx.getImageData(Math.floor(x),Math.floor(y),1,1).data[3]===0)return result;
     const width=t.canvas.width,height=t.canvas.height;
     if(x<0||y<0||x>=width||y>=height)return result;
     for(const key of ['metallic','roughness','brightness']) {
       const m=map(t,key,false);
       let value=key==='roughness'?0.5:0;
       if(m?.canvas?.width&&m.canvas.height) {
         const px=Math.min(m.canvas.width-1,Math.floor(x*m.canvas.width/width));
         const py=Math.min(m.canvas.height-1,Math.floor(y*m.canvas.height/height));
         value=m.canvas.getContext('2d').getImageData(px,py,1,1).data[0]/255;
       }
       paintSliders[key].setValue(clamp(value));
     }
     return result;
   };
   box.querySelector('[name=fill]').onclick = ()=>fillMaps(false); box.querySelector('[name=fill_group]').onclick=()=>fillMaps(true); box.querySelector('[name=save]').onclick = saveMaps;
   Interface.Panels.color.node.append(box);
   timer = setInterval(() => { box.style.display = Modes.selected?.id === 'paint' ? 'grid' : 'none'; }, 300);
   originalInit = UndoSystem.prototype.initEdit;
   UndoSystem.prototype.initEdit = function(aspects, ...args) {
     if(templateSync&&aspects?.bitmap)aspects={...aspects,textures:[...new Set([...(aspects.textures||[]),...templateSync.textures])]};
     if (box.querySelector('[name=paint]').checked && aspects?.bitmap && aspects.textures && !writing) {
       const extra = aspects.textures.filter(t => !isMap(t)).flatMap(t => [map(t, 'roughness'), map(t, 'metallic'), map(t, 'brightness')]);
       aspects = {...aspects, textures: [...new Set([...aspects.textures, ...extra])]};
     }
     return originalInit.call(this, aspects, ...args);
   };
   originalTemplate=TextureGenerator.generateTemplate;
   TextureGenerator.generateTemplate=async function(...args) {
     const state={maps:new Map(),faces:new Map(),textures:[]};
     for(const t of Texture.all.filter(t=>!isMap(t))){
       const channels={};for(const key of pbrChannels){const m=map(t,key,false);if(m){channels[key]=m.canvas.getContext('2d').getImageData(0,0,m.canvas.width,m.canvas.height);state.textures.push(m);}}
       state.maps.set(t.uuid,channels);
     }
     for(const element of Outliner.elements)for(const [key,face]of Object.entries(element.faces||{})){const t=face.getTexture();if(t&&!isMap(t))state.faces.set(element.uuid+':'+key,{texture:t.uuid,points:facePixels(face,t)});}
     templateSync=state;
     try{return await originalTemplate.apply(this,args);}finally{if(templateSync===state)templateSync=null;}
   };
   on('generate_texture_template',syncTemplateMaps);
   on('finish_edit',({aspects})=>{if(templateSync?.result&&aspects?.bitmap)aspects.textures=[...new Set([...(aspects.textures||[]),...templateSync.textures,...templateSync.result])];});
   originalEdit = Painter.edit;
   Painter.edit = function(t, callback, options) {
     if (!writing && callback && !isMap(t) && box.querySelector('[name=paint]').checked && !t.layers_enabled) {
       const wrapped = canvas => {
         const ctx = canvas.getContext('2d'), before = ctx.getImageData(0, 0, canvas.width, canvas.height);
         // Observe the native brush's accepted pixels, rather than inferring a stroke from RGB differences.
         // Native brush rasterization has already applied shape, selection, UV and mirror restrictions here.
         const coverage = new Uint8Array(canvas.width * canvas.height);
         const brush = Toolbox.selected.id === 'brush_tool' ? Toolbox.selected.brush : null;
         const changePixel = brush?.changePixel;
         const finishFill = Toolbox.selected.id === 'fill_tool' ? captureFillCoverage(ctx,coverage,before) : null;
         if (changePixel) brush.changePixel = function(x,y,color,falloff,settings) {
           const result = changePixel.call(this,x,y,color,falloff,settings);
           if (settings.texture === t && settings.opacity * falloff > 0 && !(Painter.lock_alpha && color.a === 0)) {
             x=Math.floor(x);y=Math.floor(y);
             if(x>=0&&y>=0&&x<canvas.width&&y<canvas.height)coverage[y*canvas.width+x]=1;
           }
           return result;
         };
         let result;
         try { result = callback(canvas, Painter.current); }
         finally { if (changePixel) brush.changePixel = changePixel;finishFill?.(); }
         const after = ctx.getImageData(0, 0, canvas.width, canvas.height), v = values();
         writing = true;
         try { for (const k of ['roughness', 'metallic', 'brightness']) {
           const m = map(t, k); if (m.width !== canvas.width || m.height !== canvas.height) continue;
           m.edit(c => { const mc = c.getContext('2d'), pixels = mc.getImageData(0, 0, c.width, c.height); for (let i = 0; i < after.data.length; i += 4) { if (coverage[i/4] || before.data[i] !== after.data[i] || before.data[i+1] !== after.data[i+1] || before.data[i+2] !== after.data[i+2] || before.data[i+3] !== after.data[i+3]) { const n = Math.round(v[k] * 255); pixels.data[i] = pixels.data[i+1] = pixels.data[i+2] = n; pixels.data[i+3] = 255; } } mc.putImageData(pixels, 0, 0); }, {no_undo: true});
         }} finally { writing = false; }
         return result;
       };
       return originalEdit.call(this, t, wrapped, options);
     }
     return originalEdit.call(this, t, callback, options);
   };
   volumeSystem = installVolumeSystem(); this.volumeSystem = volumeSystem;
   lightSystem = installLightSystem(); this.lightSystem = lightSystem;
   viewportSystem=installPBRViewport(()=>lightSystem.getLights());this.viewportSystem=viewportSystem;
   on('unselect_project', closeRenderWindow);
   refreshLights(); on('select_project', refreshLights); on('new_project', refreshLights); on('load_project', refreshLights);
   on('select_mode', () => { if (lightPreview) lightPreview.visible = Modes.selected?.id === 'edit'; });
   function action(id, name, icon, click, condition, keybind) { const a = new Action(id, {name, icon, click, condition, keybind}); actions.push(a); MenuBar.addAction(a, 'tools'); }
   renderSettingsPanel=new Panel('pbr_render_settings',{name:'渲染设置',icon:'tune',condition:()=>Modes.selected?.id==='pbr_render',default_position:{slot:'right_bar'},growable:true,resizable:true});
   this.renderMode=new Mode('pbr_render',{name:'渲染',icon:'photo_camera',condition:()=>!!Project,hide_toolbars:true,hide_sidebars:false,selectElements:false,onSelect:()=>nativeRender('high'),onUnselect:closeRenderWindow});
   action('cycles_render_image', '渲染', 'photo_camera', () => this.renderMode.select(), () => !!Project, new Keybind({key:123}));
 },
 onunload() { this.renderMode?.delete(); renderSettingsPanel?.delete();renderSettingsPanel=null; volumeSystem?.dispose();viewportSystem?.dispose();lightSystem?.dispose(); closeRenderWindow(); clearInterval(timer); box?.remove(); panel?.delete(); lightPreview?.parent?.remove(lightPreview); lightPreview?.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); actions.forEach(a => a.delete()); actions = []; listeners.forEach(([e,f]) => Blockbench.removeListener(e,f)); TextureGenerator.generateTemplate=originalTemplate; Painter.edit = originalEdit; Painter.colorPicker = originalColorPicker; UndoSystem.prototype.initEdit = originalInit; this.projectProperty?.delete();this.cameraProperty?.delete();this.mapOwnerProperty?.delete();this.mapChannelProperty?.delete(); processHandle?.kill(); }
 });
})();
