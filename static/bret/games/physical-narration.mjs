// Narration follows the active exercise. Music keeps its independent position.
export function createNarrationTrack({audio, document:doc=globalThis.document, onError=()=>{}, timers=globalThis, prefix=""}={}) {
  let video=null, record=null, enabled=false, disposed=false, waiting=false, pending=false, serial=0, source=null;
  const detach=[];
  const stopped=()=>disposed||!enabled||!record||!video||video.paused||video.ended||video.seeking||video.error||waiting||doc?.hidden;
  function stop(){serial++;pending=false;audio.pause();}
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
    stop();for(const off of detach.splice(0))off();
    const changed=record!==narration;
    video=next;record=narration;waiting=false;
    if(changed){source=null;audio.removeAttribute("src");audio.load();}
    if(video){
      const on=(type,fn)=>{const node=video;node.addEventListener(type,fn);detach.push(()=>node.removeEventListener(type,fn));};
      on("playing",()=>{waiting=false;sync(true);});
      on("play",()=>sync(true));
      for(const type of ["pause","seeking","ended","error"])on(type,stop);
      for(const type of ["seeked","ratechange"])on(type,()=>sync(true));
      on("waiting",()=>{waiting=true;stop();});
    }
    sync(true);
  }
  const loaded=()=>sync(true), error=()=>{if(source)failed(Error("Voice instructions could not load."));};
  const hidden=()=>{if(doc?.hidden){video?.pause();stop();}};
  audio.addEventListener("loadedmetadata",loaded);audio.addEventListener("error",error);
  doc?.addEventListener("visibilitychange",hidden);
  const timer=timers.setInterval(()=>sync(),100);
  return {
    bind, pause:stop,
    setEnabled(value){enabled=Boolean(value);if(enabled&&audio.error){source=null;audio.removeAttribute("src");audio.load();}sync(true);},
    get enabled(){return enabled;},
    isSpeaking(){return Boolean(enabled&&record&&video&&!audio.paused&&!video.paused&&record.speechWindows.some(w=>video.currentTime>=w.start&&video.currentTime<w.end));},
    dispose(){if(disposed)return;disposed=true;stop();for(const off of detach.splice(0))off();audio.removeEventListener("loadedmetadata",loaded);audio.removeEventListener("error",error);doc?.removeEventListener("visibilitychange",hidden);timers.clearInterval(timer);audio.removeAttribute("src");audio.load();}
  };
}
