import { JarvisLink, LevelMeter } from "./rtc.js";
import { Hud } from "./hud.js";
import { setupVoicePanel } from "./voice.js";

const $ = (id) => document.getElementById(id);
const hud = new Hud($("hud"));
const audioEl = $("bot-audio");

// What the UI shows, derived from connection + session + who is talking.
// botAudible comes from the audio actually playing, so visuals track the voice
// itself rather than server events, which arrive ahead of the sound.
const ui = { connected: false, awake: false, userTalking: false, botTalking: false, botAudible: false, searching: false, thinking: false };

function render() {
  let state = "offline";
  let label = "Offline";
  if (ui.connected) {
    if (ui.botAudible) [state, label] = ["speaking", "Speaking"];
    else if (ui.searching) [state, label] = ["thinking", "Searching the web"];
    else if (ui.thinking) [state, label] = ["thinking", "Thinking"];
    else if (ui.userTalking && ui.awake) [state, label] = ["user", "Listening"];
    else if (ui.awake) [state, label] = ["listening", "Listening"];
    else [state, label] = ["asleep", "Standing by"];
  } else if (link && link.state === "connecting") {
    [state, label] = ["connecting", "Connecting"];
  }
  hud.setState(state);
  $("status").textContent = label;
  $("dot").classList.toggle("on", ui.connected);
  $("hint").textContent = ui.flash && ui.connected
    ? ui.flash
    : !ui.connected
    ? "Tap to bring Jarvis online"
    : ui.awake
      ? 'Talk freely. Say "that\'s all" to end the conversation'
      : 'Say "Hey Jarvis" to begin a conversation';
}

// Soft chime when a conversation opens or closes.
let audioCtx;
function chime(up) {
  audioCtx ??= new AudioContext();
  const now = audioCtx.currentTime;
  const notes = up ? [660, 990] : [880, 520];
  notes.forEach((freq, i) => {
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, now + i * 0.09);
    gain.gain.linearRampToValueAtTime(0.08, now + i * 0.09 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + 0.35);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(now + i * 0.09);
    osc.stop(now + i * 0.09 + 0.4);
  });
}

let clearUserTimer, clearBotTimer;
function showUser(text) {
  $("user-line").textContent = text;
  clearTimeout(clearUserTimer);
  clearUserTimer = setTimeout(() => ($("user-line").textContent = ""), 8000);
}
function showBot(text, append) {
  const el = $("bot-line");
  el.textContent = append && el.textContent ? `${el.textContent} ${text}` : text;
  clearTimeout(clearBotTimer);
  clearBotTimer = setTimeout(() => (el.textContent = ""), 10000);
}

// A short-lived message in the footer, then back to the usual hint.
let hintTimer;
function flashHint(text) {
  clearTimeout(hintTimer);
  ui.flash = text;
  render();
  hintTimer = setTimeout(() => { ui.flash = ""; render(); }, 3500);
}

// Web research: "Searching" while it runs, then the sources it used.
let hideSourcesTimer;
function showResearch(d) {
  ui.searching = d.status === "searching";
  if (d.status !== "done") return;
  const list = $("sources-list");
  list.replaceChildren();
  for (const src of d.sources || []) {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = src.url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = src.title;
    const host = document.createElement("span");
    host.className = "host";
    try { host.textContent = src.source || new URL(src.url).hostname.replace(/^www\./, ""); } catch {}
    a.append(host);
    li.append(a);
    list.append(li);
  }
  $("sources-label").textContent = d.query ? `Sources: ${d.query}` : "Sources";
  $("sources").hidden = !(d.sources || []).length;
  clearTimeout(hideSourcesTimer);
  hideSourcesTimer = setTimeout(() => ($("sources").hidden = true), 60000);
}

let link = null;
let botLineFresh = true;
let micMeter = null;
let botMeter = null;

const DEBUG = location.hash === "#debug";
if (DEBUG) Object.assign(window, { jarvisHud: hud, jarvisUi: ui });

function handleRtvi(msg) {
  if (DEBUG) console.log("rtvi", JSON.stringify(msg));
  const d = msg.data || {};
  switch (msg.type) {
    case "server-message":
      if (d.type === "jarvis.research") showResearch(d);
      if (d.type === "jarvis.voice" && d.ignored) flashHint("Heard a voice that didn't sound like you, so I ignored it");
      if (d.type === "jarvis.session") {
        if (d.awake !== ui.awake) chime(d.awake);
        ui.awake = d.awake;
        if (!ui.awake) ui.thinking = false;
      }
      break;
    case "user-started-speaking":
      ui.userTalking = true;
      break;
    case "user-stopped-speaking":
      ui.userTalking = false;
      botLineFresh = true; // the next reply starts a fresh caption
      if (ui.awake) ui.thinking = true;
      break;
    case "bot-started-speaking":
      ui.botTalking = true; // thinking ends when the sound actually starts
      break;
    case "bot-stopped-speaking":
      ui.botTalking = false;
      break;
    case "user-transcription":
      if (d.final) showUser(d.text);
      break;
    case "bot-output": {
      // Each sentence arrives twice (about to be spoken, then spoken): show it once.
      const isSentence = !d.output_type || d.output_type === "sentence";
      const firstSighting = d.spoken_status ? d.spoken_status === "new" : !d.spoken;
      if (isSentence && firstSighting) {
        showBot(d.text, !botLineFresh);
        botLineFresh = false;
      }
      break;
    }
    case "error":
      console.error("Jarvis error", d);
      break;
  }
  render();
}

// Feed the HUD with whoever is talking, straight from the audio.
let lastBotSound = 0;
function meterLoop() {
  if (!link) return;
  const now = performance.now();
  const botLevel = botMeter ? botMeter.level() : 0;
  if (botLevel > 0.03) lastBotSound = now;
  const audible = now - lastBotSound < 350; // bridge the gaps between words
  if (audible !== ui.botAudible) {
    ui.botAudible = audible;
    if (audible) ui.thinking = ui.searching = false;
    render();
  }
  if (audible) {
    hud.setLevel(botLevel);
    hud.setBands(botMeter.bands(Hud.bandCount));
  } else if (micMeter && link.micEnabled) {
    const gain = ui.awake ? 1 : 0.3;
    hud.setLevel(micMeter.level() * gain);
    hud.setBands(micMeter.bands(Hud.bandCount).map((v) => v * gain));
  } else {
    hud.setLevel(0);
    hud.setBands(null);
  }
  requestAnimationFrame(meterLoop);
}

function resetUi() {
  Object.assign(ui, { connected: false, awake: false, userTalking: false, botTalking: false, botAudible: false, searching: false, thinking: false });
  micMeter?.stop();
  botMeter?.stop();
  micMeter = botMeter = null;
  link = null;
  $("power").hidden = false;
  $("mute").hidden = true;
  $("stop").hidden = true;
  $("mute").textContent = "Mute mic";
  $("mute").classList.remove("active");
  hud.setLevel(0);
  hud.setBands(null);
  render();
}

async function start() {
  $("power").hidden = true;
  audioCtx ??= new AudioContext(); // unlock audio on this user gesture
  await audioCtx.resume();
  link = new JarvisLink({ endpoint: "/api/offer" });
  link.addEventListener("state", (e) => {
    ui.connected = e.detail === "ready";
    if (e.detail === "disconnected") resetUi();
    render();
  });
  link.addEventListener("rtvi", (e) => handleRtvi(e.detail));
  link.addEventListener("track", (e) => {
    audioEl.srcObject = e.detail;
    audioEl.play().catch(() => {});
    botMeter = new LevelMeter(audioCtx, e.detail);
  });
  render();
  try {
    await link.connect();
    micMeter = new LevelMeter(audioCtx, link.micStream);
    meterLoop();
    $("mute").hidden = false;
    $("stop").hidden = false;
  } catch (err) {
    console.error(err);
    link?.disconnect();
    resetUi();
    $("status").textContent = "Could not connect";
  }
}

$("power").addEventListener("click", start);
$("stop").addEventListener("click", () => link?.disconnect());
$("mute").addEventListener("click", () => {
  const nowEnabled = !link.micEnabled;
  link.setMicEnabled(nowEnabled);
  $("mute").textContent = nowEnabled ? "Mute mic" : "Unmute mic";
  $("mute").classList.toggle("active", !nowEnabled);
});

render();

// While recording a voiceprint, mute the live mic so Jarvis doesn't answer the reading.
let micWasOn = false;
setupVoicePanel({
  beforeRecord: () => {
    micWasOn = !!link?.micEnabled;
    if (micWasOn) link.setMicEnabled(false);
  },
  afterRecord: () => {
    if (micWasOn && link) link.setMicEnabled(true);
  },
});
