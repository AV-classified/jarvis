# Jarvis

A personal voice assistant you talk to like a person. Say **"Hey Jarvis"** once, then just talk: no wake word per sentence. Say **"that's all"** (or stay quiet for 45 seconds) and it goes back to standby.

![Jarvis holographic HUD answering a stock market question, with its web sources on the right](docs/screenshot.png)

**Status:** fully local voice conversation, a holographic HUD, Voice ID, background noise filtering and live web research. Doing real tasks on your Mac (Excel, browser) comes later with the Claude Agent SDK. See [docs/PLAN.md](docs/PLAN.md).

## Features

- **Natural conversation.** One wake word starts a session, then you just talk. Replies start speaking after the first phrase is ready, so answers begin in about two seconds.
- **Holographic HUD.** An original circular display of rings, ticks and arcs. The waveform is driven by the audio you actually hear, so the visual stays in sync with Jarvis's voice. A radar sweep shows while it is thinking or searching.
- **Voice ID.** Click **Voice ID**, read the short script for 20 seconds, and Jarvis answers only your voice. It keeps learning your voice as you talk, and if a match is borderline, saying **"Jarvis"** still gets you through. When it ignores a voice, the HUD shows a short notice.
- **Background noise filtering.** A stricter voice detector, a filter for Whisper's stock phantom phrases (like "Thank you." on silence) and Voice ID together keep TVs and other people out.
- **Web research.** Ask about the weather, the news, prices or facts and Jarvis says "One moment, let me check", looks it up, answers with the source, and lists the sources on screen. It uses free keyless services: Open-Meteo (weather), Google News RSS (news), Wikipedia and the DuckDuckGo Instant Answer API (facts). No API keys needed.
- **Private by default.** Speech recognition, the chat model and the voice all run on your Mac. Only research queries go out to the services above, and only when you ask for something live.

## How it works

```
Browser (mic + HUD)
   │  WebRTC on localhost (audio + RTVI events on a data channel)
   ▼
server/bot.py  (Pipecat 1.18)
   Silero VAD → Voice ID gate → Whisper (MLX) → transcript filter → "Hey Jarvis" session
     → web research (when needed) → chat model → Kokoro voice
                                    (Ollama, or Claude Haiku)
```

| Piece | Default | File |
|---|---|---|
| Speech to text | Whisper large-v3-turbo (4-bit, MLX) | `server/bot.py` `make_stt` |
| Voice ID | WeSpeaker ResNet34 speaker embeddings (ONNX) | `server/voiceid.py` |
| Noise and echo handling | Transcript filter, echo guard, quick first phrase | `server/voice_tuning.py` |
| Wake word + session mode | Wake phrase strategy, goodbye detection | `server/wake.py` |
| Web research | Weather, news and fact lookups | `server/research.py` |
| Chat model | `gemma3:4b` on Ollama | `server/bot.py` `make_llm` |
| Voice | Kokoro `bm_george` (British male) | `server/bot.py` `make_tts` |
| Personality | Jarvis system prompt | `server/persona.py` |
| UI | HUD, captions, sources, Voice ID panel | `web/` |

## Setup on your Mac (M1 Pro, 16 GB)

1. Install the tools (once):

   ```bash
   brew install uv ollama
   ollama pull gemma3:4b
   ```

2. Clone and configure:

   ```bash
   git clone https://github.com/AV-classified/jarvis.git
   cd jarvis
   cp .env.example .env      # edit USER_NAME, voice, etc. if you like
   ```

3. Start the chat model (keep this running). `OLLAMA_KEEP_ALIVE=1h` keeps it loaded so replies stay fast:

   ```bash
   OLLAMA_KEEP_ALIVE=1h ollama serve
   ```

4. Start Jarvis:

   ```bash
   uv run server/bot.py
   ```

   The first run downloads the Whisper, Kokoro and VAD models (about 1 GB), so give it a few minutes.

5. Open **http://localhost:7860** in Chrome, click the HUD to bring Jarvis online, allow the microphone, and say **"Hey Jarvis"**.

6. Optional but recommended: click **Voice ID** and record your voice so Jarvis ignores everyone else.

**Good to know:**

- Jarvis does not listen while it is speaking (plus about a second after), so it never answers its own voice through the speakers. The trade-off is that you cannot interrupt it by talking; click **Mute mic** or wait for it to finish.
- The page connects over `localhost` only. That keeps WebRTC working even when the macOS firewall blocks Python from receiving network traffic, so use `http://localhost:7860`, not your Mac's IP address.

### Setup without admin rights (no Homebrew, no sudo)

If your Mac account is not an administrator, everything installs into your home folder instead.

```bash
# uv (Python manager)
curl -LsSf https://astral.sh/uv/install.sh | sh
source "$HOME/.local/bin/env"

# Ollama (runs the local chat model)
mkdir -p ~/.local/ollama
curl -L https://github.com/ollama/ollama/releases/latest/download/ollama-darwin.tgz | tar xz -C ~/.local/ollama
echo 'export PATH="$HOME/.local/ollama:$PATH"' >> ~/.zshrc
export PATH="$HOME/.local/ollama:$PATH"

# GitHub CLI (to download this private repo)
curl -L https://github.com/cli/cli/releases/download/v2.107.0/gh_2.107.0_macOS_arm64.zip -o /tmp/gh.zip
unzip -o -q /tmp/gh.zip -d /tmp
cp /tmp/gh_2.107.0_macOS_arm64/bin/gh ~/.local/bin/
```

Then run `OLLAMA_KEEP_ALIVE=1h ollama serve` in its own Terminal tab, and in another tab:

```bash
ollama pull gemma3:4b
gh auth login
mkdir -p ~/jarvis
gh api repos/AV-classified/jarvis/tarball/main | tar xz -C ~/jarvis --strip-components=1
cd ~/jarvis
cp .env.example .env
uv run server/bot.py
```

### Run in the background

Keep both running after you close Terminal, with logs in files:

```bash
OLLAMA_KEEP_ALIVE=1h nohup ollama serve > ~/.local/ollama-serve.log 2>&1 &
cd ~/jarvis && nohup uv run server/bot.py > bot.log 2>&1 &
```

To restart Jarvis after a change:

```bash
pkill -f "server/bot.py"; sleep 3; cd ~/jarvis && nohup uv run server/bot.py > bot.log 2>&1 &
```

### Faster startup after the first run

```bash
HF_HUB_OFFLINE=1 uv run server/bot.py
```

### Use Claude Haiku instead of the local model

In `.env`:

```
LLM_PROVIDER=anthropic
ANTHROPIC_API_KEY=sk-ant-...
```

### Tuning noise and Voice ID

All optional, in `.env`:

| Setting | Default | What it does |
|---|---|---|
| `VAD_CONFIDENCE` | `0.8` | How sure the voice detector must be that it hears speech. Raise it to ignore more background. |
| `VAD_MIN_VOLUME` | `0.7` | Minimum loudness. Raise it if distant voices get through, lower it if Jarvis misses you. |
| `VAD_START_SECS` | `0.3` | How long speech must last before it counts. |
| `VOICE_MATCH_THRESHOLD` | `0.35` | How closely speech must match your recorded voice. Lower it if Jarvis ignores you, raise it if other voices still get through. |

Your voiceprint is stored in `~/.jarvis/voiceprint.json` and never leaves your Mac. Delete it from the Voice ID panel to turn Voice ID off.

### Debugging

- `http://localhost:7860/jarvis/#debug` logs every event from the server in the browser console.
- `http://localhost:7860/client` opens Pipecat's built-in debug console.
- `bot.log` shows each transcript, Voice ID scores and research lookups.

## On your Pixel

Phase 3 will make this smooth with Tailscale (a private network between your Mac and phone, so nothing is exposed to the internet). Browsers only allow the microphone on `https://` or `localhost`, so plain `http://<mac-ip>:7860` will not work on the phone. The Tailscale setup handles HTTPS for us.

## Project layout

```
server/
  bot.py           voice pipeline + web server
  wake.py          "Hey Jarvis" session mode
  voiceid.py       Voice ID (enrollment, matching, live learning)
  voice_tuning.py  echo guard, transcript filter, quick first phrase
  research.py      weather, news and fact lookups
  persona.py       Jarvis personality
  config.py        settings from .env
web/
  index.html, style.css
  app.js           UI state, captions, sources, chimes
  hud.js           holographic HUD
  voice.js         Voice ID recording panel
  rtc.js           small WebRTC + RTVI client (no third-party scripts)
docs/PLAN.md       roadmap
```
