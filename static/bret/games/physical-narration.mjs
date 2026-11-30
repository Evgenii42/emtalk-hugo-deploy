import {hasPlaybackBuffer} from './playback-buffer.mjs';

// Exactly two media owners: current voice and the next selected voice.
export function createNarrationTrack({audio:initialAudio,standbyAudio=null,mediaLoader=null,document:doc=globalThis.document,onError=()=>{},timers=globalThis,prefix=''}={}) {
  let audio=initialAudio,standby=standbyAudio,standbySource=null;
  let video=null,record=null,enabled=false,disposed=false,waiting=false,pending=false,serial=0,source=null;
  let oncePlayed=false,bufferTimer=null,videoWaitTimer=null;
  const detach=[],waiters=new Set(),requests=new WeakMap();
  const retain=()=>mediaLoader?.retain([source,standbySource].filter(Boolean));
  function assign(node,url){
    const request={};requests.set(node,request);retain();
    if(!mediaLoader){node.src=url;node.load();return;}
    void mediaLoader.load(url).then(resource=>{
      if(disposed||requests.get(node)!==request)return;
      node.src=resource;node.preload='auto';node.load();
    }).catch(error=>{
      if(disposed||requests.get(node)!==request||error.name==='AbortError')return;
      requests.delete(node);node.removeAttribute('src');node.load();
      if(node===audio&&source===url){source=null;failed(error);}
      else if(node===standby&&standbySource===url){standbySource=null;retain();}
    });
  }
  const cancelReady=()=>{for(const cancel of [...waiters])cancel();};
  const stopped=()=>disposed||!enabled||!record||!video||video.paused||video.ended||video.seeking||video.error||waiting||oncePlayed||doc?.hidden;
  function clearVideoWait(){clearTimeout(videoWaitTimer);videoWaitTimer=null;}
  function stop(){serial++;pending=false;clearTimeout(bufferTimer);bufferTimer=null;clearVideoWait();audio.pause();}
  function clearPrefetch(){if(!standby)return;requests.delete(standby);standby.pause();standby.removeAttribute('src');standby.preload='none';standby.load();standbySource=null;retain();}
  function failed(error){enabled=false;cancelReady();stop();clearPrefetch();onError(error);}
  function choose(narration){return narration?.sources.find(s=>audio.canPlayType(s.mimeType));}
  function prepare(){
    if(!enabled||!record||source)return;
    const chosen=choose(record);
    if(!chosen){failed(Error('No supported narration format is available.'));return;}
    source=prefix+chosen.url;audio.preload='auto';assign(audio,source);
  }
  function sync(force=false){
    if(disposed)return;
    try{
      prepare();
      if(video&&record&&audio.readyState>=2&&!audio.seeking){
        const target=Math.max(0,Math.min(video.currentTime||0,record.durationMs/1000));
        // Decoder clocks can differ by a few frames on phones. Seeking every
        //100ms at100ms drift repeatedly interrupts speech, especially when a
        // previous seek has not finished. Explicit video seeks still align.
        if(force||Math.abs(audio.currentTime-target)>.35)audio.currentTime=target;
        audio.playbackRate=video.playbackRate||1;
      }
      if(stopped()){stop();return;}
      if(audio.readyState<2||audio.seeking||!audio.paused||pending)return;
      const owner=audio,attempt=++serial;pending=true;
      Promise.resolve(owner.play()).then(()=>{
        if(attempt===serial)pending=false;
        if(owner!==audio||stopped())owner.pause();
      }).catch(error=>{if(!disposed&&attempt===serial&&owner===audio)failed(error);});
    }catch(error){failed(error);}
  }
  const loaded=()=>sync();
  const error=()=>{if(source)failed(Error('Voice instructions could not load.'));};
  const stalled=()=>{clearTimeout(bufferTimer);bufferTimer=setTimeout(()=>{
    bufferTimer=null;
    if(enabled&&video&&!video.paused&&!video.ended&&audio.readyState<3&&!audio.seeking)failed(Error('Voice instructions are buffering. Retry to continue.'));
  },350);};
  function audioEvents(node,attach){for(const [type,fn]of [['loadeddata',loaded],['seeked',loaded],['canplay',loaded],['error',error],['waiting',stalled]])node[attach?'addEventListener':'removeEventListener'](type,fn);}
  audioEvents(audio,true);
  function bind(next,narration=null){
    cancelReady();stop();oncePlayed=false;for(const off of detach.splice(0))off();
    const changed=record!==narration,chosen=choose(narration),url=chosen?prefix+chosen.url:null;
    video=next;record=narration;waiting=false;
    if(changed){
      if(url&&standbySource===url&&!standby.error){
        audioEvents(audio,false);
        const previous=audio,previousSource=source;
        audio=standby;source=standbySource;standby=previous;standbySource=previousSource;
        audio.preload='auto';audioEvents(audio,true);
      }else{requests.delete(audio);source=null;audio.removeAttribute('src');audio.load();retain();}
    }
    if(!record)clearPrefetch();
    if(video){
      const on=(type,fn)=>{const node=video;node.addEventListener(type,fn);detach.push(()=>node.removeEventListener(type,fn));};
      on('playing',()=>{clearVideoWait();waiting=false;sync();});on('play',()=>sync());
      for(const type of ['pause','seeking','ended','error'])on(type,stop);
      on('ended',()=>{if(record?.repeatPolicy==='once_per_entry')oncePlayed=true;});
      for(const type of ['seeked','ratechange'])on(type,()=>sync(true));
      on('waiting',()=>{
        // A decoder may emit waiting/playing a few milliseconds apart even
        // for a complete local Blob. Do not chop speech on these brief gaps.
        clearVideoWait();videoWaitTimer=setTimeout(()=>{
          videoWaitTimer=null;waiting=true;stop();
        },120);
      });
    }
    sync(true);
  }
  function prefetch(nextRecord){
    if(!standby)return;
    if(disposed||!enabled||!nextRecord){clearPrefetch();return;}
    const chosen=choose(nextRecord),url=chosen?prefix+chosen.url:null;
    if(!url){clearPrefetch();return;}
    if(standbySource===url&&!standby.error)return;
    clearPrefetch();standbySource=url;standby.preload='auto';assign(standby,url);
  }
  function ready({timeoutMs=12000}={}){
    if(!enabled||!record||oncePlayed)return Promise.resolve();
    prepare();
    if(!enabled||!source||audio.error)return Promise.reject(Error('Voice instructions could not load.'));
    const owner=audio,expected=source;
    const buffered=()=>audio.readyState>=3&&hasPlaybackBuffer(audio,video?.currentTime||0,record.durationMs/1000);
    if(buffered())return Promise.resolve();
    return new Promise((resolve,reject)=>{
      let timeout;
      const events=['loadeddata','progress','canplay','canplaythrough'];
      function clean(){clearTimeout(timeout);waiters.delete(cancel);for(const type of events)owner.removeEventListener(type,done);owner.removeEventListener('error',bad);}
      function cancel(){clean();reject(Object.assign(Error('Voice request superseded'),{name:'AbortError'}));}
      function done(){if(owner!==audio||source!==expected||disposed){cancel();}else if(buffered()){clean();resolve();}}
      function bad(){clean();reject(Error('Voice instructions could not load.'));}
      for(const type of events)owner.addEventListener(type,done);owner.addEventListener('error',bad);waiters.add(cancel);
      timeout=setTimeout(()=>{clean();reject(Error('Voice instructions are taking longer to load.'));},timeoutMs);
    });
  }
  const hidden=()=>{if(doc?.hidden){video?.pause();cancelReady();stop();clearPrefetch();}};
  doc?.addEventListener('visibilitychange',hidden);
  const timer=timers.setInterval(()=>sync(),100);
  return{
    bind,prefetch,clearPrefetch,ready,pause(){cancelReady();stop();},
    setEnabled(value){enabled=Boolean(value);if(!enabled){cancelReady();clearPrefetch();}if(enabled&&audio.error){source=null;audio.removeAttribute('src');audio.load();}sync(true);},
    get enabled(){return enabled;},get activeAudio(){return audio;},
    isSpeaking(){return Boolean(enabled&&record&&video&&!audio.paused&&!video.paused&&!oncePlayed&&record.speechWindows.some(w=>video.currentTime>=w.start&&video.currentTime<w.end));},
    dispose(){if(disposed)return;disposed=true;cancelReady();stop();clearPrefetch();for(const off of detach.splice(0))off();audioEvents(audio,false);doc?.removeEventListener('visibilitychange',hidden);timers.clearInterval(timer);requests.delete(audio);audio.removeAttribute('src');audio.load();mediaLoader?.dispose();}
  };
}
