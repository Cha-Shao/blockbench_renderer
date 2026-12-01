// WebGL2 PBO readback. Some ANGLE/SwiftShader contexts reject a PBO fence;
// retain a synchronous fallback rather than returning zero-filled guide data.
export async function readFloatTarget(renderer,target,attachment=0,valid=()=>true){
  const gl=renderer.getContext(),w=target.width,h=target.height,out=new Float32Array(w*h*4);
  function withTarget(fn){
    const previous=renderer.getRenderTarget();
    try{renderer.setRenderTarget(target);gl.readBuffer(gl.COLOR_ATTACHMENT0+attachment);return fn();}
    finally{gl.readBuffer(gl.COLOR_ATTACHMENT0);renderer.setRenderTarget(previous);}
  }
  const stats=renderer.pbrReadbacks??=( {async:0,sync:0} );
  const pbo=gl.createBuffer();let fence=null;
  try{
    if(!pbo)throw Error('PBO unavailable');
    withTarget(()=>{
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER,pbo);
      try{gl.bufferData(gl.PIXEL_PACK_BUFFER,out.byteLength,gl.STREAM_READ);gl.readPixels(0,0,w,h,gl.RGBA,gl.FLOAT,0);if(gl.getError()!==gl.NO_ERROR)throw Error('PBO readPixels rejected');fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);gl.flush();}
      finally{gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null);}
    });
    if(!fence)throw Error('GPU readback fence unavailable');
    const start=performance.now();
    while(valid()){
      const status=gl.clientWaitSync(fence,0,0);
      if(status===gl.ALREADY_SIGNALED||status===gl.CONDITION_SATISFIED){
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER,pbo);
        try{gl.getBufferSubData(gl.PIXEL_PACK_BUFFER,0,out);}finally{gl.bindBuffer(gl.PIXEL_PACK_BUFFER,null);}
        if(gl.getError()!==gl.NO_ERROR)throw Error('PBO getBufferSubData rejected');stats.async++;return out;
      }
      if(status===gl.WAIT_FAILED||performance.now()-start>15000)throw Error('GPU readback fence failed');
      await new Promise(resolve=>setTimeout(resolve,8));
    }
    throw Error('GPU readback cancelled');
  }catch(e){
    if(!valid()||gl.isContextLost())throw e;
    withTarget(()=>gl.readPixels(0,0,w,h,gl.RGBA,gl.FLOAT,out));
    if(gl.getError()!==gl.NO_ERROR)throw Error('GPU synchronous readback failed');stats.sync++;return out;
  }finally{if(fence)gl.deleteSync(fence);if(pbo)gl.deleteBuffer(pbo);}
}
