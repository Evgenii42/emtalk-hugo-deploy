export const EXERCISE_GROUPS = Object.freeze([
  {id:"face-neck",title:"Face and neck",ids:["01","02","03","04"]},
  {id:"upper-body",title:"Upper body",ids:["05","06","07","08","09"]},
  {id:"lower-body",title:"Abdomen and legs",ids:["10","11","12","13"]},
]);
export const EXERCISE_IDS = Object.freeze(EXERCISE_GROUPS.flatMap(g=>g.ids));
export function normalizeExerciseSelection(value, fallback=EXERCISE_IDS) {
  if (!Array.isArray(value) || value.some(id=>!EXERCISE_IDS.includes(id))) return [...fallback];
  return EXERCISE_IDS.filter(id=>value.includes(id));
}
export function createSessionProgram(source, selected, {preview=false,manualRest=false}={}) {
  const ids=normalizeExerciseSelection(selected,[]);
  if(!ids.length) throw Error("Select at least one exercise.");
  const byId=new Map(source.clips.map(c=>[c.id,c]));
  const order=preview?ids:["00",...ids,"14","15",...(manualRest?["16"]:[]),"18"];
  if(order.some(id=>!byId.has(id)))throw Error("The selected practice is incomplete.");
  const clips=order.map(id=>({...byId.get(id),areaIndex:ids.includes(id)?ids.indexOf(id)+1:null}));
  return {...source,id:preview?"pmr-preview":"pmr-custom",title:preview?clips[0].title:"Progressive muscle release",
    clips,durationMs:clips.reduce((n,c)=>n+c.durationMs,0),areaCount:ids.length,
    selection:{exerciseIds:ids,repetitionsAlreadyInVideo:true,preview,manualRest:!preview&&manualRest}};
}
export function selectionDuration(source, ids) {
  const selected=normalizeExerciseSelection(ids,[]);
  return selected.length?createSessionProgram(source,selected).durationMs:0;
}
const KEY="emtalk.bret.pmr.selection.v1";
export function createExerciseSelectionStore(storage) {
  if(storage===undefined){try{storage=globalThis.localStorage;}catch{storage=null;}}
  return {
    read(){try{const value=JSON.parse(storage?.getItem(KEY)||"null");return value?.version===1?normalizeExerciseSelection(value.exerciseIds):[...EXERCISE_IDS];}catch{return [...EXERCISE_IDS];}},
    write(ids){try{storage?.setItem(KEY,JSON.stringify({version:1,methodId:"pmr",exerciseIds:normalizeExerciseSelection(ids,[])}));}catch{/* Selection remains usable for this visit. */}},
  };
}
