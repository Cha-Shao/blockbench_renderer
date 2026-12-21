const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright-core');
(async()=>{
 const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 try{
  const page=await browser.newPage();const source=fs.readFileSync('plugin.js','utf8');
  const result=await page.evaluate(source=>{
   const base={canvas:document.createElement('canvas')},packed={canvas:document.createElement('canvas'),width:3,height:1};
   for(const t of [base,packed]){t.canvas.width=3;t.canvas.height=1;t.edit=cb=>cb(t.canvas);}
   base.ctx=base.canvas.getContext('2d');base.ctx.fillStyle='#ffffff';base.ctx.fillRect(0,0,3,1);
   const ctx=packed.canvas.getContext('2d');ctx.fillStyle='rgb(0,128,0)';ctx.fillRect(0,0,3,1);
   const Painter={edit(t,cb){return cb(t.canvas);},colorPicker(){return 'native';},lock_alpha:false};
   const brush={changePixel(){}};const Toolbox={selected:{id:'brush_tool',brush}};
   const sliders={},v={brightness:.2,roughness:.3,metallic:.8};for(const key of Object.keys(v))sliders[key]={setValue(n){this.value=n;}};
   const undo={};class UndoSystem{initEdit(aspects){undo.aspects=aspects;}}
   const declarations=source.slice(source.indexOf(' const pbrChannels='),source.indexOf(' function facePixels'));
   const paint=source.slice(source.indexOf('   originalEdit = Painter.edit;'),source.indexOf('   volumeSystem = installVolumeSystem();'));
   const picker=source.slice(source.indexOf('   originalColorPicker=Painter.colorPicker;'),source.indexOf("   box.querySelector('[name=fill]').onclick"));
   const undoHook=source.slice(source.indexOf('   originalInit = UndoSystem.prototype.initEdit;'),source.indexOf('   originalTemplate=TextureGenerator.generateTemplate;'));
   new Function('Painter','Toolbox','map','isMap','box','values','paintSliders','settings','UndoSystem',`let originalEdit,originalColorPicker,originalInit,writing=false,templateSync;const clamp=v=>v;${declarations}${paint}${picker}${undoHook}`)(Painter,Toolbox,()=>packed,t=>t===packed,{querySelector:()=>({checked:true})},()=>v,sliders,{color_picker_tool_switch:{value:false}},UndoSystem);
   new UndoSystem().initEdit({bitmap:true,textures:[base]});
   // Accepted same-color brush pixels must still update all material components.
   const brushResult=Painter.edit(base,c=>{brush.changePixel(1,0,{a:1},1,{texture:base,opacity:1});return 42;});
   const first=Array.from(ctx.getImageData(0,0,3,1).data);
   const pickerResult=Painter.colorPicker(base,1,0,{});
   const picked=Object.fromEntries(Object.entries(sliders).map(([k,s])=>[k,s.value]));
   // Changed RGBA from other native paint tools must update the corresponding pixel.
   Toolbox.selected={id:'eraser_tool'};Painter.edit(base,c=>c.getContext('2d').clearRect(2,0,1,1));
   return {first,last:Array.from(ctx.getImageData(0,0,3,1).data),brushResult,pickerResult,picked,undoCount:undo.aspects.textures.length,undoPacked:undo.aspects.textures[1]===packed};
  },source);
  assert.deepEqual(result.first,[0,128,0,255,51,77,204,255,0,128,0,255]);
  assert.deepEqual(result.last,[0,128,0,255,51,77,204,255,51,77,204,255]);
  assert.equal(result.brushResult,42);assert.equal(result.pickerResult,'native');assert.equal(result.undoCount,2);assert.equal(result.undoPacked,true);
  assert.deepEqual(result.picked,{brightness:51/255,roughness:77/255,metallic:204/255});
  console.log('Packed brush coverage, unchanged pixels, RGBA edits, eyedropper channels and undo inclusion passed');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
