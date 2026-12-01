const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const {chromium} = require('playwright-core');
const {PNG} = require('pngjs');
const T = require('three');
const {dimensions,sampleCount} = require('../renderer.bundle.js');
assert.deepEqual(dimensions(-1, 99999, 'low'), [64, 2048]);
assert.equal(sampleCount(1),20); assert.equal(sampleCount(20),20); assert.equal(sampleCount(128),128); assert.equal(sampleCount(10000),4096);
const png = value => {const p = new PNG({width: 4, height: 4}); for(let i=0;i<p.data.length;i+=4){p.data[i]=p.data[i+1]=p.data[i+2]=value;p.data[i+3]=255;}return 'data:image/png;base64,'+PNG.sync.write(p).toString('base64');};
const box = new T.BoxGeometry(1, 1, 1).toNonIndexed();
const vertices = [], uvs = [];
for(let i=0;i<box.attributes.position.count;i++){vertices.push([box.attributes.position.getX(i),box.attributes.position.getY(i),box.attributes.position.getZ(i)+0.5]);uvs.push([box.attributes.uv.getX(i),box.attributes.uv.getY(i)]);}
const data = {meshes:[{vertices,uvs,material:'test'}],materials:{test:{color:png(180),roughness:png(100),metallic:png(200),brightness:png(64)}},lights:[],camera:{position:[2.5,-3,2],target:[0,0,0.5],ortho:false,fov:45,scale:3}};
const bundle = fs.readFileSync('renderer.bundle.js','utf8');
const server = http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<canvas id="c"></canvas><script>var module={exports:{}};'+bundle+';window.API=module.exports;</script>');});
(async()=>{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser = await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 try {
  const page=await browser.newPage(); const errors=[];
  page.on('pageerror', e=>errors.push(e.message));
  page.on('console', m=>{if(m.type()==='error') errors.push(m.text());});
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.evaluate(async data=>{window.statuses=[];window.session=new API.RenderSession(document.querySelector('canvas'),s=>statuses.push(s));await session.load(data,{mode:'low',width:128,height:128,samples:4,world:0.7,ground:true,transparent:false,denoise:false});},data);
  await page.waitForFunction(()=>session.ready&&statuses.some(s=>s.startsWith('渲染预览')));
  assert.equal(await page.evaluate(()=>{const m=session.scene.children.find(o=>o.isMesh&&o.material.emissiveMap)?.material;return !!m&&m.emissive.getHex()===0xffffff&&m.emissiveMap.image.width===4;}),true,'brightness map must drive emission');
  const low=await page.evaluate(()=>session.getPNG());
  fs.writeFileSync('tests/low.png',Buffer.from(low.split(',')[1],'base64'));
  await page.evaluate(()=>session.setMode('high'));
  assert.equal(await page.evaluate(()=>{const t=session.pathTracer._pathTracer.material.textures;return t.magFilter===1003&&t.minFilter===1003&&!t.generateMipmaps;}),true,'path traced material maps must use nearest filtering');
  await page.waitForFunction(()=>session.completed||session.failed,{},{timeout:180000});
  const state=await page.evaluate(()=>({samples:session.pathTracer.samples,failed:session.failed,status:statuses.at(-1)}));
  assert.equal(state.failed,false,JSON.stringify({state,errors})); assert.ok(state.samples>=20);
  const high=await page.evaluate(()=>session.getPNG());fs.writeFileSync('tests/high.png',Buffer.from(high.split(',')[1],'base64'));
  for(const file of ['low','high']){const image=PNG.sync.read(fs.readFileSync('tests/'+file+'.png')); const values=new Set();for(let i=0;i<image.data.length;i+=4)values.add(image.data[i]);assert.ok(values.size>20,file+' output must contain rendered shading');}
  assert.notEqual(low,high,'engines must produce different images');
  const transparentCheck=await page.evaluate(()=>{
    const environment=session.rawEnvironment,preview=session.previewEnvironmentTarget,scene=session.scene,tracer=session.pathTracer;
    session.setEnvironmentOptions({transparent:true});
    const transparent=scene.background===null&&tracer._pathTracer.material.backgroundAlpha===0;
    session.setEnvironmentOptions({transparent:false});
    return transparent&&scene.background.isColor&&tracer._pathTracer.material.backgroundAlpha===1&&environment===session.rawEnvironment&&preview===session.previewEnvironmentTarget&&scene===session.scene&&tracer===session.pathTracer;
  });
  assert.equal(transparentCheck,true,'background toggle must reuse lighting resources');
  const tintCheck=await page.evaluate(()=>{const old=session.rawEnvironment,scene=session.scene,tracer=session.pathTracer;session.setEnvironmentOptions({worldColor:'#ff0000'});const pixel=session.rawEnvironment.image.data;const ok=old!==session.rawEnvironment&&pixel[0]>0&&pixel[1]===0&&pixel[2]===0&&scene===session.scene&&tracer===session.pathTracer;session.setEnvironmentOptions({worldColor:'#ffffff'});return ok&&session.rawEnvironment.image.data[1]>0;});
  assert.equal(tintCheck,true,'environment color must affect linear HDR lighting and reuse scene/tracer');
  await page.waitForFunction(()=>session.pathTracer.samples>=1||session.failed,{timeout:120000});
  assert.equal(await page.evaluate(()=>session.failed),false);
  await page.evaluate(()=>{session.setMode('low');session.setSize(160,128);session.reset();});
  await page.waitForFunction(()=>session.canvas.width===160&&!session.dirty);
  assert.equal(await page.evaluate(()=>session.renderer.info.render.triangles>0),true);
  const environmentCheck=await page.evaluate(()=>{const scene=session.scene,tracer=session.pathTracer,camera=session.camera;session.setEnvironmentOptions({world:.3,transparent:true});return {sameScene:scene===session.scene,sameTracer:tracer===session.pathTracer,sameCamera:camera===session.camera,transparent:session.scene.background===null};});
  assert.ok(Object.values(environmentCheck).every(Boolean));
  const cameraCheck=await page.evaluate(()=>{
    session.camera.position.set(4,-5,3);session.controls.target.set(1,0,1);session.controls.update();
    session.setCameraOptions({focal_length:50,projection:'perspective'});
    const focalFov=session.camera.fov;
    session.setCameraOptions({fov:65,projection:'perspective'});
    const perspective=session.getCameraState();
    session.setCameraOptions({fov:65,projection:'ortho'});
    const ortho=session.getCameraState();
    session.setCameraOptions({fov:65,projection:'perspective'});
    return {focalFov,perspective,ortho,restored:session.getCameraState(),bound:session.controls.object===session.camera};
  });
  assert.ok(Math.abs(cameraCheck.focalFov-26.99146656)<1e-6);assert.equal(cameraCheck.perspective.fov,65);assert.equal(cameraCheck.ortho.ortho,true);
  assert.ok(cameraCheck.restored.position.every((v,i)=>Math.abs(v-cameraCheck.perspective.position[i])<1e-10));
  assert.deepEqual(cameraCheck.restored.target,cameraCheck.perspective.target);assert.equal(cameraCheck.bound,true);
  // Real 1024px atlas: adjacent single-pixel colors, alpha and emission must survive packing.
  const atlas=new PNG({width:1024,height:1024}), mask=new PNG({width:1024,height:1024});
  const colors=[[255,0,0,255],[0,255,0,255],[0,0,0,0],[0,0,255,255]];
  for(let i=0;i<atlas.data.length;i+=4){const x=(i/4)%1024;atlas.data.set(colors[x%4],i);const v=x%4===0?255:0;mask.data.set([v,v,v,255],i);}
  const uri=p=>'data:image/png;base64,'+PNG.sync.write(p).toString('base64');
  const large={...data,materials:{test:{color:uri(atlas),brightness:uri(mask)}}};
  const fidelity=await page.evaluate(async large=>{
    await session.load(large,{mode:'high',width:64,height:64,samples:20,world:0,denoise:false});
    session.paused=true;
    const pt=session.pathTracer,mat=pt._pathTracer.material,arr=mat.textures,packed=mat.materials.image.data;
    const renderer=session.renderer,gl=renderer.getContext(),gpu=renderer.properties.get(arr).__webglTexture;
    const fb=gl.createFramebuffer(),old=gl.getParameter(gl.FRAMEBUFFER_BINDING);
    function row(layer){gl.bindFramebuffer(gl.FRAMEBUFFER,fb);gl.framebufferTextureLayer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gpu,0,layer);if(gl.checkFramebufferStatus(gl.FRAMEBUFFER)!==gl.FRAMEBUFFER_COMPLETE)throw Error('texture array framebuffer incomplete');const out=new Uint8Array(16);gl.readPixels(0,0,4,1,gl.RGBA,gl.UNSIGNED_BYTE,out);return Array.from(out);}
    try{return {size:pt.textureSize.toArray(),color:row(packed[3]),emission:row(packed[15])};}finally{gl.bindFramebuffer(gl.FRAMEBUFFER,old);gl.deleteFramebuffer(fb);}
  },large);
  assert.deepEqual(fidelity.size,[1024,1024]);
  assert.deepEqual(fidelity.color,colors.flat(),'adjacent color and alpha texels must survive');
  assert.deepEqual(fidelity.emission,[255,0,0,255,0,0,0,255,0,0,0,255,0,0,0,255],'emission mask must not spill into neighbors');
  console.log(JSON.stringify({atlas:fidelity}));
  await page.evaluate(()=>session.dispose()); assert.equal(await page.evaluate(()=>session.disposed&&session.resources.size===0),true);
  assert.equal(errors.length,0,errors.join('\n'));
  console.log(JSON.stringify({ok:true,low:'tests/low.png',high:'tests/high.png',...state}));
 } finally {await browser.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
