const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),{chromium}=require('playwright-core'),{PNG}=require('pngjs'),T=require('three');
const png=(r,g,b)=>{const p=new PNG({width:4,height:4});for(let i=0;i<p.data.length;i+=4){p.data[i]=r;p.data[i+1]=g;p.data[i+2]=b;p.data[i+3]=255;}return 'data:image/png;base64,'+PNG.sync.write(p).toString('base64');};
function quad(x,y,z,w,h,material){return {vertices:[[x-w/2,y-h/2,z],[x+w/2,y-h/2,z],[x+w/2,y+h/2,z],[x-w/2,y-h/2,z],[x+w/2,y+h/2,z],[x-w/2,y+h/2,z]],uvs:[[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]],material};}
const data={meshes:[quad(0,0,0,4,4,'floor'),quad(0,0,1,1.6,1.6,'emitter')],materials:{floor:{color:png(200,200,200)},emitter:{color:png(255,0,0),brightness:png(255,255,255)}},lights:[{type:'SUN',power:0,color:'#ffffff',size:16,position:[0,32,0],target:[0,0,0]}],camera:{position:[3,-5,3],target:[0,0,.3],ortho:false,fov:45,scale:4}};
const bundle=fs.readFileSync('renderer.bundle.js','utf8');
const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<canvas id="c"></canvas><script>var module={exports:{}};'+bundle+';window.API=module.exports;</script>');});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--enable-gpu','--enable-unsafe-webgpu','--use-angle=d3d11']});try{
const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
await page.evaluate(async data=>{window.session=new API.RenderSession(document.querySelector('canvas'));await session.load(data,{mode:'high',width:96,height:96,samples:128,world:0,transparent:false,denoise:false});},data);
await page.waitForFunction(()=>session.completed||session.failed,{},{timeout:60000});
const stats=await page.evaluate(()=>{const m=session.scene.children.find(o=>o.isMesh&&o.material.emissiveMap).material;return {failed:session.failed,rgb:Array.from(m.userData.pbrEmission.linear.slice(0,3)),gain:m.emissiveIntensity,emissiveTriangles:session.pathTracer._lightsInfo.emissiveTriangles.triangleCountNode.value,proxies:session.scene.children.filter(o=>o.userData.pbrEmissionProxy).length,png:session.getPNG()};});
assert.equal(stats.failed,false);assert.deepEqual(stats.rgb,[1,0,0]);assert.equal(stats.gain,12);assert.equal(stats.proxies,0);assert.equal(stats.emissiveTriangles,2);
const img=PNG.sync.read(Buffer.from(stats.png.split(',')[1],'base64'));let red=0;for(let i=0;i<img.data.length;i+=4)if(img.data[i]>100&&img.data[i]>img.data[i+1]+40)red++;
assert.ok(red>10,'emissive red surface should be visible');console.log(JSON.stringify({redPixels:red,gain:stats.gain,emissiveTriangles:stats.emissiveTriangles,proxies:stats.proxies}));await page.evaluate(()=>session.dispose());
}finally{await browser.close();server.close();}})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
