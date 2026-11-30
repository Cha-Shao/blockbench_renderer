// A closed scattering medium; editor wireframes are never exported as solid geometry.
function installVolumeSystem() {
  const TYPE='pbr_volume', hooks=[];
  let form, signature='', editing=false;
  let Volume=OutlinerElement.types[TYPE];
  if(!Volume){
    Volume=class PBRVolume extends Locator {
      constructor(data,uuid){super(null,uuid);for(const p of Object.values(Volume.properties))p.reset(this);if(data)this.extend(data);}
      extend(data){for(const p of Object.values(Volume.properties))p.merge(this,data);this.sanitizeName();return this;}
    };
    Volume.properties={};Volume.behavior={...Locator.behavior,resizable:true};
    for(const [key,p] of Object.entries(Locator.properties))new Property(Volume,p.type,key,{default:key==='name'?'丁达尔效果盒':key==='export'?false:p.default});
    for(const key of ['width','height','depth'])new Property(Volume,'number',key,{default:64});
    new Property(Volume,'number','density',{default:0.15});
    OutlinerElement.registerType(Volume,TYPE);
    Volume.prototype.title='丁达尔效果盒';Volume.prototype.icon='deployed_code';
  }
  Volume.prototype.buttons=Locator.prototype.buttons.filter(b=>b.id!=='export');
  Volume.prototype.getSize=function(axis){const a=[this.width,this.height,this.depth];return axis==null?a:a[axis];};
  Volume.prototype.size=function(axis){return this.getSize(axis);};
  Volume.prototype.resize=function(modify,axis,negative=false,allowNegative=false,bidirectional=false){
    let original=this.temp_data.old_size??this.getSize(axis);if(Array.isArray(original))original=original[axis];
    this[['width','height','depth'][axis]]=Math.max(0.01,typeof modify==='function'?modify(original):original+modify*(negative?-1:1)*(bidirectional?2:1));
    this.preview_controller.updateAll(this);TickUpdates.selection=true;return this;
  };
  function draw(v){
    const mesh=v.mesh;if(!mesh)return;
    const key=JSON.stringify([v.width,v.height,v.depth,v.selected]);if(mesh.volumeKey===key)return;
    mesh.volumeKey=key;
    if(mesh.volumeGuide){mesh.volumeGuide.geometry.dispose();mesh.volumeGuide.material.dispose();mesh.remove(mesh.volumeGuide);}
    const box=new THREE.BoxGeometry(Math.max(.01,v.width),Math.max(.01,v.height),Math.max(.01,v.depth));
    const guide=new THREE.LineSegments(new THREE.EdgesGeometry(box),new THREE.LineBasicMaterial({color:v.selected?CustomTheme.data.colors.accent:0x87cddd,transparent:true,opacity:.7}));box.dispose();
    guide.no_export=true;guide.userData.pbrLightGuide=true;mesh.add(guide);mesh.volumeGuide=guide;
  }
  new NodePreviewController(Volume,{
    setup(v){Locator.preview_controller.setup.call(this,v);v.mesh.no_export=true;draw(v);},
    updateTransform(v){NodePreviewController.prototype.updateTransform.call(this,v);Locator.preview_controller.updateWindowSize.call(this,v);draw(v);},
    updateSelection(v){Locator.preview_controller.updateSelection.call(this,v);draw(v);},
    updateGeometry(v){draw(v);},
    remove(v){if(v.mesh?.volumeGuide){v.mesh.volumeGuide.geometry.dispose();v.mesh.volumeGuide.material.dispose();}v.mesh?.sprite?.material.dispose();NodePreviewController.prototype.remove.call(this,v);}
  });
  const selected=()=>Project?Volume.selected[0]:null;
  const panel=new Panel('pbr_volume_properties',{name:'丁达尔效果盒',icon:'deployed_code',condition:()=>Modes.selected?.id==='edit'&&!!selected(),default_position:{slot:'right_bar'},growable:true});
  function refresh(){
    if(!Project||editing)return;
    panel.update();
    const v=selected(),key=v?JSON.stringify(v.getSaveCopy()):'';if(key===signature)return;signature=key;
    form?.delete();form=null;panel.node.replaceChildren();if(!v)return;
    form=new InputForm({density:{label:'密度（每米）',type:'number',min:0,max:100,step:.01,value:v.density},...Object.fromEntries(['width','height','depth'].map((k,i)=>[k,{label:['宽','高','深'][i],type:'number',min:.01,value:v[k]}]))});panel.node.append(form.node);
    const hint=document.createElement('p');hint.textContent='将盒子覆盖光束经过的区域，在高精度光追渲染中显示体积散射。密度为 0 时关闭效果。';panel.node.append(hint);
    form.on('change',({result,changed_keys=[]})=>{editing=true;try{Undo.initEdit({elements:[v]});for(const k of changed_keys)v[k]=Math.max(k==='density'?0:.01,Math.min(k==='density'?100:1e6,Number(result[k])||0));v.preview_controller.updateAll(v);Undo.finishEdit('调整丁达尔效果盒');Project.saved=false;signature=JSON.stringify(v.getSaveCopy());}finally{editing=false;}});
  }
  const add=new Action('pbr_add_volume',{name:'添加丁达尔效果盒',icon:'deployed_code',condition:()=>Modes.selected?.id==='edit',click(){const elements=[];Undo.initEdit({elements,outliner:true,selection:true});const v=new Volume({position:[0,24,0]}).addTo(Group.first_selected||Outliner.ROOT).init().select().createUniqueName();elements.push(v);Undo.finishEdit('添加丁达尔效果盒');updateSelection();refresh();}});
  BarItems.add_element.side_menu.addAction(add);Interface.Panels.outliner.menu.addAction(add,'add_element');
  Volume.prototype.menu=new Menu(['copy','duplicate','rename','toggle_visibility','delete']);
  for(const event of ['update_selection','finished_edit','undo','redo','select_project']){Blockbench.on(event,refresh);hooks.push([event,refresh]);}
  return {Volume,getVolumes(){return Volume.all.filter(v=>{for(let n=v;n instanceof OutlinerNode;n=n.parent)if(n.visibility===false)return false;return !!v.mesh;}).map(v=>{v.mesh.updateWorldMatrix(true,false);const matrix=v.mesh.matrixWorld.clone().multiply(new THREE.Matrix4().makeScale(Math.max(.01,v.width),Math.max(.01,v.height),Math.max(.01,v.depth)));return {density:v.density,matrix:matrix.toArray()};});},dispose(){form?.delete();panel.delete();add.delete();hooks.forEach(([e,f])=>Blockbench.removeListener(e,f));for(const v of Project?Volume.all:[]){const g=v.mesh?.volumeGuide;if(g){g.geometry.dispose();g.material.dispose();v.mesh.remove(g);delete v.mesh.volumeKey;}}}};
}
