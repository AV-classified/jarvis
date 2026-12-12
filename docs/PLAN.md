# Jarvis roadmap

Full plan with architecture and research: https://claude.ai/artifact/DTunXeL6QmrVszuGsgGq56

| Phase | Goal | Status |
|---|---|---|
| 0 | Repo, local voice pipeline skeleton | Done |
| 1 | "Hey Jarvis" conversation mode, barge-in, persona, orb UI, fully local | In progress (first version in this repo) |
| 2 | Hands: Claude Agent SDK brain with web search, Excel, open apps/URLs, files; spoken confirmation for risky actions | Next |
| 3 | Pixel access over Tailscale, menu bar app, auto-start | |
| 4 | Deep research mode, long-term memory | |
| 5 | Full Mac control (Playwright, AppleScript, computer use), Gmail/Calendar/Notion connectors | |
| 6 | Hindi/Hinglish, richer HUD or robot face, proactive briefings | |

## Decisions

- Mac (M1 Pro, 16 GB) is the brain; the Pixel connects to it.
- Local first for testing; Claude when Jarvis starts doing real tasks.
- English first.
- Jarvis asks before any risky action.
