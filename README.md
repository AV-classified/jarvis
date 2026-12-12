# Jarvis

A personal voice assistant you talk to like a person. Say **"Hey Jarvis"** once, then just talk: no wake word per sentence, and you can interrupt it any time. Say **"that's all"** (or stay quiet for 45 seconds) and it goes back to standby.

![Jarvis UI](docs/screenshot.png)

**Status: Phase 1 MVP (fully local voice conversation).** Doing real tasks (Excel, browser, web search, research) arrives in Phase 2 with the Claude Agent SDK. See [docs/PLAN.md](docs/PLAN.md).

## How it works

```
Browser / Pixel (mic + orb UI)
   │  WebRTC (audio + RTVI events on a data channel)
   ▼
server/bot.py  (Pipecat 1.18)
   Silero VAD → Whisper (MLX) → "Hey Jarvis" session gate → chat model → Kokoro voice
                                                            (Ollama / LM Studio, or Claude Haiku)
```

Everything runs on your Mac by default. Nothing leaves the machine unless you switch the chat model to Claude.

| Piece | Default | File |
|---|---|---|
| Speech to text | Whisper large-v3-turbo (4-bit, MLX) | `server/bot.py` `make_stt` |
| Wake word + session mode | Pipecat wake phrase strategy, goodbye detection | `server/wake.py` |
| Chat model | `gemma3:4b` on Ollama | `server/bot.py` `make_llm` |
| Voice | Kokoro `bm_george` (British male) | `server/bot.py` `make_tts` |
| Personality | Jarvis system prompt | `server/persona.py` |
| UI | Audio-reactive orb, live captions | `web/` |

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

3. Start the chat model (keep this running, or open the Ollama app):

   ```bash
   ollama serve
   ```

4. Start Jarvis:

   ```bash
   uv run server/bot.py
   ```

   The first run downloads the Whisper, Kokoro and VAD models (about 1 GB), so give it a few minutes.

5. Open **http://localhost:7860** in Chrome, tap the orb, allow the microphone, and say **"Hey Jarvis"**.

**Tip:** use headphones for the first tests so Jarvis does not hear its own voice through the speakers. Browser echo cancellation usually copes, but headphones remove the guesswork.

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

Then run `ollama serve` in its own Terminal tab, and in another tab:

```bash
ollama pull gemma3:4b
gh auth login
mkdir -p ~/jarvis
gh api repos/AV-classified/jarvis/tarball/main | tar xz -C ~/jarvis --strip-components=1
cd ~/jarvis
cp .env.example .env
uv run server/bot.py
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

### Debugging

- `http://localhost:7860/jarvis/#debug` logs every event from the server in the browser console.
- `http://localhost:7860/client` opens Pipecat's built-in debug console.

## On your Pixel

Phase 3 will make this smooth with Tailscale (a private network between your Mac and phone, so nothing is exposed to the internet). Browsers only allow the microphone on `https://` or `localhost`, so plain `http://<mac-ip>:7860` will not work on the phone. The Tailscale setup handles HTTPS for us.

## Project layout

```
server/
  bot.py       voice pipeline + web server
  wake.py      "Hey Jarvis" session mode
  persona.py   Jarvis personality
  config.py    settings from .env
web/
  index.html, style.css
  app.js       UI state, captions, chimes
  orb.js       animated orb
  rtc.js       small WebRTC + RTVI client (no third-party scripts)
docs/PLAN.md   roadmap
```
