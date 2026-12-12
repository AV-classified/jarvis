import { JarvisLink, LevelMeter } from "./rtc.js";
import { Face } from "./face.js";

const $ = (id) => document.getElementById(id);
const face = new Face($("face"));
const audioEl = $("bot-audio");

// What the UI shows, derived from connection + session + who is talking.
const ui = { connected: false, awake: false, userTalking: false, botTalking: false, thinking: false };

function render() {
  let state = "offline";
  let label = "Offline";
  if (ui.connected) {
    if (ui.botTalking) [state, label] = ["speaking", "Speaking"];
    else if (ui.thinking) [state, label] = ["thinking", "Thinking"];
    else if (ui.userTalking && ui.awake) [state, label] = ["user", "Listening"];
    else if (ui.awake) [state, label] = ["listening", "Listening"];
    else [state, label] = ["asleep", "Standing by"];
  } else if (link && link.state === "connecting") {
    [state, label] = ["connecting", "Connecting"];
  }
  face.setState(state);
  $("status").textContent = label;
  $("dot").classList.toggle("on", ui.connected);
  $("hint").textContent = !ui.connected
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

let link = null;
let botLineFresh = true;
let micMeter = null;
let botMeter = null;

const DEBUG = location.hash === "#debug";
if (DEBUG) window.jarvisFace = face;

function handleRtvi(msg) {
  if (DEBUG) console.log("rtvi", JSON.stringify(msg));
  const d = msg.data || {};
  switch (msg.type) {
    case "server-message":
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
      ui.botTalking = true;
      ui.thinking = false;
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

// Feed the face with whoever is talking.
function meterLoop() {
  if (!link) return;
  if (ui.botTalking && botMeter) face.setLevel(botMeter.level());
  else if (micMeter && link.micEnabled) face.setLevel(micMeter.level() * (ui.awake ? 1 : 0.3));
  else face.setLevel(0);
  requestAnimationFrame(meterLoop);
}

function resetUi() {
  Object.assign(ui, { connected: false, awake: false, userTalking: false, botTalking: false, thinking: false });
  micMeter?.stop();
  botMeter?.stop();
  micMeter = botMeter = null;
  link = null;
  $("power").hidden = false;
  $("mute").hidden = true;
  $("stop").hidden = true;
  $("mute").textContent = "Mute mic";
  $("mute").classList.remove("active");
  face.setLevel(0);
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
