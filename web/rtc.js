// Minimal, dependency-free client for Pipecat's SmallWebRTC transport.
// Speaks the RTVI protocol over a WebRTC data channel. No third-party CDN or
// telemetry, so it works fully offline on the local network.

const RTVI_VERSION = "2.4.0";

export class JarvisLink extends EventTarget {
  constructor({ endpoint = "/api/offer" } = {}) {
    super();
    this.endpoint = endpoint;
    this.pc = null;
    this.dc = null;
    this.micStream = null;
    this.remoteStream = null;
    this.state = "disconnected";
    this._ping = null;
  }

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  #setState(state) {
    this.state = state;
    this.#emit("state", state);
  }

  async connect() {
    this.#setState("connecting");
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });

    const pc = new RTCPeerConnection({ iceServers: [] });
    this.pc = pc;

    // Transceiver order matters to the server: audio is index 0.
    pc.addTransceiver(this.micStream.getAudioTracks()[0], { direction: "sendrecv" });

    pc.ontrack = (ev) => {
      if (ev.track.kind === "audio") {
        this.remoteStream = ev.streams[0] || new MediaStream([ev.track]);
        this.#emit("track", this.remoteStream);
      }
    };
    pc.onconnectionstatechange = () => {
      if (["failed", "closed", "disconnected"].includes(pc.connectionState)) this.disconnect();
    };

    const dc = pc.createDataChannel("chat", { ordered: true });
    this.dc = dc;
    dc.onopen = () => {
      this._ping = setInterval(() => dc.readyState === "open" && dc.send(`ping: ${Date.now()}`), 1000);
      this.send("client-ready", { version: RTVI_VERSION, about: { library: "jarvis-web", library_version: "0.1.0" } });
      this.#setState("ready");
    };
    dc.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.label === "rtvi-ai") this.#emit("rtvi", msg);
      else if (msg.type === "signalling" && msg.message?.type === "peerLeft") this.disconnect();
    };

    await pc.setLocalDescription(await pc.createOffer());
    await this.#iceGatheringComplete(pc);

    const res = await fetch(this.endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sdp: pc.localDescription.sdp, type: pc.localDescription.type }),
    });
    if (!res.ok) throw new Error(`Offer failed: ${res.status}`);
    const answer = await res.json();
    await pc.setRemoteDescription({ sdp: answer.sdp, type: answer.type });
  }

  #iceGatheringComplete(pc) {
    if (pc.iceGatheringState === "complete") return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        if (pc.iceGatheringState === "complete") {
          pc.removeEventListener("icegatheringstatechange", done);
          resolve();
        }
      };
      pc.addEventListener("icegatheringstatechange", done);
      setTimeout(resolve, 2000); // host candidates are enough on a local network
    });
  }

  send(type, data) {
    if (this.dc?.readyState !== "open") return;
    this.dc.send(JSON.stringify({ label: "rtvi-ai", type, id: crypto.randomUUID().slice(0, 8), data }));
  }

  setMicEnabled(enabled) {
    this.micStream?.getAudioTracks().forEach((t) => (t.enabled = enabled));
  }

  get micEnabled() {
    return this.micStream?.getAudioTracks().some((t) => t.enabled) ?? false;
  }

  disconnect() {
    if (this.state === "disconnected") return;
    clearInterval(this._ping);
    try { this.send("disconnect-bot"); } catch {}
    this.dc?.close();
    this.pc?.close();
    this.micStream?.getTracks().forEach((t) => t.stop());
    this.pc = this.dc = this.micStream = this.remoteStream = null;
    this.#setState("disconnected");
  }
}

// Live audio level (0..1) of a MediaStream, via WebAudio.
export class LevelMeter {
  constructor(audioCtx, stream) {
    this.analyser = audioCtx.createAnalyser();
    this.analyser.fftSize = 512;
    this.source = audioCtx.createMediaStreamSource(stream);
    this.source.connect(this.analyser);
    this.analyser.smoothingTimeConstant = 0.55;
    this.buf = new Float32Array(this.analyser.fftSize);
    this.freq = new Uint8Array(this.analyser.frequencyBinCount);
  }

  // Loudness in n bands across the speech range (about 90 Hz to 4.5 kHz), 0..1.
  bands(n) {
    this.analyser.getByteFrequencyData(this.freq);
    const lo = 1, hi = 48, out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(lo + ((hi - lo) * i) / n), b = Math.max(a + 1, Math.floor(lo + ((hi - lo) * (i + 1)) / n));
      let m = 0;
      for (let k = a; k < b; k++) m = Math.max(m, this.freq[k]);
      out[i] = Math.max(0, (m - 60) / 170);
    }
    return out;
  }

  level() {
    this.analyser.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const v of this.buf) sum += v * v;
    return Math.min(1, Math.sqrt(sum / this.buf.length) * 4);
  }

  stop() {
    this.source.disconnect();
  }
}
