const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),{chromium}=require('playwright-core'),{PNG}=require('pngjs'),T=require('three');
const png=(r,g,b)=>{const p=new PNG({width:4,height:4});for(let i=0;i<p.data.length;i+=4){p.data[i]=r;p.data[i+1]=g;p.data[i+2]=b;p.data[i+3]=255;}return 'data:image/png;base64,'+PNG.sync.write(p).toString('base64');};
function quad(x,y,z,w,h,material){return {vertices:[[x-w/2,y-h/2,z],[x+w/2,y-h/2,z],[x+w/2,y+h/2,z],[x-w/2,y-h/2,z],[x+w/2,y+h/2,z],[x-w/2,y+h/2,z]],uvs:[[0,0],[1,0],[1,1],[0,0],[1,1],[0,1]],material};}
const data={meshes:[quad(0,0,0,4,4,'floor'),quad(0,0,1,1.6,1.6,'emitter')],materials:{floor:{color:png(200,200,200)},emitter:{color:png(255,0,0),brightness:png(255,255,255)}},lights:[{type:'SUN',power:0,color:'#ffffff',size:16,position:[0,32,0],target:[0,0,0]}],camera:{position:[3,-5,3],target:[0,0,.3],ortho:false,fov:45,scale:4}};
const bundle=fs.readFileSync('renderer.bundle.js','utf8');
const server=http.createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<canvas id="c"></canvas><script>var module={exports:{}};'+bundle+';window.API=module.exports;</script>');});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true,args:process.argv.includes('--hardware')?['--use-angle=d3d11','--enable-gpu']:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});try{
const page=await browser.newPage(); const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')errors.push(m.text());});
await page.goto('http://127.0.0.1:'+server.address().port);
await page.evaluate(async data=>{window.session=new API.RenderSession(document.querySelector('canvas'));await session.load(data,{mode:'low',width:96,height:96,samples:32,world:0,transparent:false,denoise:false,meshEmitterSampling:true});},data);
const stats=await page.evaluate(()=>{const m=session.scene.children.find(o=>o.isMesh&&o.material.emissiveMap).material,e=m.userData.pbrEmission;return {rgb:Array.from(e.linear.slice(0,3)),gain:m.emissiveIntensity,lights:session.scene.children.filter(o=>o.userData.pbrEmissionProxy).length};});
assert.deepEqual(stats.rgb,[1,0,0]);assert.equal(stats.gain,12);assert.ok(stats.lights>0);
const get=async(mode,on)=>{const sceneData=JSON.parse(JSON.stringify(data));if(!on)sceneData.materials.emitter.brightness=png(0,0,0);
await page.evaluate(async({mode,sceneData})=>{await session.load(sceneData,{mode,width:96,height:96,samples:32,world:0,transparent:false,denoise:false,meshEmitterSampling:true});},{mode,sceneData});
if(mode==='high')await page.waitForFunction(()=>session.completed||session.failed,{},{timeout:180000});
const state=await page.evaluate(()=>({failed:session.failed,visible:session.scene.children.filter(o=>o.userData.pbrEmissionProxy&&o.visible).length}));assert.equal(state.failed,false,JSON.stringify(errors));if(mode==='high')assert.equal(state.visible,0);
const s=await page.evaluate(()=>session.getPNG());const buf=Buffer.from(s.split(',')[1],'base64');fs.writeFileSync('tests/emission_'+mode+'_'+(on?'on':'off')+'.png',buf);return PNG.sync.read(buf);};
function measure(img){const camera=new T.PerspectiveCamera(45,1,.001,10000);camera.up.set(0,0,1);camera.position.fromArray(data.camera.position);camera.lookAt(new T.Vector3(...data.camera.target));camera.updateMatrixWorld();const pos=new T.Vector3(0,-1.1,0).project(camera);const x=Math.round((pos.x+1)*img.width/2),y=Math.round((1-pos.y)*img.height/2);let rgb=[0,0,0],n=0;for(let j=y-4;j<=y+4;j++)for(let i=x-4;i<=x+4;i++){let k=(j*img.width+i)*4;for(let c=0;c<3;c++)rgb[c]+=img.data[k+c];n++;}return rgb.map(v=>Math.round(v/n));}
for(const mode of ['low','high']){const off=measure(await get(mode,false)),on=measure(await get(mode,true));console.log(JSON.stringify({mode,off,on}));assert.ok(on[0]>off[0]+15,mode+' must illuminate nearby non-emissive floor');assert.ok(on[0]>on[1]+15,mode+' illumination must be red');}
// With only one bounce, the BSDF path cannot reach a separate emitting mesh.
 // Direct mesh NEE must still illuminate the floor; no proxy lights may be used.
 await page.evaluate(async data=>{await session.load(data,{mode:'high',width:96,height:96,samples:20,world:0,transparent:false,denoise:false,meshEmitterSampling:true});session.pathTracer.bounces=1;session.reset();},data);
 await page.waitForFunction(()=>session.completed||session.failed,{},{timeout:180000});
 const nee=measure(PNG.sync.read(Buffer.from((await page.evaluate(()=>session.getPNG())).split(',')[1],'base64')));
 const count=await page.evaluate(()=>session.emitterTable.count);
 assert.ok(count>0);assert.ok(nee[0]>15&&nee[0]>nee[1]+15,JSON.stringify({nee,count}));
 // SwiftShader may expose more texture units than a real WebGL2 context.
 // Enforce the portable 16-sampler budget even on a more capable test GPU.
 const samplerCount=await page.evaluate(()=>{const gl=session.renderer.getContext(),types=new Set([gl.SAMPLER_2D,gl.SAMPLER_CUBE,gl.SAMPLER_3D,gl.SAMPLER_2D_ARRAY,gl.INT_SAMPLER_2D,gl.UNSIGNED_INT_SAMPLER_2D,gl.INT_SAMPLER_2D_ARRAY,gl.UNSIGNED_INT_SAMPLER_2D_ARRAY]);let max=0;for(const p of session.renderer.info.programs){let n=0;for(let i=0;i<gl.getProgramParameter(p.program,gl.ACTIVE_UNIFORMS);i++){const u=gl.getActiveUniform(p.program,i);if(u&&types.has(u.type))n+=u.size;}max=Math.max(max,n);}return max;});
 assert.ok(samplerCount<=16,'WebGL2 portable sampler budget exceeded: '+samplerCount);
 const hardware=await page.evaluate(()=>{const gl=session.renderer.getContext(),ext=gl.getExtension('WEBGL_debug_renderer_info');return {renderer:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER),maxTextures:session.renderer.capabilities.maxTextures,meshEmitterSampling:session.meshEmitterSampling};});
 console.log(JSON.stringify({oneBounceNEE:nee,emitterTriangles:count,samplerCount,hardware}));
 assert.equal(errors.length,0,errors.join('\n'));await page.evaluate(()=>session.dispose());console.log('emission regression passed');
}finally{await browser.close();server.close();}})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
