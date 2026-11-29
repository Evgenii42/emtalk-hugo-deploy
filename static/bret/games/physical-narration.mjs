// Narration follows the active exercise. Music keeps its independent position.
export function createNarrationTrack({audio, document:doc=globalThis.document, onError=()=>{}, timers=globalThis, prefix=""}={}) {
  let video=null, record=null, enabled=false, disposed=false, waiting=false, pending=false, serial=0, source=null;
  const detach=[],waiters=new Set();let oncePlayed=false,bufferTimer=null;
  const cancelReady=()=>{for(const cancel of [...waiters])cancel();};
  const stopped=()=>disposed||!enabled||!record||!video||video.paused||video.ended||video.seeking||video.error||waiting||oncePlayed||doc?.hidden;
  function stop(){serial++;pending=false;clearTimeout(bufferTimer);bufferTimer=null;audio.pause();}
  function failed(error){enabled=false;stop();onError(error);}
  function prepare(){
    if(!enabled||!record||source)return;
    const chosen=record.sources.find(s=>audio.canPlayType(s.mimeType));
    if(!chosen){failed(Error("No supported narration format is available."));return;}
    source=prefix+chosen.url;audio.src=source;audio.load();
  }
  function sync(force=false){
    if(disposed)return;
    try {
      prepare();
      if(video&&record&&audio.readyState>=1){
        const target=Math.max(0,Math.min(video.currentTime||0,Number.isFinite(audio.duration)?audio.duration:Infinity));
        if(force||Math.abs(audio.currentTime-target)>.1)audio.currentTime=target;
        audio.playbackRate=video.playbackRate||1;
      }
      if(stopped()){stop();return;}
      if(audio.readyState<1||!audio.paused||pending)return;
      const attempt=++serial;pending=true;
      Promise.resolve(audio.play()).then(()=>{
        if(attempt===serial)pending=false;
        if(stopped())audio.pause();
      }).catch(error=>{if(!disposed&&attempt===serial)failed(error);});
    } catch(error){failed(error);}
  }
  function bind(next, narration=null){
    cancelReady();stop();oncePlayed=false;for(const off of detach.splice(0))off();
    const changed=record!==narration;
    video=next;record=narration;waiting=false;
    if(changed){source=null;audio.removeAttribute("src");audio.load();}
    if(video){
      const on=(type,fn)=>{const node=video;node.addEventListener(type,fn);detach.push(()=>node.removeEventListener(type,fn));};
      on("playing",()=>{waiting=false;sync(true);});
      on("play",()=>sync(true));
      for(const type of ["pause","seeking","ended","error"])on(type,stop);
      on("ended",()=>{if(record?.repeatPolicy==="once_per_entry")oncePlayed=true;});
      for(const type of ["seeked","ratechange"])on(type,()=>sync(true));
      on("waiting",()=>{waiting=true;stop();});
    }
    sync(true);
  }
  const loaded=()=>sync(true), error=()=>{if(source)failed(Error("Voice instructions could not load."));};
  const hidden=()=>{if(doc?.hidden){video?.pause();cancelReady();stop();}};
  const stalled=()=>{clearTimeout(bufferTimer);bufferTimer=setTimeout(()=>{bufferTimer=null;if(enabled&&video&&!video.paused&&!video.ended&&audio.readyState<3&&!audio.seeking)failed(Error("Voice instructions are buffering. Retry to continue."));},350);};
  audio.addEventListener("loadedmetadata",loaded);audio.addEventListener("error",error);
  audio.addEventListener("waiting",stalled);
  doc?.addEventListener("visibilitychange",hidden);
  const timer=timers.setInterval(()=>sync(),100);
  function ready({timeoutMs=12000}={}) {
    if(!enabled||!record)return Promise.resolve();
    prepare();
    if(!enabled||!source||audio.error)return Promise.reject(Error("Voice instructions could not load."));
    if(audio.readyState>=3)return Promise.resolve();
    const expected=source;
    return new Promise((resolve,reject)=>{
      let timeout;
      function cancel(){clean();reject(Object.assign(Error("Voice request superseded"),{name:"AbortError"}));}
      function clean(){clearTimeout(timeout);waiters.delete(cancel);audio.removeEventListener("canplay",done);audio.removeEventListener("error",error);}
      function done(){if(source!==expected||disposed){clean();reject(Object.assign(Error("Voice request superseded"),{name:"AbortError"}));}else if(audio.readyState>=3){clean();resolve();}}
      function error(){clean();reject(Error("Voice instructions could not load."));}
      audio.addEventListener("canplay",done);audio.addEventListener("error",error);
      waiters.add(cancel);
      timeout=setTimeout(()=>{clean();reject(Error("Voice instructions are taking longer to load."));},timeoutMs);
    });
  }
  return {
    bind, pause(){cancelReady();stop();}, ready,
    setEnabled(value){enabled=Boolean(value);if(!enabled)cancelReady();if(enabled&&audio.error){source=null;audio.removeAttribute("src");audio.load();}sync(true);},
    get enabled(){return enabled;},
    isSpeaking(){return Boolean(enabled&&record&&video&&!audio.paused&&!video.paused&&record.speechWindows.some(w=>video.currentTime>=w.start&&video.currentTime<w.end));},
    dispose(){if(disposed)return;disposed=true;cancelReady();stop();for(const off of detach.splice(0))off();audio.removeEventListener("loadedmetadata",loaded);audio.removeEventListener("error",error);audio.removeEventListener("waiting",stalled);doc?.removeEventListener("visibilitychange",hidden);timers.clearInterval(timer);audio.removeAttribute("src");audio.load();}
  };
}
