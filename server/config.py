"""Jarvis settings, read from environment variables (see .env.example)."""

import os
from dataclasses import dataclass, field

from dotenv import load_dotenv

load_dotenv(override=True)


def _list(value: str) -> list[str]:
    return [item.strip() for item in value.split(",") if item.strip()]


@dataclass(frozen=True)
class Config:
    llm_provider: str = os.getenv("LLM_PROVIDER", "local").lower()
    llm_base_url: str = os.getenv("LLM_BASE_URL", "http://localhost:11434/v1")
    llm_model: str = os.getenv("LLM_MODEL", "gemma3:4b")
    anthropic_api_key: str = os.getenv("ANTHROPIC_API_KEY", "")
    anthropic_model: str = os.getenv("ANTHROPIC_MODEL", "claude-haiku-5-5")

    stt_provider: str = os.getenv("STT_PROVIDER", "mlx").lower()

    tts_voice: str = os.getenv("TTS_VOICE", "bm_george")
    tts_speed: float = float(os.getenv("TTS_SPEED", "1.0"))

    wake_phrases: list[str] = field(
        default_factory=lambda: _list(os.getenv("WAKE_PHRASES", "jarvis"))
    )
    session_timeout_secs: float = float(os.getenv("SESSION_TIMEOUT_SECS", "45"))

    user_name: str = os.getenv("USER_NAME", "")


config = Config()
