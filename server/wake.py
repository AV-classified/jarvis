"""Wake word session mode.

"Hey Jarvis" opens a conversation session. While the session is open you talk
freely, with no wake word. The session closes when you say goodbye (after Jarvis
finishes its sign-off) or after a stretch of silence.

Built on Pipecat's WakePhraseUserTurnStartStrategy, which matches the wake phrase
in the local speech-to-text output. Phase 3 can swap in openWakeWord for a lower
power, always-on detector.
"""

import re

from pipecat.frames.frames import BotStoppedSpeakingFrame, Frame, TranscriptionFrame
from pipecat.turns.user_start import WakePhraseUserTurnStartStrategy

GOODBYE_PATTERN = re.compile(
    r"\b(that'?s all|that is all|thanks?,? jarvis|thank you,? jarvis|good ?bye|bye,? jarvis|"
    r"go to sleep|see you later|that will be all)\b",
    re.IGNORECASE,
)


class JarvisSession(WakePhraseUserTurnStartStrategy):
    """Wake phrase strategy that also ends the session on a spoken goodbye."""

    def __init__(self, *, phrases: list[str], timeout: float):
        super().__init__(phrases=phrases, timeout=timeout)
        self._sleep_after_reply = False

    @property
    def awake(self) -> bool:
        return self.state.value == "awake"

    async def _process_awake(self, frame: Frame):
        await super()._process_awake(frame)
        if isinstance(frame, TranscriptionFrame) and GOODBYE_PATTERN.search(frame.text):
            # Let Jarvis say its sign-off, then go back to sleep.
            self._sleep_after_reply = True
        elif isinstance(frame, BotStoppedSpeakingFrame) and self._sleep_after_reply:
            self._sleep_after_reply = False
            self._transition_to_idle()
