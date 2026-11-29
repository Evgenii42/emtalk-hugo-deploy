import {GUIDANCE} from './guidance.mjs';
// Orientation never accrues game time. Only an explicit start/skip callback can.
export function setupGameInstructions(root){
  const panel=root.querySelector('[data-game-voice]');
  if(!panel)return null;
  const audio=panel.querySelector('audio'),copy=panel.querySelector('[data-game-voice-copy]'),status=panel.querySelector('[data-game-voice-status]'),skip=panel.querySelector('[data-game-voice-skip]'),retry=panel.querySelector('[data-game-voice-retry]');
  const toggle=root.querySelector('[data-game-voice-enabled]'),listen=root.querySelector('[data-game-voice-listen]');
  let pending=null,serial=0,current=null;
  try{toggle.checked=localStorage.getItem('emtalk.bret.games.voice.v1')!=='off';}catch{}
  const cancel=()=>{serial++;pending=null;audio.pause();audio.removeAttribute('src');audio.load();panel.hidden=true;};
  const finish=()=>{const next=pending;cancel();next?.();};
  function play(id,done=()=>{}){
    cancel();if(!toggle.checked){done();return;}
    const cue=GUIDANCE['game-'+id];if(!cue){done();return;}
    pending=done;current=id;panel.hidden=false;copy.textContent=cue.text;
    status.textContent='Listen to the instructions, or continue when ready.';
    audio.src=(document.documentElement.dataset.mountPrefix||'')+cue.url;
    const token=serial;
    Promise.resolve(audio.play()).catch(()=>{if(token===serial)status.textContent='Instructions could not play. Retry, or read the instructions and continue.';});
  }
  audio.addEventListener('ended',()=>{if(!document.hidden)finish();});
  audio.addEventListener('error',()=>{if(pending)status.textContent='Instructions could not load. Retry, or read the instructions and continue.';});
  skip.addEventListener('click',finish);retry.addEventListener('click',()=>{const next=pending;play(current,next||(()=>{}));});
  listen.addEventListener('click',()=>{const id=root.querySelector('[data-player]')?.dataset.gameId;if(id)play(id);});
  toggle.addEventListener('change',()=>{try{localStorage.setItem('emtalk.bret.games.voice.v1',toggle.checked?'on':'off');}catch{}if(!toggle.checked&&pending)finish();});
  const pause=()=>{if(pending){audio.pause();status.textContent='Instructions paused. Replay, or continue when ready.';}};
  const hidden=()=>{if(document.hidden)pause();};
  document.addEventListener('visibilitychange',hidden);
  window.addEventListener('pagehide',pause);
  return {play,cancel,dispose(){cancel();document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',pause);}};
}
