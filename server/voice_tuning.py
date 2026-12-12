"""Two fixes for a laptop with open speakers.

EchoGuard: Jarvis must not hear itself. Browser echo cancellation misses some
of the speaker output, so Jarvis's own words came back as "user" speech and it
answered itself in a loop. While Jarvis is speaking, and for a short tail after
(room echo, plus speech to text still finishing the last segment), user speech
is ignored. To cut Jarvis off, use the stop or mute button in the UI.

QuickStartAggregator: Kokoro renders a whole chunk before any audio plays, at
about 4x real time, so a long first sentence meant ~2 s of silence. The first
chunk of each reply is cut at the first comma (or similar) once it has a few
words; the rest of the reply still goes by full sentences, which sound better.
"""

import time

from pipecat.frames.frames import BotStartedSpeakingFrame, BotStoppedSpeakingFrame, Frame
from pipecat.turns.user_mute.base_user_mute_strategy import BaseUserMuteStrategy
from pipecat.utils.text.base_text_aggregator import Aggregation, TextType
from pipecat.utils.text.simple_text_aggregator import SimpleTextAggregator


class EchoGuard(BaseUserMuteStrategy):
    def __init__(self, tail_secs: float = 1.2):
        super().__init__()
        self._tail_secs = tail_secs
        self._speaking = False
        self._stopped_at = 0.0

    async def process_frame(self, frame: Frame) -> bool:
        await super().process_frame(frame)
        if isinstance(frame, BotStartedSpeakingFrame):
            self._speaking = True
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._speaking = False
            self._stopped_at = time.monotonic()
        return self._speaking or time.monotonic() - self._stopped_at < self._tail_secs


CLAUSE_BREAKS = (",", ";", ":")
MIN_FIRST_CHUNK = 12  # characters; avoids speaking "Well," on its own


class QuickStartAggregator(SimpleTextAggregator):
    def __init__(self, **kwargs):
        super().__init__(**kwargs)
        self._first_chunk = True

    async def aggregate(self, text: str):
        if self._aggregation_type == TextType.TOKEN:
            async for agg in super().aggregate(text):
                yield agg
            return
        for char in text:
            async for agg in super().aggregate(char):
                self._first_chunk = False
                yield agg
            buf = self._text
            if (
                self._first_chunk
                and char == " "
                and len(buf.strip()) >= MIN_FIRST_CHUNK
                and buf.rstrip().endswith(CLAUSE_BREAKS)
            ):
                self._first_chunk = False
                await super().reset()
                yield Aggregation(text=buf.strip(" "), type=TextType.SENTENCE)

    async def flush(self):
        self._first_chunk = True
        return await super().flush()

    async def handle_interruption(self):
        self._first_chunk = True
        await super().handle_interruption()

    async def reset(self):
        self._first_chunk = True
        await super().reset()


def use_quick_start(tts):
    """Swap the TTS service's sentence aggregator for QuickStartAggregator."""
    old = tts._text_aggregator
    tts._text_aggregator = QuickStartAggregator(
        aggregation_type=old._aggregation_type, language=old.language
    )
    return tts
