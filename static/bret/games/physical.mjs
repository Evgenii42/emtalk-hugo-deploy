import { createPhysicalMediaLoader } from "./physical-media.mjs";
import { createBackgroundTrack } from "./physical-background.mjs";
import { createNarrationTrack } from "./physical-narration.mjs";
import { createPhysicalPreferences } from "./physical-preferences.mjs";
import { hasPlaybackBuffer } from "./playback-buffer.mjs";

// The authored manifest owns action text. Phase IDs identify timeline records;
// renaming an ID must not silently change what the visitor is told to do.
export const PHASES = Object.freeze({
  tense: { label: "Tense gently", colour: "#FF7D09" },
  relax: { label: "Relax", colour: "#4AFF4A" },
  switch: { label: "Prepare / transition", colour: "#5B9FC9" },
});
const COPY = Object.freeze({
  paused: "Paused. Continue when ready.",
  interrupted:
    "Video interrupted. Retry to restore your position, or use the text instructions below.",
  selected: "Step selected. Playback is paused. Continue when ready.",
  restarted: "Practice restarted and paused. Start when ready.",
});
const READY_TIMEOUT_MS = 20000;
const MANIFEST_TIMEOUT_MS = 30000;
const MAX_CLIPS = 100;
const MEDIA_BASE = "https://bret.invalid";
const IDENTIFIER = /^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/;
const MEDIA_PATH =
  /^\/media\/bret\/pmr\/pmr-[a-z0-9-]+\.[a-f0-9]{12,64}\.(mp4|webm|webp|opus|mp3)$/;
const text = (value) => typeof value === "string" && value.trim().length > 0;

export function phaseAt(clip, seconds) {
  const frame = Math.min(
    clip.frames - 1,
    Math.max(0, Math.floor(seconds * clip.fps)),
  );
  return (
    clip.phases.find(
      (phase) => phase.startFrame <= frame && frame < phase.endFrame,
    ) || clip.phases[clip.phases.length - 1]
  );
}
export function phaseRemaining(clip, seconds) {
  const phase = phaseAt(clip, seconds);
  let end = phase.endFrame;
  if (phase.state === "tense") {
    for (
      let i = clip.phases.indexOf(phase) + 1;
      i < clip.phases.length && clip.phases[i].state === "tense";
      i++
    )
      end = clip.phases[i].endFrame;
  }
  return Math.max(0, end / clip.fps - seconds);
}
export function instructionAt(clip, phase) {
  return phase.instruction;
}
export function clock(seconds) {
  seconds = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
export function elapsedClock(seconds) {
  return clock(Math.floor(Math.max(0, seconds)));
}

function validMediaPath(value, extension) {
  if (
    typeof value !== "string" ||
    !MEDIA_PATH.test(value) ||
    !value.endsWith("." + extension)
  )
    return false;
  const url = new URL(value, MEDIA_BASE);
  return (
    url.origin === MEDIA_BASE &&
    url.pathname === value &&
    !url.search &&
    !url.hash
  );
}
export function validateProgram(program) {
  if (
    program?.schemaVersion !== 1 ||
    !Array.isArray(program.clips) ||
    program.clips.length < 1 ||
    program.clips.length > MAX_CLIPS
  )
    throw Error(
      "Invalid PMR program: expected 1 to 100 clips in schemaVersion 1",
    );
  let duration = 0;
  const ids = new Set();
  for (const clip of program.clips) {
    const label = text(clip?.id) ? clip.id : "(missing id)";
    if (!text(clip?.id) || !IDENTIFIER.test(clip.id) || ids.has(clip.id))
      throw Error("Invalid PMR clip identifier: " + label);
    if (
      !text(clip.title) ||
      !text(clip.instruction) ||
      !(validMediaPath(clip.url, "mp4") || validMediaPath(clip.url, "webm")) ||
      !validMediaPath(clip.posterUrl, "webp")
    )
      throw Error(
        "Invalid PMR clip text or canonical hashed media path: " + label,
      );
    if (clip.sources !== undefined && (
      !Array.isArray(clip.sources) || !clip.sources.length ||
      clip.sources.some(source => !source ||
        !["video/webm", "video/mp4"].includes(source.mimeType) ||
        !validMediaPath(source.url, source.mimeType === "video/webm" ? "webm" : "mp4") ||
        !Number.isInteger(source.width) || source.width < 1 ||
        !Number.isInteger(source.height) || source.height < 1)))
      throw Error("Invalid PMR media variants: " + label);
    if (clip.manualAdvance !== undefined && typeof clip.manualAdvance !== "boolean")
      throw Error("Invalid PMR manual advance flag: " + label);
    if (clip.narration !== undefined) {
      const n=clip.narration;
      if (!n || n.language!=="en" || n.durationMs!==clip.durationMs ||
          !Array.isArray(n.sources) || !n.sources.length || n.sources.length>2 ||
          n.sources.some(s=>!s || !["audio/ogg; codecs=opus","audio/mpeg"].includes(s.mimeType) ||
            !validMediaPath(s.url,s.mimeType==="audio/mpeg"?"mp3":"opus")) ||
          !Array.isArray(n.speechWindows) || !n.speechWindows.length || n.speechWindows.length>100)
        throw Error("Invalid PMR narration: " + label);
      let previousEnd=0;
      for (const w of n.speechWindows) {
        if (!w || !Number.isFinite(w.start) || !Number.isFinite(w.end) || w.start<previousEnd || w.end<=w.start || w.end>clip.durationMs/1000)
          throw Error("Invalid PMR narration timing: " + label);
        previousEnd=w.end;
      }
    }
    if (
      !Number.isInteger(clip.frames) ||
      clip.frames < 1 ||
      !Number.isInteger(clip.fps) ||
      clip.fps < 1 ||
      clip.fps > 60 ||
      !Number.isFinite(clip.durationMs) ||
      Math.abs(clip.durationMs - (clip.frames / clip.fps) * 1000) > 1
    )
      throw Error("Invalid PMR clip frame timing: " + label);
    if (!Array.isArray(clip.phases) || !clip.phases.length)
      throw Error("Missing PMR phases: " + label);
    ids.add(clip.id);
    let end = 0;
    const phaseIds = new Set();
    for (const phase of clip.phases) {
      if (
        phaseIds.has(phase.id) ||
        !text(phase.id) ||
        !IDENTIFIER.test(phase.id) ||
        !text(phase.instruction)
      )
        throw Error(
          "Invalid PMR phase identifier or authored instruction: " + label,
        );
      if (
        !Number.isInteger(phase.startFrame) ||
        !Number.isInteger(phase.endFrame) ||
        phase.startFrame !== end ||
        phase.endFrame <= end ||
        !Object.hasOwn(PHASES, phase.state)
      )
        throw Error("Invalid PMR phase timeline: " + label);
      phaseIds.add(phase.id);
      end = phase.endFrame;
    }
    if (end !== clip.frames)
      throw Error("Incomplete PMR phase timeline: " + label);
    duration += clip.durationMs;
  }
  if (!Number.isFinite(program.durationMs) || duration !== program.durationMs)
    throw Error("Invalid PMR program duration");
  return program;
}

// Pick once per loaded program. Mobile and desktop share the same frame clock.
export function physicalVideoWidth(width = globalThis.innerWidth, pixelRatio = globalThis.devicePixelRatio) {
  const cssWidth = Number.isFinite(width) && width > 0 ? width : 720;
  const density = Number.isFinite(pixelRatio) && pixelRatio > 0 ? Math.max(1, pixelRatio) : 1;
  return Math.min(720, Math.max(360, Math.ceil(cssWidth * Math.min(2, density))));
}

export function physicalProgressiveVideo(width = globalThis.innerWidth) {
  return !(Number.isFinite(width) && width > 0 && width <= 767);
}

export function selectClipSource(clip, canPlayType, displayWidth = 720) {
  if (!clip.sources) return clip;
  const supported = clip.sources.filter(source => canPlayType(
    source.mimeType === "video/webm" ? 'video/webm; codecs="vp9"' : 'video/mp4; codecs="avc1.42E01E"'
  ));
  const webm = supported.filter(source => source.mimeType === "video/webm");
  const choices = (webm.length ? webm : supported).sort((a,b) => a.width-b.width);
  if (!choices.length) throw Error("No supported PMR video format is available.");
  const chosen = choices.find(source => source.width >= displayWidth) || choices.at(-1);
  return {...clip, ...chosen};
}

export const PROGRAM_SETS = Object.freeze(["complete", "face", "upper-body", "lower-body", "breathing"]);
export function programSetPath(name) {
  return `/content/bret/physical/pmr-${PROGRAM_SETS.includes(name) ? name : "complete"}.json`;
}

export function setupPhysical(
  root,
  {
    fetcher = fetch,
    mediaLoader = null,
    narrationMediaLoader = undefined,
    onBack = null,
    onComplete = null,
    onBeforeNext = () => true,
    preferencesStore = createPhysicalPreferences(),
    readyTimeoutMs = READY_TIMEOUT_MS,
    manifestTimeoutMs = MANIFEST_TIMEOUT_MS,
    timers = {
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      clearTimeout: (id) => globalThis.clearTimeout(id),
    },
  } = {},
) {
  const panel = root.querySelector("[data-pmr]");
  if (!panel)
    throw Error("Physical player template is incomplete: missing [data-pmr]");
  const find = (name) => panel.querySelector(`[data-pmr-${name}]`);
  const names = [
    "status",
    "play",
    "prev",
    "next",
    "seek",
    "select",
    "restart",
    "retry",
    "phase",
    "title",
    "step",
    "instruction",
    "announcement",
    "countdown",
    "time",
    "total",
    "stage",
  ];
  const nodes = Object.fromEntries(names.map((name) => [name, find(name)]));
  const videos = [...panel.querySelectorAll("[data-pmr-video]")];
  const heading = panel.querySelector("h1"),
    choices = find("choices");
  const missing = names.filter((name) => !nodes[name]);
  if (!heading) missing.push("h1");
  if (!choices) missing.push("[data-pmr-choices]");
  if (videos.length !== 2) missing.push("two video elements");
  if (missing.length)
    throw Error(
      "Physical player template is incomplete: " + missing.join(", "),
    );
  const back = find("back"),
    completionTitle = find("completion-title");
  const prefix = document.documentElement.dataset.mountPrefix || "";
  const requestedSet = typeof window !== "undefined" && window.location
    ? new URLSearchParams(window.location.search).get("pmrSet") : "complete";
  const abort = new AbortController();
  // Current720px clips are at most1.7MiB. Phones decode a complete bounded
  // resource rather than competing progressive streams on a variable network.
  const progressive = physicalProgressiveVideo();
  const media = mediaLoader || createPhysicalMediaLoader({ fetcher, progressive,
    ...(progressive ? {} : {maxBytes:3*1024*1024}) });
  const logicalURLs = new Map();
  const completedExerciseIds = new Set();
  let program = null,
    index = 0,
    active = 0,
    generation = 0;
  let loading = false,
    visible = false,
    completed = false,
    disposed = false;
  let pendingTarget = 0,
    pendingPosition = 0,
    lastKnownPosition = 0;
  // Explicit pause intent is independent of load ownership. A disclosure may
  // pause a pending play/auto-play without cancelling the clip being prepared.
  let playRevision = 0,
    playOwner = null;
  let playbackFailed = false;
  let navigationFailed = false,
    manifestRequest = null;
  let requestedSeek = null,
    announcementKey = null;
  let fetchPromise = null,
    pendingReady = null;
  const current = () => videos[active];
  const setText = (node, value) => {
    const label = node === nodes.play ? find("play-label") : null;
    const target = label || node;
    if (target.textContent !== value) target.textContent = value;
    if (node === nodes.play) {
      node.setAttribute("aria-label", value);
      node.setAttribute("data-playing", String(value === "Pause"));
    }
  };
  const status = (value) => setText(nodes.status, value);
  const on = (node, event, listener) =>
    node.addEventListener(event, listener, { signal: abort.signal });
  const musicAudio = find("music-audio"), musicToggle = find("music"), musicVolume = find("music-volume"), musicStatus = find("music-status");
  const voiceAudio=find("voice-audio"), voiceToggle=find("voice"), voiceStatus=find("voice-status");
  const voiceRecovery=find("voice-recovery"),voiceRetry=find("voice-retry"),textContinue=find("text-continue");
  let voiceBlocked = false;
  const soundPreferences=preferencesStore.read();
  const musicTrack=find("music-track");
  const selectMusic=({load=false}={})=>{if(!musicAudio||!musicTrack)return;const option=musicTrack.selectedOptions?.[0];if(option?.dataset.url){musicAudio.src=option.dataset.url;if(load)musicAudio.load();}};
  if(voiceToggle)voiceToggle.checked=soundPreferences.voiceEnabled;
  if(musicToggle)musicToggle.checked=soundPreferences.musicEnabled;
  if(musicVolume)musicVolume.value=String(Math.round(soundPreferences.musicVolume*100));
  if(musicTrack){musicTrack.value=soundPreferences.musicTrack;selectMusic();}
  const saveSound=()=>preferencesStore.write({version:1,voiceEnabled:voiceToggle?.checked??true,musicEnabled:musicToggle?.checked??false,musicVolume:musicVolume?Number(musicVolume.value)/100:.65,musicTrack:musicTrack?.value||"daylight"});
  const narration=voiceAudio ? createNarrationTrack({audio:voiceAudio,standbyAudio:find("voice-next-audio"),document,prefix,
    mediaLoader:narrationMediaLoader===undefined?createPhysicalMediaLoader({fetcher,maxBytes:2*1024*1024,timeoutMs:12000,mediaType:url=>url.endsWith('.opus')?'audio/ogg':'audio/mpeg'}):narrationMediaLoader,
    onError:()=>{if(!visible)return;voiceBlocked=true;pause();if(voiceRecovery)voiceRecovery.hidden=false;if(voiceStatus){voiceStatus.hidden=false;voiceStatus.textContent="Voice instructions could not play. Retry voice or choose to continue with text.";}status("Retry voice instructions or continue with text.");}
  }) : null;
  if(voiceRetry)on(voiceRetry,"click",()=>{voiceBlocked=false;if(voiceRecovery)voiceRecovery.hidden=true;if(voiceToggle)voiceToggle.checked=true;narration?.setEnabled(true);void playCurrent();});
  if(textContinue)on(textContinue,"click",()=>{voiceBlocked=false;if(voiceRecovery)voiceRecovery.hidden=true;if(voiceToggle)voiceToggle.checked=false;narration?.setEnabled(false);saveSound();void playCurrent();});
  if(narration){
    narration.setEnabled(Boolean(voiceToggle?.checked));
    if(voiceToggle)on(voiceToggle,"change",()=>{if(voiceStatus)voiceStatus.hidden=true;narration.setEnabled(voiceToggle.checked);if(visible)preload();saveSound();});
  }
  const AudioContextClass = typeof window !== "undefined" && (window.AudioContext || window.webkitAudioContext);
  const background = musicAudio ? createBackgroundTrack({audio:musicAudio,document,
    contextFactory:AudioContextClass ? ()=>new AudioContextClass() : null,
    isSpeaking:()=>narration?.isSpeaking()||false,
    onError:()=>{if(musicToggle)musicToggle.checked=false;if(musicStatus){musicStatus.hidden=false;musicStatus.textContent="Music is unavailable. The exercise can continue.";}}
  }) : null;
  if(background){
    background.bind(current());
    background.setVolume(soundPreferences.musicVolume);
    // Restored preferences do not unlock WebAudio or start any media on load.
    if(musicToggle?.checked)background.restoreEnabled(true);
    if(musicToggle)on(musicToggle,"change",()=>{if(musicStatus)musicStatus.hidden=true;background.setEnabled(musicToggle.checked);saveSound();});
    if(musicVolume)on(musicVolume,"input",()=>{background.setVolume(Number(musicVolume.value)/100);saveSound();});
    if(musicTrack)on(musicTrack,"change",()=>{background.pause();selectMusic({load:true});background.bind(current());saveSound();});
  }
  const diagnostic = (error) => console.error("BRET Physical:", error.message);
  const cancelled = () =>
    Object.assign(Error("PMR operation superseded"), { name: "AbortError" });

  // Only one load/seek wait may own listeners. Every new operation invalidates
  // its predecessor and immediately removes its listeners and timeout.
  function invalidate() {
    generation++;
    pendingReady?.cancel();
    return generation;
  }
  function pause() {
    playRevision++;
    playOwner = null;
    if(pendingReady?.playback)pendingReady.cancel();
    for (const video of videos) video.pause();
    background?.pause();
    narration?.pause();
    setText(nodes.play, completed ? "Replay practice" : "Continue");
  }
  function controls() {
    const ready = Boolean(program) && !loading;
    const hasFrame =
      Boolean(current().getAttribute("src")) &&
      current().readyState >= 2 &&
      !current().error;
    const endedFrame =
      completed ||
      current().ended ||
      (program &&
        current().currentTime >= program.clips[index].durationMs / 1000);
    nodes.play.disabled =
      !ready || !hasFrame || playbackFailed || (navigationFailed && endedFrame);
    setText(
      nodes.play,
      completed ? "Replay practice" : current().paused ? "Continue" : "Pause",
    );
    nodes.prev.disabled = !ready || index === 0;
    nodes.next.disabled = !ready || index === program.clips.length - 1;
    nodes.seek.disabled = !ready || !hasFrame || playbackFailed;
    nodes.select.disabled = !ready;
    nodes.restart.disabled = !ready;
  }
  function navigationFailureMessage() {
    const canContinue =
      !completed &&
      !current().ended &&
      current().readyState >= 2 &&
      !current().error &&
      !playbackFailed &&
      current().currentTime < program.clips[index].durationMs / 1000;
    return canContinue
      ? "The requested step could not load. Retry, choose another step, or continue this step."
      : "Video could not load. Retry, choose another step, or use the text instructions below.";
  }
  function update() {
    if (!program || loading) return;
    const clip = program.clips[index],
      nativeTime = current().currentTime || 0,
      time =
        requestedSeek ?? (current().error ? lastKnownPosition : nativeTime);
    if (!current().error && !current().seeking && requestedSeek === null)
      lastKnownPosition = nativeTime;
    const phase = phaseAt(clip, time),
      state = PHASES[phase.state];
    panel.style.setProperty("--pmr-accent", state.colour);
    setText(nodes.phase, completed ? "Complete" : state.label);
    setText(nodes.title, completed ? "Session complete" : clip.title);
    const nextAnnouncementKey = completed
      ? "complete"
      : `${index}:${phase.id}:${phase.startFrame}`;
    if (announcementKey !== nextAnnouncementKey) {
      announcementKey = nextAnnouncementKey;
      const secondsRemaining = Math.ceil(phaseRemaining(clip, time));
      setText(
        nodes.announcement,
        completed
          ? "Session complete. Notice how you feel. Stay seated for as long as you need."
          : clip.manualAdvance
            ? `Self-paced rest. No time limit. ${instructionAt(clip, phase)}`
            : `Step ${index + 1} of ${program.clips.length}: ${clip.title}. ${state.label}, ${secondsRemaining} ${secondsRemaining === 1 ? "second" : "seconds"} remaining. ${instructionAt(clip, phase)}`,
      );
    }
    panel.dataset.complete = String(completed);
    panel.dataset.manual = String(Boolean(clip.manualAdvance));
    if (back) back.hidden = !completed;
    if (completionTitle) completionTitle.hidden = !completed;
    setText(
      nodes.step,
      Number.isInteger(clip.areaIndex) && clip.areaIndex > 0 && Number.isInteger(program.areaCount)
        ? `AREA ${String(clip.areaIndex).padStart(2, "0")}/${program.areaCount}`
        : `Step ${index + 1} of ${program.clips.length}`,
    );
    setText(
      nodes.instruction,
      completed
        ? "Notice how you feel. Stay seated for as long as you need."
        : instructionAt(clip, phase),
    );
    setText(
      nodes.countdown,
      completed ? "00:00" : clip.manualAdvance ? "Your pace" : clock(phaseRemaining(clip, time)).padStart(5, "0"),
    );
    nodes.seek.max = String(clip.durationMs / 1000);
    nodes.seek.value = String(time);
    const seekDescription = `${elapsedClock(time)} of ${elapsedClock(clip.durationMs / 1000)} in this step`;
    if (nodes.seek.getAttribute("aria-valuetext") !== seekDescription)
      nodes.seek.setAttribute("aria-valuetext", seekDescription);
    nodes.seek.hidden=Boolean(clip.manualAdvance);
    setText(nodes.time, clip.manualAdvance ? "Self-paced rest" : elapsedClock(time));
    setText(
      nodes.total,
      clip.manualAdvance ? "Choose Next when ready. No time limit." : `${clock(Math.max(0, clip.durationMs / 1000 - time))} remaining in this step`,
    );
    nodes.select.value = String(index);
  }
  // Ping-pong invariant: active always points at the visible accepted frame.
  // The other element preloads only the next clip. logicalURLs stores HTTP
  // identity; video.src holds an owned Blob URL, not that logical identity.
  // The element becomes active only after
  // loading/seeking succeeds, so an error never replaces the current frame.
  function clearVideo(video) {
    if (!video.getAttribute("src") && !logicalURLs.has(video)) return;
    video.pause();
    video.removeAttribute("src");
    logicalURLs.delete(video);
    try {
      video.load();
    } catch {
      /* Keep remaining owned cleanup possible. */
    }
  }
  function dropStandby() {
    clearVideo(videos[1 - active]);
    media.retain([logicalURLs.get(current())].filter(Boolean));
  }
  function preload() {
    const clip = program.clips[index + 1],
      video = videos[1 - active];
    const url = clip ? prefix + clip.url : null;
    narration?.prefetch(clip?.narration||null);
    if (logicalURLs.get(video) !== url) clearVideo(video);
    media.retain([logicalURLs.get(current()), url].filter(Boolean));
    if (!clip) return;
    const token = generation;
    void media
      .load(url)
      .then((resourceURL) => {
        if (disposed || !visible || token !== generation || video === current())
          return;
        if (video.getAttribute("src") !== resourceURL) {
          logicalURLs.set(video, url);
          video.preload = "auto";
          video.src = resourceURL;
          video.poster = prefix + clip.posterUrl;
          video.load();
        }
      })
      .catch(() => {
        // Prefetch errors never interrupt the current clip. go()/Retry retries
        // the logical URL and exposes failure only when that clip is requested.
      });
  }
  function ready(
    video,
    token,
    event = "loadeddata",
    predicate = () => video.readyState >= 2,
    playback = false,
  ) {
    if (video.error) return Promise.reject(Error("The video could not load."));
    if (predicate()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      let timer;
      const events=Array.isArray(event)?event:[event];
      const wait = { playback, cancel: () => finish(cancelled()) };
      function clean() {
        timers.clearTimeout(timer);
        for(const type of events)video.removeEventListener(type, success);
        video.removeEventListener("error", failure);
        if (pendingReady === wait) pendingReady = null;
      }
      function finish(error) {
        clean();
        error ? reject(error) : resolve();
      }
      function success() {
        if (predicate()) finish(token === generation ? null : cancelled());
      }
      function failure() {
        finish(Error("The video could not load."));
      }
      pendingReady = wait;
      for(const type of events)video.addEventListener(type, success);
      video.addEventListener("error", failure);
      timer = timers.setTimeout(failure, readyTimeoutMs);
    });
  }
  async function playCurrent({
    token = generation,
    scroll = false,
    revision = null,
  } = {}) {
    if (revision !== null && revision !== playRevision) return;
    const attempt = ++playRevision;
    playOwner = attempt;
    if(pendingReady?.playback)pendingReady.cancel();
    const video = current();
    try {
      if (scroll && nodes.stage.getBoundingClientRect?.().top < 0)
        nodes.stage.scrollIntoView?.({ block: "start", behavior: "instant" });
      background?.unlock();
      if (voiceBlocked) {status("Retry voice instructions or continue with text.");return;}
      if(!hasPlaybackBuffer(video,video.currentTime||0,program.clips[index].durationMs/1000)){
        status("Getting a short section ready for smooth playback...");
        video.preload="auto";
        await ready(video,token,["loadeddata","progress","canplay","canplaythrough"],()=>hasPlaybackBuffer(video,video.currentTime||0,program.clips[index].durationMs/1000),true);
        if(token!==generation||attempt!==playRevision||!visible||disposed||video!==current())return;
      }
      if (voiceToggle?.checked && program.clips[index].narration && narration?.ready) {
        status("Preparing voice instructions...");
        try { await narration.ready(); }
        catch(error) {
          if(token!==generation||attempt!==playRevision||!visible||disposed)return;
          if(error.name==="AbortError")return;
          voiceBlocked=true;
          if(voiceRecovery)voiceRecovery.hidden=false;
          video.pause();status(error.message+" Retry voice or continue with text.");controls();return;
        }
        if(token!==generation||attempt!==playRevision||!visible||disposed||video!==current())return;
      }
      await video.play();
      if (
        !visible ||
        disposed ||
        token !== generation ||
        attempt !== playRevision ||
        video !== current()
      ) {
        // An old promise must not pause a newer successful play on this same
        // element. Explicit pause has no owner and still wins late completion.
        if (video !== current() || !visible || disposed || playOwner === null)
          video.pause();
        return;
      }
      navigationFailed = false;
      playbackFailed = false;
      pendingTarget = index;
      pendingPosition = video.currentTime || 0;
      nodes.retry.hidden = true;
      controls();
      setText(nodes.play, "Pause");
      status("Playing");
    } catch (error) {
      if (
        !visible ||
        disposed ||
        token !== generation ||
        attempt !== playRevision ||
        video !== current()
      )
        return;
      playOwner = null;
      video.pause();
      setText(nodes.play, "Continue");
      // Only NotAllowedError represents a fresh-gesture/autoplay policy.
      // Decoder/format failures need actual media recovery, not a ready loop.
      if (!video.error && error?.name === "NotAllowedError") {
        nodes.retry.hidden = true;
        status("Video is ready. Press Continue to start playback.");
      } else {
        playbackFailed = true;
        navigationFailed = false;
        pendingTarget = index;
        pendingPosition = requestedSeek ?? lastKnownPosition;
        controls();
        nodes.retry.hidden = false;
        status(COPY.interrupted);
      }
    }
  }
  async function go(
    target,
    play = false,
    { position = 0, forceReload = false, pausedMessage = null } = {},
  ) {
    if (
      !program ||
      !Number.isInteger(target) ||
      target < 0 ||
      target >= program.clips.length ||
      !program.clips[target] ||
      disposed
    )
      return;
    const clip = program.clips[target];
    const previousCompleted = completed,
      previousVideo = current();
    if (!previousVideo.getAttribute("src")) previousVideo.poster = prefix + clip.posterUrl;
    const token = invalidate();
    pendingTarget = target;
    pendingPosition = position;
    loading = true;
    completed = false;
    navigationFailed = false;
    playbackFailed = false;
    pause();
    const autoplayRevision = playRevision;
    controls();
    status("Preparing video...");
    nodes.retry.hidden = true;
    const sameCurrent =
      target === index &&
      !forceReload &&
      current().getAttribute("src") &&
      current().readyState >= 2 &&
      !current().error;
    const video = sameCurrent ? current() : videos[1 - active];
    try {
      const url = prefix + clip.url;
      if (!sameCurrent) {
        if (logicalURLs.get(video) !== url) clearVideo(video);
        media.retain([logicalURLs.get(current()), url].filter(Boolean));
        voiceBlocked=false;if(voiceRecovery)voiceRecovery.hidden=true;
        // Prepare voice in parallel with the bounded mobile video transfer.
        narration?.bind(video,clip.narration||null);
        narration?.setEnabled(Boolean(voiceToggle?.checked));
        const resourceURL = await media.load(url, { seekable: position > 0 || forceReload });
        if (token !== generation || !visible || disposed) return;
        video.preload = "auto";
        if (
          forceReload ||
          video.getAttribute("src") !== resourceURL ||
          video.error
        ) {
          logicalURLs.set(video, url);
          video.src = resourceURL;
          video.poster = prefix + clip.posterUrl;
          video.load();
        }
        await ready(video, token);
        if (token !== generation || !visible || disposed) return;
      }
      video.currentTime = Math.max(
        0,
        Math.min(position, (clip.frames - 1) / clip.fps),
      );
      if (video.seeking)
        await ready(video, token, "seeked", () => !video.seeking);
      if (token !== generation || !visible || disposed) return;
      await ready(video,token,["loadeddata","progress","canplay","canplaythrough"],()=>hasPlaybackBuffer(video,video.currentTime||0,clip.durationMs/1000));
      if (token !== generation || !visible || disposed) return;
      if (!sameCurrent) {
        const demoted = videos[active];
        demoted.hidden = true;
        active = 1 - active;
        video.hidden = false;
        // Detach the old resource before retain() may evict/revoke its URL.
        clearVideo(demoted);
      }
      video.setAttribute("aria-label", clip.title + " demonstration");
      index = target;
      background?.bind(current());
      narration?.bind(current(),clip.narration||null);
      loading = false;
      lastKnownPosition = video.currentTime;
      requestedSeek = null;
      update();
      controls();
      preload();
      const mayAutoplay = play && autoplayRevision === playRevision;
      status(
        pausedMessage ||
          (play && !mayAutoplay
            ? COPY.paused
            : position
              ? "Position restored. Continue when ready."
              : "Ready. Follow the movement at your own pace."),
      );
      if (mayAutoplay) await playCurrent({ token, revision: autoplayRevision });
      else
        setText(
          nodes.play,
          !play && target === 0 && !position ? "Start practice" : "Continue",
        );
    } catch (error) {
      if (token !== generation || !visible || disposed) return;
      diagnostic(error);
      narration?.bind(current(),program.clips[index].narration||null);
      loading = false;
      if (previousCompleted && current() === previousVideo) {
        completed = true;
        update();
      }
      navigationFailed = true;
      nodes.select.value = String(index);
      controls();
      nodes.retry.hidden = false;
      status(navigationFailureMessage());
    }
  }
  async function load() {
    if (program) return program;
    if (!fetchPromise) {
      const request = {
        abort: new AbortController(),
        active: true,
        timer: null,
        reject: null,
        onDispose: null,
      };
      manifestRequest = request;
      const clean = () => {
        if (request.timer !== null) {
          timers.clearTimeout(request.timer);
          request.timer = null;
        }
        if (request.onDispose)
          abort.signal.removeEventListener("abort", request.onDispose);
      };
      const interrupted = new Promise((resolve, reject) => {
        request.reject = reject;
      });
      const cancel = (error) => {
        if (!request.active) return;
        request.active = false;
        request.reject(error);
        request.abort.abort();
        clean();
      };
      request.onDispose = () => cancel(cancelled());
      abort.signal.addEventListener("abort", request.onDispose, { once: true });
      request.timer = timers.setTimeout(
        () => cancel(Error("PMR program request timed out. Please retry.")),
        manifestTimeoutMs,
      );
      const transfer = (async () => {
        const response = await fetcher(
          prefix + programSetPath(requestedSet),
          { cache: "no-cache", signal: request.abort.signal },
        );
        if (!response.ok)
          throw Error("PMR program request failed: HTTP " + response.status);
        if (
          !request.active ||
          disposed ||
          request.abort.signal.aborted ||
          manifestRequest !== request
        )
          throw cancelled();
        const payload = await response.json();
        if (
          !request.active ||
          disposed ||
          request.abort.signal.aborted ||
          manifestRequest !== request
        )
          throw cancelled();
        validateProgram(payload);
        if (payload.clips.some(clip => clip.sources)) {
          // The panel may still be hidden. Use viewport and density, capped at
          // the existing720px tier; fetch only the selected variant.
          const width = physicalVideoWidth();
          payload.clips = payload.clips.map(clip => selectClipSource(clip,
            type => videos[0].canPlayType?.(type) || "", width));
        }
        return payload;
      })();
      fetchPromise = Promise.race([transfer, interrupted])
        .then((candidate) => {
          if (!request.active || disposed || manifestRequest !== request)
            throw cancelled();
          program = candidate;
          const guide = find("guide");
          if (guide) guide.replaceChildren(...program.clips.map(clip => {
            const li = document.createElement("li"), title = document.createElement("h3"), phases = document.createElement("ol");
            title.textContent = clip.title;
            for (const phase of clip.phases) {
              const row = document.createElement("li");
              row.textContent = `${phase.instruction} (${(phase.endFrame-phase.startFrame)/clip.fps} seconds)`;
              phases.append(row);
            }
            li.append(title, phases); return li;
          }));
          const options = program.clips.map((clip, i) => {
            const option = document.createElement("option");
            option.value = String(i);
            option.textContent = `${i + 1}. ${clip.title}`;
            return option;
          });
          nodes.select.replaceChildren(...options);
          return program;
        })
        .catch((error) => {
          request.abort.abort();
          throw error;
        })
        .finally(() => {
          request.active = false;
          clean();
          if (manifestRequest === request) {
            manifestRequest = null;
            fetchPromise = null;
          }
        });
    }
    return fetchPromise;
  }
  on(nodes.play, "click", () => {
    if (nodes.play.disabled) return;
    if (completed) {
      void go(0, true);
      return;
    }
    if (!current().paused) {
      pause();
      if (program) preload();
      status("Paused");
      return;
    }
    void playCurrent({ scroll: true });
  });
  on(nodes.prev, "click", () => {
    void go(index - 1, !current().paused);
  });
  on(nodes.next, "click", () => {
    if (program?.clips[index+1] && onBeforeNext(program.clips[index+1]) === false) { pause(); return; }
    void go(index + 1, !current().paused);
  });
  on(nodes.select, "change", () => {
    // Explicit selection pauses; Prev/Next preserve the prior playing state.
    void go(Number(nodes.select.value), false, {
      pausedMessage: COPY.selected,
    });
  });
  on(nodes.restart, "click", () => {
    void go(0, false, { pausedMessage: COPY.restarted });
  });
  on(nodes.retry, "click", async () => {
    try {
      await load();
      if (visible && !disposed)
        await go(pendingTarget, false, {
          position: pendingPosition,
          forceReload: true,
        });
    } catch (error) {
      if (visible && !disposed) {
        diagnostic(error);
        status("Practice data could not load. Please retry.");
      }
    }
  });
  for (const backButton of [back, find("header-back")].filter(Boolean))
    on(backButton, "click", () => {
      if (onBack) { pause(); onBack(); return; }
      const tab = root.querySelector('[data-bret-tab="breath"]');
      tab?.click();
      tab?.focus({ preventScroll: true });
    });
  on(nodes.seek, "input", () => {
    if (!program || loading || playbackFailed || current().error) return;
    navigationFailed = false;
    nodes.retry.hidden = true;
    // Native pause() may synchronously emit timeupdate and rewrite the slider.
    // Capture its requested value before pausing, rather than reading it later.
    const target = Number(nodes.seek.value);
    pendingTarget = index;
    pendingPosition = target;
    lastKnownPosition = target;
    requestedSeek = target;
    completed = false;
    pause();
    if (target > 0 && media.needsSeekable?.(logicalURLs.get(current()))) {
      void go(index, false, { position: target, forceReload: true });
      return;
    }
    current().currentTime = target;
    // A no-op seek (for example Home at0) need not emit seeked. Do not pin
    // the displayed clock when the native position is already accepted.
    if (
      !current().seeking &&
      Math.abs((current().currentTime || 0) - target) < 1e-6
    )
      requestedSeek = null;
    update();
    controls();
    preload();
    status(COPY.paused);
  });
  on(choices, "toggle", (event) => {
    if (event.target.open) {
      pause();
      status("Paused while choosing a step.");
    }
  });
  const settings = find("settings");
  if (settings)
    on(settings, "toggle", (event) => {
      if (event.target.open) {
        pause();
        status("Paused while changing practice settings.");
      }
    });
  const textGuide = panel.querySelector(".pmr-text-guide");
  if (textGuide)
    on(textGuide, "toggle", (event) => {
      if (event.target.open) {
        pause();
        status("Paused while reading the instructions.");
      }
    });
  for (const video of videos) {
    on(video, "seeked", () => {
      if (video !== current() || video.error || video.seeking || loading)
        return;
      requestedSeek = null;
      lastKnownPosition = video.currentTime || 0;
      pendingTarget = index;
      pendingPosition = lastKnownPosition;
      update();
      controls();
    });
    on(video, "timeupdate", () => {
      if (video === current()) update();
    });
    on(video, "waiting", () => {
      if (video === current() && !video.paused)
        status("Waiting for the video...");
    });
    on(video, "playing", () => {
      if (video === current() && !video.paused && visible && !disposed)
        status("Playing");
    });
    on(video, "error", () => {
      if (video !== current() || loading || disposed) return;
      const position = requestedSeek ?? lastKnownPosition;
      invalidate();
      pause();
      pendingTarget = index;
      pendingPosition = position;
      controls();
      nodes.retry.hidden = false;
      status(COPY.interrupted);
    });
    on(video, "ended", () => {
      if (video !== current() || !visible || disposed) return;
      if (program.clips[index].areaIndex > 0) completedExerciseIds.add(program.clips[index].id);
      if (program.clips[index].manualAdvance) {
        video.currentTime = 0;
        void playCurrent();
        status("Take your time. Choose Next when you are ready.");
        return;
      }
      if (index < program.clips.length - 1) {
        if (onBeforeNext(program.clips[index + 1]) !== false) void go(index + 1, true);
        else pause();
      }
      else {
        const focused = document.activeElement;
        const focusWillHide =
          focused === nodes.seek ||
          [
            panel.querySelector(".pmr-seek"),
            panel.querySelector(".pmr-times"),
          ].some((node) => node?.contains?.(focused));
        completed = true;
        pause();
        update();
        if (focusWillHide) nodes.play.focus({ preventScroll: true });
        status(
          "Take a moment. Notice how you feel. Stay seated for as long as you need.",
        );
        onComplete?.({completedExerciseIds:[...completedExerciseIds]});
      }
    });
  }
  function pauseForBackground() {
    if (!visible || disposed) return;
    invalidate();
    loading = false;
    pause();
    dropStandby();
    controls();
    status("Paused while this tab is hidden. Continue when ready.");
  }
  function restoreVisible() {
    if (document.hidden || !visible || disposed || loading) return;
    if (!program) {
      // Rejoin the shared pending manifest under a fresh token, no autoplay.
      void show({ focus: false });
      return;
    }
    if (navigationFailed) {
      controls();
      nodes.retry.hidden = false;
      status(navigationFailureMessage());
      return;
    }
    if (playbackFailed || current().error) {
      controls();
      nodes.retry.hidden = false;
      status(COPY.interrupted);
      return;
    }
    if (!current().getAttribute("src")) {
      void go(index, false);
      return;
    }
    preload();
    controls();
    status(COPY.paused);
  }
  on(document, "visibilitychange", () => {
    if (document.hidden) pauseForBackground();
    else restoreVisible();
  });
  if (typeof window !== "undefined") {
    on(window, "pagehide", pauseForBackground);
    on(window, "pageshow", restoreVisible);
  }
  function hide() {
    visible = false;
    invalidate();
    loading = false;
    pause();
    narration?.clearPrefetch();
    dropStandby();
    panel.hidden = true;
  }
  async function show({ focus = true } = {}) {
    if (disposed) return;
    const token = invalidate();
    visible = true;
    panel.hidden = false;
    if (focus) heading.focus({ preventScroll: true });
    try {
      await load();
      if (!visible || disposed || token !== generation) return;
      if (navigationFailed) {
        await go(pendingTarget, false, {
          position: pendingPosition,
          forceReload: true,
        });
      } else if (
        current().getAttribute("src") &&
        current().readyState >= 2 &&
        !current().error &&
        !playbackFailed
      ) {
        loading = false;
        update();
        controls();
        status(COPY.paused);
        preload();
      } else if (playbackFailed || current().error) {
        await go(index, false, {
          position:
            pendingTarget === index ? pendingPosition : lastKnownPosition,
          forceReload: true,
        });
      } else await go(index, false);
    } catch (error) {
      if (disposed || !visible || token !== generation) return;
      diagnostic(error);
      status(
        "Practice could not load. Retry or use the text instructions below.",
      );
      nodes.retry.hidden = false;
    }
  }
  function dispose() {
    if (disposed) return;
    hide();
    disposed = true;
    abort.abort();
    for (const video of videos) clearVideo(video);
    media.dispose();
    background?.dispose();
    narration?.dispose();
  }
  function setProgram(candidate) {
    validateProgram(candidate);
    hide();
    manifestRequest?.onDispose?.();
    for (const video of videos) clearVideo(video);
    media.retain([]);
    narration?.bind(null);background?.bind(null);
    const width = physicalVideoWidth();
    program = {...candidate, clips:candidate.clips.map(clip=>selectClipSource(clip,type=>videos[0].canPlayType?.(type)||"",width))};
    index=0;active=0;pendingTarget=0;pendingPosition=0;lastKnownPosition=0;requestedSeek=null;
    completed=false;navigationFailed=false;playbackFailed=false;
    completedExerciseIds.clear();
    announcementKey="";
    videos[0].hidden=false;videos[1].hidden=true;
    videos[0].poster=prefix+program.clips[0].posterUrl;
    videos[0].setAttribute("aria-label",program.clips[0].title+" demonstration");
    voiceBlocked=false;if(voiceRecovery)voiceRecovery.hidden=true;
    update();
    nodes.select.replaceChildren(...program.clips.map((clip,i)=>{const option=document.createElement("option");option.value=String(i);option.textContent=`${i+1}. ${clip.title}`;return option;}));
    const guide=find("guide");
    if(guide)guide.replaceChildren(...program.clips.map(clip=>{const li=document.createElement("li");li.textContent=clip.title+": "+clip.instruction;return li;}));
  }
  async function start({play=false}={}) {
    refreshSoundPreferences();
    await show();
    window.scrollTo?.({top:0,behavior:"instant"});
    if(play && visible && !loading && !navigationFailed && !playbackFailed)await playCurrent();
  }
  async function continueWith({insertClip=null}={}) {
    if(!program||disposed)return;
    if(insertClip){
      const width=physicalVideoWidth();
      const clip=selectClipSource(insertClip,type=>videos[0].canPlayType?.(type)||"",width);
      program={...program,clips:[...program.clips.slice(0,index+1),clip,...program.clips.slice(index+1)],durationMs:program.durationMs+clip.durationMs};
      validateProgram(program);
    }
    visible=true;panel.hidden=false;
    await go(index+1,true);
  }
  function refreshSoundPreferences(){
    const saved=preferencesStore.read();
    if(voiceToggle)voiceToggle.checked=saved.voiceEnabled;
    narration?.setEnabled(saved.voiceEnabled);
    if(musicToggle)musicToggle.checked=saved.musicEnabled;
    background?.restoreEnabled(saved.musicEnabled);
    if(musicVolume)musicVolume.value=String(Math.round(saved.musicVolume*100));
    background?.setVolume(saved.musicVolume);
    if(musicTrack&&musicTrack.value!==saved.musicTrack){musicTrack.value=saved.musicTrack;selectMusic({load:false});}
  }
  return { show, hide, dispose, setProgram, start, continueWith };
}
