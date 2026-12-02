const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),{chromium}=require('playwright-core'),{PNG}=require('pngjs');
function png(r,g,b){const p=new PNG({width:4,height:4});for(let i=0;i<p.data.length;i+=4)p.data.set([r,g,b,255],i);return 'data:image/png;base64,'+PNG.sync.write(p).toString('base64');}
function plane(x,y,w,h,material){return {vertices:[[x-w/2,y,-h/2],[x+w/2,y,-h/2],[x+w/2,y,h/2],[x-w/2,y,-h/2],[x+w/2,y,h/2],[x-w/2,y,h/2]],uvs:[[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]],material};}
const fov=2*Math.atan(24/170)*180/Math.PI;
const data={meshes:[plane(-.09,-2.4,.08,.10,'near'),plane(.3,-1,.27,.333,'far')],materials:{near:{color:png(255,255,255),brightness:png(255,255,255)},far:{color:png(255,255,255),brightness:png(255,255,255)}},lights:[{type:'SUN',power:0,color:'#ffffff',size:16,position:[0,32,0],target:[0,0,0]}],camera:{position:[0,-3,0],target:[0,0,0],ortho:false,fov,scale:2,fStop:1.4,dofEnabled:true,focusDistance:.6}};
const bundle=fs.readFileSync('renderer.bundle.js','utf8');const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<canvas id="c"></canvas><canvas id="peak"></canvas><script>var module={exports:{}};'+bundle+';window.API=module.exports;</script>');});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--enable-gpu','--enable-unsafe-webgpu','--use-angle=d3d11']});try{
const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'||m.text().includes('Focus peaking unavailable'))errors.push(m.text());});await page.goto('http://127.0.0.1:'+server.address().port);
await page.evaluate(async data=>{window.session=new API.RenderSession(document.querySelector('#c'));await session.load(data,{mode:'high',width:192,height:96,samples:20,world:0,transparent:false,denoise:false});session.setFocusPeaking(true,document.querySelector('#peak'));},data);
await page.waitForFunction(()=>!session.peaking.dirty||session.failed);
const counts=()=>page.evaluate(()=>{const c=document.querySelector('#peak'),p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let left=0,right=0;for(let i=0;i<p.length;i+=4)if(p[i+3]){if((i/4)%c.width<c.width/2)left++;else right++;}return {left,right};});
const near=await counts();assert.ok(near.left>20&&near.right===0,JSON.stringify({near,errors}));
await page.waitForFunction(()=>session.completed||session.failed,{},{timeout:180000});
const settings=await page.evaluate(()=>{const c=session.camera,u=c;return {focal:c.getFocalLength(),fStop:c.fStop,focus:u.focusDistance,bokeh:u.bokehSize,failed:session.failed};});assert.equal(settings.failed,false,JSON.stringify(errors));assert.ok(Math.abs(settings.focal-85)<.001);assert.equal(settings.focus,.6);assert.ok(Math.abs(settings.bokeh-85/1.4)<.001);
const original=await page.evaluate(()=>session.getPNG());await page.evaluate(()=>session.setFocusPeaking(false));assert.equal(await page.evaluate(()=>session.getPNG()),original,'peaking must not appear in PNG');assert.equal(await page.evaluate(async()=> (await session.pathTracer.getSampleCountsAsync()).min),20,'peaking must not reset sampling');
await page.evaluate(()=>{session.setCameraOptions({projection:'perspective',focal_length:85,aperture:'1.4',focus_distance:2});session.setFocusPeaking(true);});await page.waitForFunction(()=>!session.peaking.dirty||session.failed);
const far=await counts();assert.ok(far.right>20&&far.left===0,JSON.stringify({far,errors}));
await page.evaluate(()=>{session.setCameraOptions({projection:'ortho',aperture:'22',focus_distance:2});});await page.waitForFunction(()=>!session.peaking.dirty);assert.deepEqual(await counts(),{left:0,right:0});
await page.evaluate(()=>session.setCameraOptions({projection:'perspective',focal_length:85}));const state=await page.evaluate(()=>session.getCameraState());assert.equal(state.fStop,22);assert.equal(state.focusDistance,2);
await page.evaluate(()=>session.setCameraOptions({projection:'perspective',focal_length:85,aperture:.1,focus_distance:2,dof_enabled:true}));
await page.waitForFunction(()=>session.completed||session.failed,{},{timeout:180000});
const enhanced=await page.evaluate(()=>({camera:session.getCameraState(),gpu:session.camera.bokehSize,failed:session.failed}));
assert.equal(enhanced.failed,false);assert.equal(enhanced.camera.fStop,.1);assert.equal(enhanced.camera.dofEnabled,true);assert.ok(Math.abs(enhanced.gpu-850)<.001);
await page.evaluate(()=>{session.setFocusPeaking(true);session.setCameraOptions({dof_enabled:false});});
await page.waitForFunction(()=>session.completed||session.failed,{},{timeout:180000});
const disabled=await page.evaluate(()=>({state:session.getCameraState(),bokeh:session.camera.bokehSize,failed:session.failed}));assert.equal(disabled.failed,false);assert.equal(disabled.state.fStop,.1);assert.equal(disabled.state.dofEnabled,false);assert.equal(disabled.bokeh,0);assert.deepEqual(await counts(),{left:0,right:0});
await page.evaluate(()=>session.setCameraOptions({dof_enabled:true,aperture:2147483647}));await page.waitForFunction(()=>session.completed||session.failed,{},{timeout:180000});
const maximum=await page.evaluate(()=>({state:session.getCameraState(),bokeh:session.camera.bokehSize,failed:session.failed}));assert.equal(maximum.failed,false);assert.equal(maximum.state.fStop,2147483647);assert.ok(maximum.bokeh>0&&maximum.bokeh<1e-6);
assert.equal(errors.length,0,errors.join('\n'));await page.evaluate(()=>session.dispose());console.log(JSON.stringify({near,far,settings,state,enhanced,disabled,maximum,ok:true}));
}finally{await browser.close();server.close();}})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
