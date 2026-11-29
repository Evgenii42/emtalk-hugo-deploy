export const PHYSICAL_SETTINGS_KEY="emtalk.bret.pmr.settings.v1";
export const PHYSICAL_DEFAULTS=Object.freeze({version:1,voiceEnabled:true,musicEnabled:false,musicVolume:.65,musicTrack:"daylight"});
export function normalizePhysicalSettings(value){
  if(!value||value.version!==1)return {...PHYSICAL_DEFAULTS};
  return {version:1,
    voiceEnabled:typeof value.voiceEnabled==="boolean"?value.voiceEnabled:PHYSICAL_DEFAULTS.voiceEnabled,
    musicEnabled:typeof value.musicEnabled==="boolean"?value.musicEnabled:PHYSICAL_DEFAULTS.musicEnabled,
    musicTrack:["daylight","soft-strings"].includes(value.musicTrack)?value.musicTrack:PHYSICAL_DEFAULTS.musicTrack,
    musicVolume:typeof value.musicVolume==="number"&&Number.isFinite(value.musicVolume)&&value.musicVolume>=0&&value.musicVolume<=1?value.musicVolume:PHYSICAL_DEFAULTS.musicVolume};
}
export function createPhysicalPreferences({storage=()=>globalThis.localStorage}={}){
  return {
    read(){try{const raw=storage()?.getItem(PHYSICAL_SETTINGS_KEY);return normalizePhysicalSettings(raw&&raw.length<1024?JSON.parse(raw):null);}catch{return {...PHYSICAL_DEFAULTS};}},
    write(value){try{storage()?.setItem(PHYSICAL_SETTINGS_KEY,JSON.stringify(normalizePhysicalSettings(value)));return true;}catch{return false;}}
  };
}
