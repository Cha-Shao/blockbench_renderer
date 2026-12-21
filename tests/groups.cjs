const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright-core');
(async()=>{
 const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const page=await browser.newPage();
  const source=fs.readFileSync('plugin.js','utf8');
  const result=await page.evaluate(source=>{
   const data=[],groups={};
   class Texture {
    static all=data;static selected=null;
    constructor(opts){Object.assign(this,opts);this.uuid='created-'+data.length;this.canvas=document.createElement('canvas');this.canvas.width=this.canvas.height=8;this.width=this.height=8;}
    fromDataURL(url){this.url=url;return this;}
    add(){data.push(this);return this;}
    getUVWidth(){return 8;}getUVHeight(){return 8;}
    getGroup(){return groups[this.group];}
    edit(cb){cb(this.canvas);}
   }
   const make=(uuid,group,name)=>{const t=new Texture({group,name});t.uuid=uuid;data.push(t);return t;};
   for(const key of ['regular','light'])groups[key]={getTextures:()=>data.filter(t=>t.group===key)};
   const a=make('a','regular','texture'),b=make('b','light','texture'),c=make('c','light','second'),imported=make('imported','regular','texture_pbr.png');
   const Undo={initEdit(v){this.before=v;},finishEdit(name,v){this.after=v;}};
   const sliders={metallic:{get:()=>.8},roughness:{get:()=>.3},brightness:{get:()=>.2}};
   const helpers=source.slice(source.indexOf(' const baseName ='),source.indexOf(' function saveMaps()'));
   const api=new Function('Texture','document','Blockbench','paintSliders','clamp','Undo','viewportSystem',helpers+';return {map,fillMaps,isMap};')(Texture,document,{showQuickMessage(){}},sliders,v=>v,Undo,{invalidate(){}});
   const isolated=api.map(a,'pbr',false)===imported&&!api.map(b,'pbr',false);
   Texture.selected=b;api.fillMaps(true);
   const maps=[b,c].map(t=>api.map(t,'pbr',false));
   const filled=maps.map(m=>({group:m.group,owner:m.pbr_map_owner,channel:m.pbr_map_channel,rgb:Array.from(m.canvas.getContext('2d').getImageData(0,0,1,1).data)}));
   b.name='renamed';const stable=api.map(b,'pbr',false)===maps[0];
   const d=make('d','regular','default');const defaults=api.map(d);
   return {isolated,stable,filled,count:Undo.after.textures.length,total:data.filter(api.isMap).length,defaults:defaults.url,importedUnchanged:api.map(a,'pbr',false)===imported};
  },source);
  assert.equal(result.isolated,true);assert.equal(result.stable,true);assert.equal(result.importedUnchanged,true);
  assert.equal(result.count,2);assert.equal(result.total,4);
  for(const [i,m] of result.filled.entries()){assert.equal(m.group,'light');assert.equal(m.owner,['b','c'][i]);assert.equal(m.channel,'pbr');assert.deepEqual(m.rgb,[51,77,204,255]);}
  const defaults=await page.evaluate(async url=>{const image=new Image();image.src=url;await image.decode();const c=document.createElement('canvas');const ctx=c.getContext('2d');ctx.drawImage(image,0,0);return Array.from(ctx.getImageData(0,0,1,1).data);},result.defaults);
  assert.deepEqual(defaults,[0,128,0,255]);
  console.log('Packed RGB defaults, group isolation, group fill, single map per base and UUID lookup passed');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
