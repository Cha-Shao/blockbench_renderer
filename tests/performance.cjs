const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),{chromium}=require('playwright-core'),{PNG}=require('pngjs');
function png(r,g,b){const p=new PNG({width:4,height:4});for(let i=0;i<p.data.length;i+=4)p.data.set([r,g,b,255],i);return 'data:image/png;base64,'+PNG.sync.write(p).toString('base64');}
const data={meshes:[{vertices:[[-5,-5,0],[5,-5,0],[5,5,0],[-5,-5,0],[5,5,0],[-5,5,0]],uvs:[[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]],material:'m'}],materials:{m:{color:png(255,0,0),brightness:png(255,255,255)}},lights:[{type:'SUN',power:0,color:'#ffffff',size:16,position:[0,32,0],target:[0,0,0]}],camera:{position:[0,-.01,3],target:[0,0,0],ortho:true,fov:45,scale:2}};
const bundle=fs.readFileSync('renderer.bundle.js','utf8');const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<canvas></canvas><script>var module={exports:{}};'+bundle+';window.API=module.exports;</script>');});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});try{
const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());if(m.type()!=='log')console.error(m.type(),m.text());});await page.goto('http://127.0.0.1:'+server.address().port);
await page.evaluate(async data=>{window.session=new API.RenderSession(document.querySelector('canvas'));await session.load(data,{mode:'high',width:256,height:128,samples:128,world:0,transparent:true,adaptive:true,denoise:false});session.controls.dispatchEvent({type:'start'});session.controls.dispatchEvent({type:'change'});},data);
await page.waitForFunction(()=>session.scheduler.phase==='interactive'&&session.pathTracer.samples>=1||session.failed,{},{timeout:90000});
const preview=await page.evaluate(()=>({phase:session.scheduler.phase,width:session.canvas.width,height:session.canvas.height,output:[session.width,session.height],bounces:session.pathTracer.bounces,failed:session.failed,exportBlocked:(()=>{try{session.getPNG();return false}catch(e){return e.message.includes('完整分辨率')}})()}));
assert.equal(preview.failed,false,JSON.stringify(errors));assert.ok(preview.width<=64&&preview.height<=32);assert.equal(preview.bounces,2);assert.ok(preview.exportBlocked);
const transition=await page.evaluate(()=>{const s=session.scheduler;session.controls.dispatchEvent({type:'end'});return [s.desired(s.lastMotion+219),s.desired(s.lastMotion+220),s.desired(s.lastMotion+400)];});
assert.deepEqual(transition,['interactive','final','final']);
await page.waitForFunction(()=>session.scheduler.phase==='final'&&session.pathTracer.samples>=1||session.failed,{},{timeout:90000});
const restored=await page.evaluate(()=>({width:session.canvas.width,height:session.canvas.height,bounces:session.pathTracer.bounces,emitters:session.emitterTable.count,failed:session.failed}));
assert.deepEqual(restored,{width:256,height:128,bounces:6,emitters:2,failed:false});
await page.evaluate(()=>{session.setSize(64,64);session.reset();session.scheduler.tune=()=>{};session.scheduler.tileGrid=2;session.pathTracer.tiles.set(2,2);});
await page.waitForFunction(()=>session.completed||session.failed,{},{timeout:180000});
const final=await page.evaluate(()=>{const pt=session.pathTracer,p=new Float32Array(64*64*4);session.renderer.readRenderTargetPixels(pt.target,0,0,64,64,p);return {samples:pt.samples,alpha:pt._pathTracer.alpha,frozen:session.adaptive.frozen.size,pixel:Array.from(p.slice(0,4)),failed:session.failed};});
assert.equal(final.failed,false,JSON.stringify(errors));assert.equal(final.alpha,true);assert.equal(final.frozen,4);assert.ok(final.samples>=64&&final.samples<128,JSON.stringify(final));assert.ok(final.pixel[0]>11.9&&final.pixel[3]>.99);
const cache=await page.evaluate(async()=>{const a=await session.denoiser.inputs(session),b=await session.denoiser.inputs(session);const same=a.albedo===b.albedo&&a.normal===b.normal&&a.color!==b.color;session.denoiser.clearGuides();const c=await session.denoiser.inputs(session);return {reuse:same,invalidated:c.albedo!==b.albedo};});assert.deepEqual(cache,{reuse:true,invalidated:true});
// Freeze half of one completed image, then change the test emitter's
// radiance and take one extra sweep. Frozen pixels must not be re-averaged.
const pixelMask=await page.evaluate(()=>{
  const s=session,r=s.renderer,pt=s.pathTracer,t=pt._pathTracer,mask=s.adaptive.masks[0],w=s.width,h=s.height;
  s.paused=true;
  const old=r.getRenderTarget(),color=r.getClearColor({copy:v=>v.clone()}),alpha=r.getClearAlpha(),scissor=r.getScissor({copy:v=>v.clone()}),scissorTest=r.getScissorTest();
  r.setRenderTarget(mask);r.setScissorTest(false);r.setClearColor(0,0);r.clearColor();r.setScissor(0,0,w/2,h);r.setScissorTest(true);r.setClearColor(0xff0000,1);r.clearColor();
  r.setScissorTest(false);r.setScissor(scissor);r.setRenderTarget(old);r.setScissorTest(scissorTest);r.setClearColor(color,alpha);
  t.adaptiveSkip=new Set();t.adaptiveMask=mask.texture;s.adaptive.applyStencil(t,mask.texture);
  const atlas=t.material.materials;for(let i=0;i<pt._materials.length;i++)atlas.image.data[i*45*4+11]=0;atlas.needsUpdate=true;
  const goal=pt.samples+1;for(let i=0;i<20&&pt.samples<goal;i++)pt.renderSample();
  const pixels=new Float32Array(w*h*4);r.readRenderTargetPixels(pt.target,0,0,w,h,pixels);
  return {left:pixels[(Math.floor(h/2)*w+4)*4],right:pixels[(Math.floor(h/2)*w+w-5)*4],samples:pt.samples,readbacks:r.pbrReadbacks};
});
assert.ok(Math.abs(pixelMask.left-12)<.001&&pixelMask.right<11.99,JSON.stringify(pixelMask));
assert.equal(errors.length,0,errors.join('\n'));await page.evaluate(()=>session.dispose());console.log(JSON.stringify({preview,restored,final,pixelMask,ok:true}));
}finally{await browser.close();server.close();}})().catch(e=>{console.error(e);server.close();process.exitCode=1;});