import {EXERCISE_GROUPS,createSessionProgram,normalizeExerciseSelection,selectionDuration,createExerciseSelectionStore} from "./physical-plan.mjs";
import {validateProgram} from "./physical.mjs";
import {createPhysicalPreferences} from "./physical-preferences.mjs";
const format=ms=>`${Math.floor(ms/60000)}:${String(Math.floor(ms/1000)%60).padStart(2,"0")}`;
export function setupPhysicalFlow(root,{player,onView=()=>{},onOverview=()=>{},fetcher=fetch,selectionStore=createExerciseSelectionStore()}={}) {
  const panel=root.querySelector("[data-physical-flow]");
  if(!panel)throw Error("Missing Physical selection screen");
  const find=name=>panel.querySelector(`[data-physical-${name}]`),abort=new AbortController();
  const prefix=document.documentElement.dataset.mountPrefix||"";
  const requestedSet=new URLSearchParams(location.search).get("pmrSet"),legacySets={face:["01","02","03"],"upper-body":["04","05","06","07","08","09"],"lower-body":["10","11","12","13"],breathing:["09"]};
  let source=null,request=null,selection=selectionStore.read(),view=null,preview=false,extrasAnswered=false,session=null,disposed=false,serial=0,starting=false;
  const soundStore=createPhysicalPreferences();
  function soundControls(){const saved=soundStore.read();for(const el of panel.querySelectorAll('[data-physical-sound]')){const key=el.dataset.physicalSound;if(el.type==='checkbox')el.checked=saved[key];else el.value=key==='musicVolume'?String(Math.round(saved[key]*100)):saved[key];}}
  for(const el of panel.querySelectorAll('[data-physical-sound]'))onSound(el);
  function onSound(el){el.addEventListener('change',()=>{const key=el.dataset.physicalSound,value=el.type==='checkbox'?el.checked:key==='musicVolume'?Number(el.value)/100:el.value;soundStore.write({...soundStore.read(),[key]:value});soundControls();},{signal:abort.signal});}
  const checkboxes=new Map(),groupBoxes=new Map();
  const on=(node,event,fn)=>node.addEventListener(event,fn,{signal:abort.signal});
  function summary(){
    if(!source)return;
    selection=normalizeExerciseSelection(selection,[]);
    const ms=selectionDuration(source,selection),label=selection.length?`${selection.length} ${selection.length===1?"exercise":"exercises"} selected · ${format(ms)}`:"Select at least one exercise.";
    find("selection-summary").textContent=label;find("duration").textContent=format(ms);find("prepared-summary").textContent=label;
    panel.querySelector('[data-physical-action="prepare"]').disabled=!selection.length;
    for(const [id,box]of checkboxes)box.checked=selection.includes(id);
    for(const [id,box]of groupBoxes){const group=EXERCISE_GROUPS.find(g=>g.id===id),count=group.ids.filter(i=>selection.includes(i)).length;box.checked=count===group.ids.length;box.indeterminate=count>0&&count<group.ids.length;}
    selectionStore.write(selection);
  }
  function buildList(){
    const groups=EXERCISE_GROUPS.map(group=>{
      const field=document.createElement("fieldset"),legend=document.createElement("legend"),label=document.createElement("label"),all=document.createElement("input");
      field.className="physical-group";all.type="checkbox";all.setAttribute("aria-label","Select all: "+group.title);groupBoxes.set(group.id,all);label.append(all,document.createTextNode(group.title));legend.append(label);field.append(legend);
      on(all,"change",()=>{selection=all.checked?[...selection,...group.ids]:selection.filter(id=>!group.ids.includes(id));summary();});
      for(const id of group.ids){
        const clip=source.clips.find(c=>c.id===id),row=document.createElement("div"),item=document.createElement("label"),box=document.createElement("input"),copy=document.createElement("span"),title=document.createElement("strong"),meta=document.createElement("small"),play=document.createElement("button"),icon=document.createElement("img");
        row.className="physical-exercise-row";box.type="checkbox";box.value=id;box.setAttribute("aria-label","Include "+clip.title);checkboxes.set(id,box);title.textContent=clip.title;meta.textContent=format(clip.durationMs)+(id==="09"?" · easy breathing":" · 2 cycles");copy.append(title,meta);item.append(box,copy);play.type="button";play.className="physical-preview";play.setAttribute("aria-label","Preview "+clip.title);icon.src=prefix+"/bret/main/play.svg";icon.width=32;icon.height=32;icon.alt="";play.append(icon);row.append(item,play);field.append(row);
        on(box,"change",()=>{selection=box.checked?[...selection,id]:selection.filter(i=>i!==id);summary();});on(play,"click",()=>void startPreview(id));
      }
      return field;
    });
    find("groups").replaceChildren(...groups);summary();
  }
  async function load(){
    if(source)return source;
    if(!request){request=(async()=>{
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
      try{
        const response=await fetcher(prefix+"/content/bret/physical/pmr-complete.json",{signal:controller.signal,cache:"no-cache"});
        if(!response.ok)throw Error("Practice request failed");
        const data=await response.json();validateProgram(data);
        if(disposed)throw Error("Practice closed");
        source=data;
        if(requestedSet==="complete")selection=EXERCISE_GROUPS.flatMap(g=>g.ids);
        else if(legacySets[requestedSet])selection=[...legacySets[requestedSet]];
        buildList();
        const poster=source.clips.find(c=>c.id==="00").posterUrl;
        for(const name of ["poster","settle","finish-poster"])find(name).src=prefix+poster;
        find("breath-duration").textContent="· "+format(source.clips.find(c=>c.id==="17").durationMs);
        return source;
      }finally{clearTimeout(timer);request=null;}
    })();}
    return request;
  }
  function render(next,{record=true,focus=true}={}){
    if(disposed)return;view=next;panel.hidden=false;root.querySelector("[data-direction]").hidden=true;
    for(const el of panel.querySelectorAll("[data-physical-view]"))el.hidden=el.dataset.physicalView!==next;
    const titles={selection:"Session steps",settings:"Physical settings",preparation:"Before you start",extras:"Take a moment",completion:"Session complete",exit:"End session?"};
    find("title").textContent=next==="completion"?find("result-title").textContent:(titles[next]||"Physical");find("notice").textContent="";find("retry").hidden=true;soundControls();
    if(record)onView("physical-"+next);if(focus){window.scrollTo({top:0,behavior:"instant"});find("title").focus({preventScroll:true});}
  }
  async function show(next="selection",options={}){
    const token=++serial;player.hide();render(next,options);
    if(next==="settings")return;
    find("notice").textContent=source?"":"Preparing your exercise choices...";
    try{await load();if(token===serial&&!disposed&&view===next)find("notice").textContent="";}catch{if(token===serial&&!disposed){find("notice").textContent="The exercise list could not load. Please retry.";find("retry").hidden=false;}}
  }
  function hide(){serial++;view=null;panel.hidden=true;}
  async function launch(ids,isPreview){if(starting||disposed)return;starting=true;const token=serial;try{const data=await load();if(disposed||token!==serial)return;preview=isPreview;extrasAnswered=isPreview;if(!isPreview)session=[...ids];player.setProgram(createSessionProgram(data,ids,{preview:isPreview,manualRest:find("manual-rest").checked}));hide();onView("physical-player");await player.start({play:true});}catch{if(!disposed){find("notice").textContent="The practice could not start. Please retry.";find("retry").hidden=false;}}finally{starting=false;}}
  function startPreview(id){return launch([id],true);}
  function start(){if(!selection.length)return;return launch([...selection],false);}
  function beforeNext(clip){if(!preview&&!extrasAnswered&&clip.id==="18"){player.hide();render("extras");return false;}return true;}
  function complete(result={}){player.hide();if(preview){void show("selection");return;}const total=session?.length||selection.length,done=result.completedExerciseIds?.length||0;find("result-title").textContent="Session complete";find("result-copy").textContent=`${done} of ${total} areas completed · ${Math.max(0,total-done)} skipped.`;render("completion");}
  function back(){if(preview){player.hide();void show("selection");}else{player.hide();render("exit");}}
  async function closing(breaths){extrasAnswered=true;hide();onView("physical-player");await player.continueWith({insertClip:breaths?source.clips.find(c=>c.id==="17"):null});}
  on(find("back"),"click",()=>{if(view==="selection"||view==="settings"){hide();onOverview();}else if(view==="exit"){hide();onView("physical-player");void player.show();}else void show("selection");});
  on(find("retry"),"click",()=>void show(view||"selection"));
  for(const button of panel.querySelectorAll("[data-physical-action]"))on(button,"click",()=>{
    const action=button.dataset.physicalAction;
    if(action==="all"||action==="clear"){selection=action==="all"?EXERCISE_GROUPS.flatMap(g=>g.ids):[];summary();}
    else if(action.startsWith("preset-")){const group=EXERCISE_GROUPS.find(g=>g.id===action.slice(7));if(group){selection=[...group.ids];summary();}}
    else if(action==="prepare"){if(selection.length){summary();render("preparation");}}
    else if(action==="start"||action==="repeat")void start();
    else if(action==="selection")void show("selection");
    else if(action==="settings-done"||action==="overview"){hide();onOverview();}
    else if(action==="add-breaths"||action==="finish")void closing(action==="add-breaths");
    else if(action==="continue"){hide();onView("physical-player");void player.show();}
    else if(action==="stop"){player.hide();find("result-title").textContent="Finished for now";find("result-copy").textContent="Your practice was stopped before the full selection finished.";render("completion");}
  });
  return {show,hide,beforeNext,complete,back,restorePlayer(){if(!session&&!preview)return show("selection",{record:false});hide();root.querySelector("[data-direction]").hidden=true;return player.show();},dispose(){disposed=true;hide();abort.abort();}};
}
