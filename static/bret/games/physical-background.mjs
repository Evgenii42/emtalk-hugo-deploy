// Music owns its own looping position; exercise and voice own their clocks.
export function createBackgroundTrack({audio,document:doc=globalThis.document,onError=()=>{},contextFactory=null,timers=globalThis,isSpeaking=()=>false}={}) {
  let enabled=false,volume=.65,video=null,waiting=false,disposed=false,pending=false,serial=0,context=null,gain=null,analyser=null;
  const detach=[];
  audio.loop=true;audio.preload='none';
  function audible(){return !disposed&&enabled&&video&&!video.paused&&!video.ended&&!video.seeking&&!video.error&&!waiting&&!doc?.hidden;}
  function stop(){serial++;pending=false;audio.pause();}
  function level(){
    const target=enabled ? volume*(isSpeaking() ? .75 : 1) : 0;
    if(gain&&context){gain.gain.setTargetAtTime(target,context.currentTime,.12);}
    else audio.volume=target;
  }
  function prepareGraph(){
    if(context||!contextFactory)return;
    context=contextFactory();gain=context.createGain();gain.gain.value=0;
    analyser=context.createAnalyser();analyser.fftSize=1024;
    context.createMediaElementSource(audio).connect(gain);gain.connect(analyser);analyser.connect(context.destination);audio.volume=1;level();
  }
  function sync(){
    level();if(!audible()){stop();return;}
    if(!audio.paused||pending)return;
    const attempt=++serial;pending=true;
    try{
      const play=audio.play();
      Promise.resolve(play).then(()=>{if(attempt===serial)pending=false;if(!audible())audio.pause();})
        .catch(e=>{if(disposed||attempt!==serial)return;enabled=false;pending=false;audio.pause();level();onError(e);});
    }catch(e){enabled=false;pending=false;audio.pause();level();onError(e);}
  }
  function bind(next){
    for(const off of detach.splice(0))off();
    stop();video=next;waiting=false;
    if(video){
      const on=(type,fn)=>{video.addEventListener(type,fn);const node=video;detach.push(()=>node.removeEventListener(type,fn));};
      on('playing',()=>{waiting=false;sync();});
      on('waiting',()=>{waiting=true;stop();});
      for(const type of ['pause','seeking','ended','error'])on(type,stop);
      on('seeked',sync);on('play',sync);
    }
    sync();
  }
  const hidden=()=>{if(doc.hidden){video?.pause();stop();}};
  doc?.addEventListener('visibilitychange',hidden);
  const failed=()=>{enabled=false;stop();level();onError(Error('Background music could not load.'));};
  audio.addEventListener('error',failed);
  const timer=timers.setInterval(()=>{if(!disposed)level();},80);
  function unlock(){if(enabled){try{prepareGraph();void context?.resume().catch(failed);}catch(e){failed();}}}
  return {
    bind,
    unlock,
    restoreEnabled(value){enabled=Boolean(value);level();sync();},
    setEnabled(value){enabled=Boolean(value);unlock();sync();},
    setVolume(value){volume=Math.max(0,Math.min(1,Number(value)||0));level();},
    pause:stop,
    get enabled(){return enabled;},
    get volume(){return volume;},
    outputRMS(){if(!analyser||disposed)return 0;const samples=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(samples);return Math.sqrt(samples.reduce((sum,x)=>sum+x*x,0)/samples.length);},
    dispose(){disposed=true;stop();for(const off of detach.splice(0))off();doc?.removeEventListener('visibilitychange',hidden);audio.removeEventListener('error',failed);timers.clearInterval(timer);void context?.close();}
  };
}
