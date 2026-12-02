const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),{chromium}=require('playwright-core'),{PNG}=require('pngjs');
function png(r,g,b,a=255){const p=new PNG({width:4,height:4});for(let i=0;i<p.data.length;i+=4)p.data.set([r,g,b,a],i);return 'data:image/png;base64,'+PNG.sync.write(p).toString('base64');}
function quad(x,z,material){return {vertices:[[x-0.5,-0.6,z],[x+0.5,-0.6,z],[x+0.5,0.6,z],[x-0.5,-0.6,z],[x+0.5,0.6,z],[x-0.5,0.6,z]],uvs:[[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]],material};}
const data={meshes:[],materials:{back:{color:png(255,255,255),brightness:png(32,32,32)}},lights:[{type:'SUN',power:0,color:'#ffffff',size:16,position:[0,32,0],target:[0,0,0]}],camera:{position:[0,-0.01,5],target:[0,0,0],ortho:true,fov:45,scale:2}};
for(const [i,a] of [0,128,255].entries()){const x=(i-1)*1.1;data.meshes.push(quad(x,0,'back'),quad(x,0.3,'front'+i));data.materials['front'+i]={color:png(0,0,0,a)};}
const bundle=fs.readFileSync('renderer.bundle.js','utf8');const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<canvas id="c"></canvas><script>var module={exports:{}};'+bundle+';window.API=module.exports;</script>');});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:['--enable-gpu','--enable-unsafe-webgpu','--use-angle=d3d11']});try{
const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
await page.evaluate(async data=>{window.session=new API.RenderSession(document.querySelector('canvas'));await session.load(data,{mode:'high',width:120,height:60,samples:128,world:0,transparent:true,denoise:false});},data);
await page.waitForFunction(()=>session.completed||session.failed,{},{timeout:60000});
const result=await page.evaluate(()=>({failed:session.failed,png:session.getPNG(),cutoffs:session.scene.children.filter(o=>o.isMesh&&o.material.map).map(o=>o.material.alphaTest)}));
assert.equal(result.failed,false);assert.ok(result.cutoffs.every(v=>v===0));
const p=PNG.sync.read(Buffer.from(result.png.split(',')[1],'base64'));const vals=[27,60,93].map(cx=>{let v=0,n=0;for(let y=24;y<36;y++)for(let x=cx-5;x<=cx+5;x++){v+=p.data[(y*p.width+x)*4];n++;}return v/n;});
console.log(JSON.stringify({alpha0:vals[0],alpha128:vals[1],alpha255:vals[2]}));assert.ok(vals[0]>vals[1]+5&&vals[1]>vals[2]+5,'fractional coverage must expose the background partially');
await page.evaluate(()=>session.dispose());
}finally{await browser.close();server.close();}})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
