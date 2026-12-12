"""Jarvis voice server.

Run:  uv run server/bot.py          then open http://localhost:7860
      uv run server/bot.py --host 0.0.0.0   to reach it from other devices

Pipeline: browser mic (WebRTC) -> Silero VAD -> speech to text -> wake word
session gate -> chat model -> Kokoro voice -> browser speaker. Turn ends are
detected by Pipecat's Smart Turn model; you can interrupt Jarvis at any time.
"""

import re
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from loguru import logger

from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams
from pipecat.frames.frames import TTSSpeakFrame
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineWorker, ProcessorUnusablePolicy
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (
    LLMContextAggregatorPair,
    LLMUserAggregatorParams,
)
from pipecat.processors.frameworks.rtvi.frames import RTVIServerMessageFrame
from pipecat.runner.run import app
from pipecat.runner.types import RunnerArguments, SmallWebRTCRunnerArguments
from pipecat.transcriptions.language import Language
from pipecat.transports.base_transport import TransportParams
from pipecat.transports.smallwebrtc.transport import SmallWebRTCTransport
from pipecat.turns.user_turn_strategies import UserTurnStrategies
from pipecat.workers.runner import WorkerRunner

from config import config
from persona import GREETING, system_prompt
from voice_tuning import EchoGuard, TranscriptFilter, use_quick_start
from research import Researcher
from voiceid import voice_id, voice_matched
from wake import GOODBYE_PATTERN, JarvisSession

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
WAKE = re.compile(r"\b(" + "|".join(map(re.escape, config.wake_phrases)) + r")\b", re.IGNORECASE)


# ---------------------------------------------------------------- services


def make_stt():
    if config.stt_provider == "mlx":
        from pipecat.services.whisper.stt import MLXModel, WhisperSTTServiceMLX

        # Quantized turbo model: fast and light enough for a 16 GB M1 Pro.
        return voice_matched(WhisperSTTServiceMLX, WAKE)(
            settings=WhisperSTTServiceMLX.Settings(
                model=MLXModel.LARGE_V3_TURBO_Q4.value,
                language=Language.EN,
                no_speech_prob=0.4,  # stricter than 0.6: drop segments that are likely not speech
            )
        )

    from pipecat.services.whisper.stt import Model, WhisperSTTService

    return voice_matched(WhisperSTTService, WAKE)(
        settings=WhisperSTTService.Settings(model=Model.DISTIL_MEDIUM_EN.value, language=Language.EN)
    )


def make_llm():
    if config.llm_provider == "anthropic":
        from pipecat.services.anthropic.llm import AnthropicLLMService

        return AnthropicLLMService(
            api_key=config.anthropic_api_key,
            settings=AnthropicLLMService.Settings(
                model=config.anthropic_model,
                system_instruction=system_prompt(),
            ),
        )

    from pipecat.services.openai.llm import OpenAILLMService

    return OpenAILLMService(
        api_key="local",  # local servers ignore the key
        base_url=config.llm_base_url,
        settings=OpenAILLMService.Settings(
            model=config.llm_model,
            system_instruction=system_prompt(),
        ),
    )


def make_tts():
    from pipecat.services.kokoro.tts import KokoroTTSService

    tts = KokoroTTSService(
        settings=KokoroTTSService.Settings(
            voice=config.tts_voice,
            language=Language.EN_GB if config.tts_voice.startswith("b") else Language.EN_US,
            speed=config.tts_speed,
        )
    )
    return use_quick_start(tts)


# ---------------------------------------------------------------- bot


async def run_bot(transport: SmallWebRTCTransport, runner_args: RunnerArguments):
    session = JarvisSession(phrases=config.wake_phrases, timeout=config.session_timeout_secs)
    # Short replies that are worth keeping even though they look like noise.
    keep = re.compile(
        "|".join([*map(re.escape, config.wake_phrases), GOODBYE_PATTERN.pattern,
                  r"^(yes|no|yeah|yep|nope|sure|stop|please)\b"]),
        re.IGNORECASE,
    )

    context = LLMContext()
    user_aggregator, assistant_aggregator = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(
            user_turn_strategies=UserTurnStrategies(start=[session]),
            vad_analyzer=SileroVADAnalyzer(
                params=VADParams(
                    confidence=config.vad_confidence,
                    min_volume=config.vad_min_volume,
                    start_secs=config.vad_start_secs,
                    stop_secs=0.35,  # don't split a question at every short pause
                )
            ),
            user_mute_strategies=[EchoGuard()],
        ),
    )

    pipeline = Pipeline(
        [
            transport.input(),
            make_stt(),
            TranscriptFilter(keep=keep),
            user_aggregator,
            Researcher(llm_base_url=config.llm_base_url, llm_model=config.llm_model),
            make_llm(),
            make_tts(),
            transport.output(),
            assistant_aggregator,
        ]
    )

    worker = PipelineWorker(
        pipeline,
        idle_timeout_secs=runner_args.pipeline_idle_timeout_secs,
        processor_unusable_policy=ProcessorUnusablePolicy.END,
    )
    runner = WorkerRunner(handle_sigint=runner_args.handle_sigint)
    await runner.add_workers(worker)

    async def send_state(awake: bool):
        """Tell the UI whether a conversation session is open."""
        await worker.queue_frames(
            [RTVIServerMessageFrame(data={"type": "jarvis.session", "awake": awake})]
        )

    @session.event_handler("on_wake_phrase_detected")
    async def on_wake(_strategy, phrase):
        logger.info(f"Session opened by {phrase!r}")
        await send_state(True)

    @session.event_handler("on_wake_phrase_timeout")
    async def on_sleep(_strategy):
        logger.info("Session closed")
        await send_state(False)

    @transport.event_handler("on_client_connected")
    async def on_client_connected(_transport, _client):
        logger.info("Client connected")
        await send_state(False)
        await worker.queue_frames([TTSSpeakFrame(GREETING)])

    @transport.event_handler("on_client_disconnected")
    async def on_client_disconnected(_transport, _client):
        logger.info("Client disconnected")
        await runner.cancel()

    await runner.run()


async def bot(runner_args: RunnerArguments):
    """Entry point called by the Pipecat runner for each new connection."""
    if not isinstance(runner_args, SmallWebRTCRunnerArguments):
        raise RuntimeError("Jarvis currently supports the WebRTC transport only (-t webrtc).")

    transport = SmallWebRTCTransport(
        webrtc_connection=runner_args.webrtc_connection,
        params=TransportParams(audio_in_enabled=True, audio_out_enabled=True),
    )
    await run_bot(transport, runner_args)


# ---------------------------------------------------------------- web UI

# Registered before the runner adds its own routes, so "/" opens the Jarvis UI.
# Pipecat's debug console stays available at /client.
app.mount("/jarvis", StaticFiles(directory=WEB_DIR, html=True), name="jarvis-ui")


@app.get("/", include_in_schema=False)
async def root():
    return RedirectResponse(url="/jarvis/")


# ---------------------------------------------------------------- voice matching


@app.get("/api/voice")
async def voice_status():
    return voice_id.status()


@app.post("/api/voice/enroll")
async def voice_enroll(request: Request):
    """Body: a 16 kHz mono 16-bit WAV of the user reading aloud."""
    import asyncio
    import io
    import wave

    import numpy as np

    try:
        with wave.open(io.BytesIO(await request.body())) as w:
            if w.getframerate() != 16000 or w.getnchannels() != 1 or w.getsampwidth() != 2:
                raise ValueError("expected 16 kHz mono 16-bit WAV")
            pcm = w.readframes(w.getnframes())
        samples = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
        return await asyncio.to_thread(voice_id.enroll, samples)
    except (ValueError, wave.Error, EOFError) as e:
        return JSONResponse({"error": str(e)}, status_code=400)


@app.delete("/api/voice")
async def voice_forget():
    voice_id.forget()
    return {"enrolled": False}


if __name__ == "__main__":
    import sys

    from pipecat.runner.run import main

    if "-t" not in sys.argv and "--transport" not in sys.argv:
        sys.argv += ["-t", "webrtc"]

    # When serving only this machine, offer WebRTC on 127.0.0.1 alone. The macOS
    # firewall blocks inbound UDP on the Wi-Fi address for an unapproved Python
    # (approving it needs an admin), which leaves the browser stuck connecting.
    host = "localhost"
    if "--host" in sys.argv[:-1]:
        host = sys.argv[sys.argv.index("--host") + 1]
    if host in ("localhost", "127.0.0.1"):
        import aioice.ice

        aioice.ice.get_host_addresses = lambda use_ipv4, use_ipv6: ["127.0.0.1"]
        logger.info("WebRTC limited to 127.0.0.1 (local only)")

    main()
