const assert=require('node:assert/strict'),fs=require('node:fs');
const source=fs.readFileSync('plugin.js','utf8');
const start=source.indexOf('   const status = root.querySelector'),end=source.indexOf('   const host=document.createElement',start);
assert.ok(start>=0&&end>start);
const title={},detail={},status={},overlay={hidden:false,dataset:{state:'preparing'},querySelector:q=>q==='.pbr_overlay_title'?title:detail};
const root={querySelector:q=>q==='[name=status]'?status:overlay};
const update=new Function('root',source.slice(start,end)+';return updateStatus;')(root);
for(const message of ['正在读取材质和模型…','正在建立光追加速结构、编译 GPU 着色器…','正在编译 GPU 着色器…','正在切换兼容光追着色器…']){
 update(message);assert.equal(overlay.hidden,false);assert.equal(title.textContent,'准备中…');assert.equal(detail.textContent,message);
}
update('0/256采样 · 区块 1/9');assert.equal(overlay.hidden,false);assert.equal(detail.textContent,'正在生成首张预览…');
update('1/256采样');assert.equal(overlay.hidden,true);
update('0/256采样 · 区块 2/9');assert.equal(overlay.hidden,true);
update('正在编译 GPU 着色器…');assert.equal(overlay.hidden,false);
update('交互预览 · 25% · 0 spp');assert.equal(overlay.hidden,false);
update('交互预览 · 25% · 1 spp');assert.equal(overlay.hidden,true);
for(const message of ['渲染准备失败：test','GPU 着色器编译失败，请切换低精档','GPU 上下文丢失，请关闭后重新打开渲染窗口','渲染失败：test']){
 update(message);assert.equal(overlay.hidden,false);assert.equal(overlay.dataset.state,'error');assert.equal(title.textContent,'渲染失败');assert.equal(detail.textContent,message);
}
update('正在读取材质和模型…');update('渲染预览 · 256 × 256');assert.equal(overlay.hidden,true);
update('正在读取材质和模型…');update('自适应采样完成 · 64/256');assert.equal(overlay.hidden,true);
console.log('Preparation overlay status transitions passed');