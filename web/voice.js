// Voice matching setup: record the user reading for ~20 s and send it to the
// server, which builds a voiceprint. After that Jarvis ignores other voices.

const RECORD_SECS = 20;
const RATE = 16000;

const $ = (id) => document.getElementById(id);

function wavFrom(chunks) {
  const len = chunks.reduce((n, c) => n + c.length, 0);
  const buf = new ArrayBuffer(44 + len * 2);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + len * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, len * 2, true);
  let o = 44;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++, o += 2) v.setInt16(o, Math.max(-1, Math.min(1, c[i])) * 0x7fff, true);
  }
  return new Blob([buf], { type: "audio/wav" });
}

async function refreshStatus() {
  try {
    const s = await (await fetch("/api/voice")).json();
    $("voice-status").textContent = s.enrolled
      ? `On. Jarvis only responds to your voice (trained ${s.created}).`
      : "Off. Jarvis responds to any voice it hears.";
    $("voice-forget").hidden = !s.enrolled;
    $("voice-chip").classList.toggle("on", !!s.enrolled);
    $("voice-chip").textContent = s.enrolled ? "Voice ID on" : "Voice ID";
  } catch {
    $("voice-status").textContent = "Could not reach Jarvis.";
  }
}

async function record({ beforeRecord, afterRecord }) {
  const btn = $("voice-record");
  btn.disabled = true;
  $("voice-forget").disabled = true;
  beforeRecord?.();
  let stream, ctx;
  try {
    // Same processing as the live mic, so the voiceprint matches what Jarvis hears.
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    ctx = new AudioContext({ sampleRate: RATE });
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    const chunks = [];
    let peak = 0;
    proc.onaudioprocess = (e) => {
      const d = e.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(d));
      for (let i = 0; i < d.length; i += 64) peak = Math.max(peak, Math.abs(d[i]));
    };
    src.connect(proc);
    proc.connect(ctx.destination);

    const start = performance.now();
    await new Promise((resolve) => {
      const tick = () => {
        const left = RECORD_SECS - (performance.now() - start) / 1000;
        $("voice-meter").style.width = `${Math.min(100, peak * 140)}%`;
        peak *= 0.85;
        if (left <= 0) return resolve();
        btn.textContent = `Recording… ${Math.ceil(left)}s`;
        requestAnimationFrame(tick);
      };
      tick();
    });
    src.disconnect();
    proc.disconnect();

    btn.textContent = "Saving…";
    const res = await fetch("/api/voice/enroll", { method: "POST", body: wavFrom(chunks) });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || res.statusText);
    $("voice-result").textContent = "Done. Jarvis now knows your voice.";
  } catch (err) {
    console.error(err);
    $("voice-result").textContent = `Could not save your voice: ${err.message}`;
  } finally {
    stream?.getTracks().forEach((t) => t.stop());
    ctx?.close();
    $("voice-meter").style.width = "0%";
    btn.textContent = "Record again";
    btn.disabled = false;
    $("voice-forget").disabled = false;
    afterRecord?.();
    refreshStatus();
  }
}

export function setupVoicePanel(hooks = {}) {
  const panel = $("voice-panel");
  $("voice-chip").addEventListener("click", () => {
    $("voice-result").textContent = "";
    panel.hidden = false;
    refreshStatus();
  });
  $("voice-close").addEventListener("click", () => (panel.hidden = true));
  $("voice-record").addEventListener("click", () => record(hooks));
  $("voice-forget").addEventListener("click", async () => {
    await fetch("/api/voice", { method: "DELETE" });
    $("voice-result").textContent = "Voiceprint deleted. Jarvis responds to any voice again.";
    refreshStatus();
  });
  refreshStatus();
}
