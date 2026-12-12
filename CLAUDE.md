# Jarvis: notes for coding sessions

- Voice server is Pipecat **1.18** (`server/bot.py`). Use the 1.x APIs: `LLMContext`, `LLMContextAggregatorPair`, `PipelineWorker`, `WorkerRunner`, service `Settings(...)` objects. Many online examples use older 0.0.x APIs; check the installed package before copying.
- `pipecat.services.whisper.stt` imports `faster_whisper` even for the MLX service, so the `whisper` extra is always installed.
- The web client (`web/rtc.js`) speaks RTVI over the SmallWebRTC data channel directly. Do not swap in `@pipecat-ai/small-webrtc-transport`: it loads Daily's call bundle and Sentry from the internet.
- The client must send `client-ready` on the data channel, or the server never starts input audio streaming. It also sends `ping` every second as a keepalive.
- Session state goes to the UI as RTVI `server-message` `{type: "jarvis.session", awake}`.
- Target machine: M1 Pro, 16 GB RAM. Keep local models small (chat model ~4B).
- The user dislikes em dashes: never use them in docs, comments, or UI text.
