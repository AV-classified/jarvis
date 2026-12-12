"""Voice matching: Jarvis reacts only to the enrolled speaker.

You record about 20 seconds once (from the web page). That audio becomes a
"voiceprint": the average of speaker embeddings from a small ResNet34 model
(WeSpeaker, trained on VoxCeleb, 26 MB ONNX, runs on CPU in ~20 ms). Each
utterance is then embedded the same way and compared with cosine similarity;
speech that doesn't sound like you is dropped before speech to text.

No enrollment yet means no filtering, so Jarvis works out of the box.
"""

import json
import os
import time
from pathlib import Path

import numpy as np
from loguru import logger

from pipecat.processors.frameworks.rtvi.frames import RTVIServerMessageFrame

SAMPLE_RATE = 16000
MODEL_REPO = "Wespeaker/wespeaker-voxceleb-resnet34-LM"
MODEL_FILE = "voxceleb_resnet34_LM.onnx"
DATA_DIR = Path.home() / ".jarvis"
VOICEPRINT = DATA_DIR / "voiceprint.json"

MIN_ENROLL_SECS = 8.0
STICKY_SECS = 6.0   # after a match, keep listening to you this long...
STICKY_FLOOR = 0.2  # ...as long as segments clear this lower bar
RESCUE_FLOOR = 0.2  # below the bar but above this: accept if it says the wake word
LEARN_MARGIN = 0.1  # learn from segments this far above the bar (or wake-word rescues)
MIN_LIVE, MAX_LIVE = 3, 30


# ------------------------------------------------------------- features


def _mel_banks(n_mels=80, n_fft=512, sr=SAMPLE_RATE, low=20.0, high=0.0):
    """Kaldi-style triangular mel filters, shape (n_mels, n_fft // 2 + 1)."""
    high = high if high > 0 else sr / 2
    mel = lambda f: 1127.0 * np.log(1.0 + f / 700.0)  # noqa: E731
    mlo, mhi = mel(low), mel(high)
    delta = (mhi - mlo) / (n_mels + 1)
    bins = mel(np.arange(n_fft // 2) * sr / n_fft)
    banks = np.zeros((n_mels, n_fft // 2 + 1), dtype=np.float32)
    for m in range(n_mels):
        left, center, right = mlo + m * delta, mlo + (m + 1) * delta, mlo + (m + 2) * delta
        up = (bins - left) / (center - left)
        down = (right - bins) / (right - center)
        banks[m, : n_fft // 2] = np.maximum(0.0, np.minimum(up, down))
    return banks


_BANKS = _mel_banks()
_WINDOW = ((0.5 - 0.5 * np.cos(2 * np.pi * np.arange(400) / 399)) ** 0.85).astype(np.float32)


def fbank(samples: np.ndarray) -> np.ndarray:
    """80-dim log mel filterbank matching Kaldi's defaults (what WeSpeaker uses).

    samples: float32 audio at 16 kHz in [-1, 1]. Returns (frames, 80), mean-normalized.
    """
    x = samples.astype(np.float32) * 32768.0
    n = 1 + (len(x) - 400) // 160
    if n < 1:
        return np.zeros((0, 80), dtype=np.float32)
    idx = np.arange(400)[None, :] + 160 * np.arange(n)[:, None]
    frames = x[idx]
    frames = frames - frames.mean(axis=1, keepdims=True)
    frames[:, 1:] -= 0.97 * frames[:, :-1].copy()
    frames[:, 0] -= 0.97 * frames[:, 0]
    frames *= _WINDOW
    power = np.abs(np.fft.rfft(frames, n=512)) ** 2
    feats = np.log(np.maximum(power @ _BANKS.T, np.finfo(np.float32).eps))
    return (feats - feats.mean(axis=0, keepdims=True)).astype(np.float32)


# ------------------------------------------------------------- model


class VoiceId:
    def __init__(self, threshold: float = float(os.getenv("VOICE_MATCH_THRESHOLD", "0.35"))):
        self.threshold = threshold
        self._session = None
        self._print = None
        self._live = None  # mean of recent accepted live segments (see learn)
        self._data = None
        self._print_mtime = None

    def _model(self):
        if self._session is None:
            import onnxruntime as ort
            from huggingface_hub import hf_hub_download

            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 2
            path = hf_hub_download(MODEL_REPO, MODEL_FILE)
            self._session = ort.InferenceSession(path, opts, providers=["CPUExecutionProvider"])
        return self._session

    def embed(self, samples: np.ndarray) -> np.ndarray:
        feats = fbank(samples)
        emb = self._model().run(None, {"feats": feats[None]})[0][0]
        return emb / (np.linalg.norm(emb) + 1e-9)

    # -- voiceprint on disk

    def _load(self) -> dict | None:
        try:
            mtime = VOICEPRINT.stat().st_mtime
        except FileNotFoundError:
            self._data = self._print_mtime = None
            return None
        if mtime != self._print_mtime:
            self._data = json.loads(VOICEPRINT.read_text())
            self._print_mtime = mtime
            live = self._data.get("live", [])
            self._live = None
            if len(live) >= MIN_LIVE:
                m = np.mean(np.asarray(live, dtype=np.float32), axis=0)
                self._live = m / (np.linalg.norm(m) + 1e-9)
            self._print = np.asarray(self._data["embedding"], dtype=np.float32)
        return self._data

    def voiceprint(self) -> np.ndarray | None:
        """The enrolled voiceprint, reloaded if the file changed."""
        return self._print if self._load() else None

    def status(self) -> dict:
        if not VOICEPRINT.exists():
            return {"enrolled": False}
        data = json.loads(VOICEPRINT.read_text())
        return {"enrolled": True, "seconds": data.get("seconds"), "created": data.get("created")}

    def enroll(self, samples: np.ndarray) -> dict:
        secs = len(samples) / SAMPLE_RATE
        if secs < MIN_ENROLL_SECS:
            raise ValueError(f"Need at least {MIN_ENROLL_SECS:.0f} seconds of speech, got {secs:.1f}")
        # Keep only the voiced parts so pauses don't dilute the voiceprint.
        samples = _voiced(samples)
        win, hop = 3 * SAMPLE_RATE, int(1.5 * SAMPLE_RATE)
        embs = [self.embed(samples[i : i + win]) for i in range(0, max(1, len(samples) - win + 1), hop)]
        mean = np.mean(embs, axis=0)
        mean /= np.linalg.norm(mean) + 1e-9
        consistency = float(np.mean([e @ mean for e in embs]))
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        VOICEPRINT.write_text(json.dumps({
            "embedding": mean.tolist(),
            "seconds": round(secs, 1),
            "windows": len(embs),
            "consistency": round(consistency, 3),
            "created": time.strftime("%Y-%m-%d %H:%M"),
            "model": MODEL_REPO,
        }))
        logger.info(f"Voiceprint saved: {len(embs)} windows, consistency {consistency:.2f}")
        return {"enrolled": True, "seconds": round(secs, 1), "consistency": round(consistency, 3)}

    def forget(self):
        VOICEPRINT.unlink(missing_ok=True)

    def score(self, samples: np.ndarray) -> tuple[float, np.ndarray] | None:
        """Similarity of this audio to your voice, and its embedding; None if not enrolled.

        Compares against the enrolled voiceprint and, once there are a few, the
        average of recent live segments that were accepted as you. The live one
        matters: enrollment audio skips the WebRTC codec and server resampling
        that live audio goes through, so live speech scored lower than it should.
        """
        if self._load() is None:
            return None
        emb = self.embed(samples)
        score = float(emb @ self._print)
        if self._live is not None:
            score = max(score, float(emb @ self._live))
        return score, emb

    def learn(self, emb: np.ndarray):
        """Remember an accepted live segment of your voice (keeps the last MAX_LIVE)."""
        data = self._load()
        if data is None:
            return
        live = data.get("live", [])[-(MAX_LIVE - 1):] + [np.round(emb, 5).tolist()]
        data["live"] = live
        VOICEPRINT.write_text(json.dumps(data))
        logger.debug(f"Voice ID learned a live sample ({len(live)} stored)")

    def threshold_for(self, secs: float) -> float:
        # Short clips give noisier embeddings, so be a little more forgiving.
        return self.threshold - (0.15 if secs < 1.2 else 0.0)


def _voiced(samples: np.ndarray) -> np.ndarray:
    """Drop quiet 30 ms frames (pauses between sentences)."""
    frame = 480
    n = len(samples) // frame
    if n == 0:
        return samples
    frames = samples[: n * frame].reshape(n, frame)
    rms = np.sqrt((frames**2).mean(axis=1))
    keep = rms > max(0.01, np.percentile(rms, 30) * 1.5)
    voiced = frames[keep].reshape(-1)
    return voiced if len(voiced) > 3 * SAMPLE_RATE else samples


voice_id = VoiceId()


def voice_matched(stt_cls, wake: "re.Pattern"):
    """Wrap a segmented STT service so speech that isn't the enrolled voice is dropped.

    A segment passes if it clears the bar (a lower one for a few seconds after
    you were recognised). A borderline segment is still transcribed, and passes
    if it contains the wake word: a TV rarely says "Jarvis". Clear passes and
    rescues are learned, so matching adapts to your live microphone.
    """

    class VoiceMatched(stt_cls):
        async def _tell_ui(self, score: float):
            await self.push_frame(
                RTVIServerMessageFrame(data={"type": "jarvis.voice", "ignored": True, "score": round(score, 2)})
            )

        async def run_stt(self, audio: bytes):
            import asyncio

            samples = np.frombuffer(audio, dtype=np.int16).astype(np.float32) / 32768.0
            rate = self.segment_sample_rate  # raw 16-bit PCM at this rate
            if rate != SAMPLE_RATE:
                from scipy.signal import resample_poly

                samples = resample_poly(samples, SAMPLE_RATE, rate).astype(np.float32)
            secs = len(samples) / SAMPLE_RATE
            result = await asyncio.to_thread(voice_id.score, samples) if secs >= 0.4 else None
            if result is None:
                async for frame in super().run_stt(audio):
                    yield frame
                return

            score, emb = result
            now = time.monotonic()
            following = now - getattr(self, "_last_match", 0.0) < STICKY_SECS
            need = STICKY_FLOOR if following else voice_id.threshold_for(secs)
            if score >= need:
                self._last_match = now
                logger.debug(f"Voice match {score:.2f} >= {need:.2f} ({secs:.1f}s)")
                if score >= voice_id.threshold + LEARN_MARGIN and secs >= 1.5:
                    await asyncio.to_thread(voice_id.learn, emb)
                async for frame in super().run_stt(audio):
                    yield frame
                return

            if score < RESCUE_FLOOR:
                logger.debug(f"Voice match {score:.2f} < {need:.2f} ({secs:.1f}s): not you, ignored")
                if secs >= 1.5:
                    await self._tell_ui(score)
                return

            # Borderline: transcribe, keep it only if it calls Jarvis.
            frames = [f async for f in super().run_stt(audio)]
            said = " ".join(getattr(f, "text", "") for f in frames)
            if wake.search(said):
                self._last_match = now
                logger.debug(f"Voice match {score:.2f} borderline, rescued by wake word: [{said.strip()}]")
                if secs >= 1.5:
                    await asyncio.to_thread(voice_id.learn, emb)
                for f in frames:
                    yield f
            else:
                logger.debug(f"Voice match {score:.2f} < {need:.2f} ({secs:.1f}s), no wake word: ignored [{said.strip()}]")
                if secs >= 1.5:
                    await self._tell_ui(score)

    VoiceMatched.__name__ = f"VoiceMatched{stt_cls.__name__}"
    return VoiceMatched
