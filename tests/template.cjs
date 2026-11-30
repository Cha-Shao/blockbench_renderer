const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require('playwright-core');
(async()=>{
 const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const page=await browser.newPage();
  const source=fs.readFileSync('plugin.js','utf8');
  const helpers=source.slice(source.indexOf(' const pbrChannels='),source.indexOf(' let writing ='));
  const result=await page.evaluate(helpers=>{
   const texture={uuid:'base',canvas:document.createElement('canvas'),getUVWidth:()=>8,getUVHeight:()=>4};
   // The base image has not finished loading when BB dispatches the event.
   texture.canvas.width=4;texture.canvas.height=4;
   const maps={},defaults={metallic:.8,roughness:.3,brightness:.2};
   for(const key of Object.keys(defaults))maps[key]={updateSource(url){this.url=url;}};
   const old=new ImageData(4,4);for(let i=0;i<old.data.length;i+=4){old.data[i]=old.data[i+1]=old.data[i+2]=i/4;old.data[i+3]=255;}
   const state={maps:new Map([['base',{metallic:old,roughness:old,brightness:old}]]),faces:new Map([['cube:old',{texture:'base',points:[[0,0],[2,0],[2,2],[0,2]]}]])};
   const face=uv=>({uv,getTexture:()=>texture});
   const run=new Function('templateSync','map','values','isMap','Texture','baseName',helpers+';syncTemplateMaps({texture:arguments[6],elements:arguments[7],resolution_multiplier:1});return templateSync.result;');
   run(state,(_,k)=>maps[k],()=>defaults,()=>false,null,()=>'',texture,[{uuid:'cube',faces:{old:face([4,0,6,2]),fresh:face([6,0,8,2])}}]);
   return Promise.all(Object.entries(maps).map(async([key,m])=>{const image=new Image();image.src=m.url;await image.decode();const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);const red=(x,y)=>ctx.getImageData(x,y,1,1).data[0];return {key,width:c.width,height:c.height,old:red(1,1),moved:red(5,1),fresh:red(6,0)};}));
  },helpers);
  for(const row of result){assert.equal(row.width,8);assert.equal(row.height,4);assert.equal(row.old,5);assert.equal(row.moved,5);assert.equal(row.fresh,Math.round(({metallic:.8,roughness:.3,brightness:.2})[row.key]*255));}
  console.log(JSON.stringify({ok:true,channels:result}));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
