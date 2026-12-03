const esbuild=require('esbuild'),fs=require('node:fs'),path=require('node:path');
async function main(){
 const worker=await esbuild.build({entryPoints:['node_modules/three-mesh-bvh/src/workers/generateMeshBVH.worker.js'],bundle:true,write:false,format:'iife',platform:'browser',target:'chrome110',minify:true});
 const workerSource=worker.outputFiles[0].text;
 await esbuild.build({entryPoints:['renderer.js'],bundle:true,outfile:'renderer.bundle.js',format:'cjs',platform:'browser',target:'chrome110',minify:true,legalComments:'eof',plugins:[{name:'embedded-runtime',setup(b){
 b.onLoad({filter:/GenerateMeshBVHWorker\.js$/},args=>{const s=fs.readFileSync(args.path,'utf8'),before="return new Worker( new URL( './generateMeshBVH.worker.js', import.meta.url ), { type: 'module' } );";if(!s.includes(before))throw Error('BVH worker source changed');return {contents:s.replace(before,()=>`const url=URL.createObjectURL(new Blob([${JSON.stringify(workerSource)}],{type:'application/javascript'}));const worker=new Worker(url);URL.revokeObjectURL(url);return worker;`),loader:'js'};});
 b.onResolve({filter:/^oidn-demo-weights$/},()=>({path:'weights',namespace:'embedded'}));b.onLoad({filter:/.*/,namespace:'embedded'},()=>({contents:'export default '+JSON.stringify(fs.readFileSync('vendor/rt_hdr_alb_nrm.tza').toString('base64'))+';',loader:'js'}));
 }}]});
 const bundle=fs.readFileSync('renderer.bundle.js','utf8');
 const plugin=fs.readFileSync('plugin.js','utf8').replace('/* LIGHT_SYSTEM */',()=>fs.readFileSync('lights.js','utf8')).replace('/* VOLUME_SYSTEM */',()=>fs.readFileSync('volumes.js','utf8')).replace('/* VIEWPORT_SYSTEM */',()=>fs.readFileSync('viewport.js','utf8'));
 const notices=['three','three-mesh-bvh','three-gpu-pathtracer','oidn-webgpu','@petamoriken/float16'].filter(n=>fs.existsSync('node_modules/'+n+'/LICENSE')).map(n=>n+'\n'+fs.readFileSync('node_modules/'+n+'/LICENSE','utf8')).join('\n\n')+'\n\nOIDN HDR guided weights (Intel Corporation)\n'+fs.readFileSync('vendor/OIDN-WEIGHTS-LICENSE.txt','utf8');
 fs.writeFileSync('THIRD_PARTY_NOTICES.txt',notices);fs.mkdirSync('dist',{recursive:true});
 fs.writeFileSync('dist/blockbench_renderer.js',plugin.replace('const runtime = NATIVE_RENDERER;',()=> 'const runtime = (function(){const module={exports:{}};const exports=module.exports;\n'+bundle+'\nreturn module.exports;})();')+'\n/* Third-party licenses\n'+notices.replace(/\*\//g,'* /')+'\n*/\n');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
