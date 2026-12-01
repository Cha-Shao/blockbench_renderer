// A bounded, nonblocking GPU queue. Never submit another expensive tile until
// the previous GPU batch has completed. No gl.finish / synchronous timer queries.
export class RenderScheduler {
  constructor(renderer){this.gl=renderer.getContext();this.phase='final';this.lastMotion=-Infinity;this.dragging=false;this.scale=.25;this.tileGrid=2;this.ema=0;this.fence=null;this.submitted=0;this.ext=this.gl.getExtension('EXT_disjoint_timer_query_webgl2');this.query=null;this.batchSize=1;this.gpuMs=0;}
  motion(now=performance.now()){this.lastMotion=now;}
  start(){this.dragging=true;this.motion();}
  end(){this.dragging=false;this.motion();}
  desired(now=performance.now()){return this.dragging||now-this.lastMotion<220?'interactive':'final';}
  poll(now=performance.now()){
    if(!this.fence)return true;
    const gl=this.gl,status=gl.clientWaitSync(this.fence,0,0);
    if(status===gl.TIMEOUT_EXPIRED&&now-this.submitted<250)return false;
    // A delayed fence must not permanently gate the render loop. Still cap
    // submissions to one per polling interval on a busy or throttled driver.
    gl.deleteSync(this.fence);this.fence=null;
    if(status!==gl.WAIT_FAILED&&status!==gl.TIMEOUT_EXPIRED){
      let elapsed=now-this.submitted;
      if(this.query&&gl.getQueryParameter(this.query,gl.QUERY_RESULT_AVAILABLE)&&!gl.getParameter(this.ext.GPU_DISJOINT_EXT)){
        this.gpuMs=gl.getQueryParameter(this.query,gl.QUERY_RESULT)/1e6;
        elapsed=this.gpuMs;
      }
      const tileMs=elapsed/Math.max(1,this.batchSize);this.ema=this.ema?this.ema*.8+tileMs*.2:tileMs;
    }
    if(status===gl.TIMEOUT_EXPIRED)this.ema=Math.max(this.ema,250/Math.max(1,this.batchSize));
    if(this.query){gl.deleteQuery(this.query);this.query=null;}
    return true;
  }
  budget(){return this.phase==='final'&&this.ema>0?Math.max(1,Math.min(4,Math.floor(24/this.ema))):1;}
  begin(){if(this.ext&&!this.query){this.query=this.gl.createQuery();if(this.query)this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT,this.query);}}
  submit(count=1){if(this.fence)return;if(this.query)this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);if(count===0){if(this.query){this.gl.deleteQuery(this.query);this.query=null;}return;}this.batchSize=count;const gl=this.gl;this.fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);this.submitted=performance.now();gl.flush();}
  configure(phase,width,height){
    this.phase=phase;this.ema=0;this.gpuMs=0;
    if(phase==='interactive')return {scale:this.scale,bounces:2,tiles:1};
    this.tileGrid=Math.max(1,Math.min(8,Math.ceil(Math.sqrt(width*height/350000))));
    return {scale:1,bounces:6,tiles:this.tileGrid};
  }
  tune(){if(this.phase==='interactive'){if(this.ema>55)this.scale=.125;else if(this.ema<24)this.scale=.25;}else if(this.phase==='final'){if(this.ema>65)this.tileGrid=Math.min(8,this.tileGrid+1);else if(this.ema<25)this.tileGrid=Math.max(1,this.tileGrid-1);}}
  dispose(){if(this.fence){this.gl.deleteSync(this.fence);this.fence=null;}if(this.query){this.gl.deleteQuery(this.query);this.query=null;}}
}
