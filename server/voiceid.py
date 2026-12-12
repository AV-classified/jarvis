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

SAMPLE_RATE = 16000
MODEL_REPO = "Wespeaker/wespeaker-voxceleb-resnet34-LM"
MODEL_FILE = "voxceleb_resnet34_LM.onnx"
DATA_DIR = Path.home() / ".jarvis"
VOICEPRINT = DATA_DIR / "voiceprint.json"

MIN_ENROLL_SECS = 8.0
STICKY_SECS = 6.0   # after a match, keep listening to you this long...
STICKY_FLOOR = 0.2  # ...as long as segments clear this lower bar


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
    def __init__(self, threshold: float = float(os.getenv("VOICE_MATCH_THRESHOLD", "0.4"))):
        self.threshold = threshold
        self._session = None
        self._print = None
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

    def voiceprint(self) -> np.ndarray | None:
        """The enrolled voiceprint, reloaded if the file changed."""
        try:
            mtime = VOICEPRINT.stat().st_mtime
        except FileNotFoundError:
            self._print = self._print_mtime = None
            return None
        if mtime != self._print_mtime:
            data = json.loads(VOICEPRINT.read_text())
            self._print = np.asarray(data["embedding"], dtype=np.float32)
            self._print_mtime = mtime
        return self._print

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

    def score(self, samples: np.ndarray) -> float | None:
        """Similarity of this audio to the voiceprint, or None if not enrolled."""
        vp = self.voiceprint()
        if vp is None:
            return None
        return float(self.embed(samples) @ vp)

    def threshold_for(self, secs: float) -> float:
        # Short clips give noisier embeddings, so be a little more forgiving.
        return self.threshold - (0.2 if secs < 1.2 else 0.0)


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


def voice_matched(stt_cls):
    """Wrap a segmented STT service so speech that isn't the enrolled voice is dropped."""

    class VoiceMatched(stt_cls):
        async def run_stt(self, audio: bytes):
            import asyncio

            samples = np.frombuffer(audio, dtype=np.int16).astype(np.float32) / 32768.0
            rate = self.segment_sample_rate  # raw 16-bit PCM at this rate
            if rate != SAMPLE_RATE:
                from scipy.signal import resample_poly

                samples = resample_poly(samples, SAMPLE_RATE, rate).astype(np.float32)
            secs = len(samples) / SAMPLE_RATE
            if secs >= 0.4:
                score = await asyncio.to_thread(voice_id.score, samples)
                if score is not None:
                    # A long question arrives as several short segments, and a
                    # 2 s piece of your voice can score low on its own. Once one
                    # segment clearly matched, the rest of what you're saying
                    # only has to clear a lower bar.
                    now = time.monotonic()
                    following = now - getattr(self, "_last_match", 0.0) < STICKY_SECS
                    need = STICKY_FLOOR if following else voice_id.threshold_for(secs)
                    if score < need:
                        logger.debug(f"Voice match {score:.2f} < {need:.2f} ({secs:.1f}s): not you, ignored")
                        return
                    self._last_match = now
                    logger.debug(f"Voice match {score:.2f} >= {need:.2f} ({secs:.1f}s)")
            async for frame in super().run_stt(audio):
                yield frame

    VoiceMatched.__name__ = f"VoiceMatched{stt_cls.__name__}"
    return VoiceMatched
