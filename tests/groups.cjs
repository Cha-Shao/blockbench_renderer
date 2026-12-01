const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('plugin.js','utf8');
const helpers=source.slice(source.indexOf(' const baseName ='),source.indexOf(' function saveMaps()'));
const data=[];
function canvas(){const c={width:8,height:8,value:0};c.getContext=()=>({set fillStyle(v){c.value=Number(v.match(/\d+/)[0]);},fillRect(){}});c.toDataURL=()=>String(c.value);return c;}
class Texture {static all=data;static selected=null;constructor(opts){Object.assign(this,opts);this.uuid='created-'+data.length;this.canvas=canvas();this.width=8;this.height=8;}fromDataURL(url){this.canvas.value=Number(url);return this;}add(){data.push(this);return this;}getUVWidth(){return 8;}getUVHeight(){return 8;}getGroup(){return groups[this.group];}edit(cb){cb(this.canvas);}}
const groups={regular:{getTextures:()=>data.filter(t=>t.group==='regular')},light:{getTextures:()=>data.filter(t=>t.group==='light')}};
const make=(uuid,group,name)=>{let t=new Texture({group,name});t.uuid=uuid;data.push(t);return t;};
const a=make('a','regular','texture'),b=make('b','light','texture'),c=make('c','light','second'),old=make('old','regular','texture_brightness.png');old.canvas.value=0;
const context={Texture,document:{createElement:canvas},Blockbench:{showQuickMessage:()=>{}},listeners:[],clamp:v=>v,paintSliders:{metallic:{get:()=>0},roughness:{get:()=>.5},brightness:{get:()=>1}},pbrChannels:['metallic','roughness','brightness'],Undo:{initEdit(v){this.before=v;},finishEdit(name,v){this.after=v;}},viewportSystem:{invalidate(){}}};
vm.createContext(context);vm.runInContext(helpers+';globalThis.api={map,fillMaps,isMap}',context);
const {map,fillMaps}=context.api;
assert.equal(map(a,'brightness',false),old);
assert.equal(map(b,'brightness',false),undefined);
Texture.selected=b;fillMaps(true);
assert.equal(old.canvas.value,0);
for(const base of [b,c])for(const channel of context.pbrChannels){const m=map(base,channel,false);assert.equal(m.group,'light');assert.equal(m.pbr_map_owner,base.uuid);assert.equal(m.pbr_map_channel,channel);assert.equal(m.canvas.value,channel==='brightness'?255:channel==='roughness'?128:0);}
assert.equal(context.Undo.after.textures.length,6);
b.name='renamed';assert.equal(map(b,'brightness',false).pbr_map_owner,'b');
assert.equal(map(a,'brightness',false),old);
console.log('group isolation, group fill and stable UUID lookup passed');
