"""Internet research for Jarvis, with no API keys.

gemma3:4b can't call tools, so the server decides instead. When a question
hints at needing the internet ("search", "latest", "weather", "news", ...),
a short routing prompt to the local model turns it into one of:

    NONE                 answer from what the model already knows
    WEATHER: <place>     live weather from Open-Meteo
    SEARCH: <query>      Wikipedia + DuckDuckGo Instant Answers, or Google News
                         headlines for anything current

The findings are appended to the user's message for that one reply, so the
model answers from real sources, and the sources are sent to the screen.
"""

import asyncio
import html
import re
import time
from urllib.parse import quote_plus, urlparse

import aiohttp
from loguru import logger

from pipecat.frames.frames import Frame, LLMContextFrame, TTSSpeakFrame
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.processors.frameworks.rtvi.frames import RTVIServerMessageFrame

UA = "Jarvis/0.1 (personal voice assistant; local)"  # honest client name
MARK = "\n\n[[web]]"  # start of an injected block; stripped from older messages

# Words that suggest the answer needs the internet. Only these questions pay
# the cost of the routing step, so ordinary chat stays fast.
HINTS = re.compile(
    r"\b(search|google|look (it |that )?up|look up|research|find out|online|internet|web|"
    r"latest|news|today|tonight|tomorrow|yesterday|this week|right now|currently|current|"
    r"recent|update|weather|temperature|rain|forecast|price|cost|stock|score|match|won|"
    r"release|launched|who is|who's|what happened|when is|when does|open now)\b",
    re.IGNORECASE,
)

ROUTER_PROMPT = """You decide whether a voice assistant must use the internet to answer.
Reply with exactly one line and nothing else:
NONE  (general knowledge, opinions, chit-chat, maths, explanations of stable concepts)
WEATHER: <city or place>
SEARCH: <short web search query>  (anything current, recent, local, prices, news, people in the news, or when the user asks to search or research)

Examples:
User: how is the weather in Rudrapur today -> WEATHER: Rudrapur
User: will it rain tomorrow in Delhi -> WEATHER: Delhi
User: can you research how blue green deployment works -> SEARCH: blue green deployment explained
User: what's the latest news in India -> SEARCH: India news today
User: who won the cricket match yesterday -> SEARCH: cricket match result yesterday
User: tell me a joke about computers -> NONE
User: what is the capital of France -> NONE
"""


# ------------------------------------------------------------------ text


def _strip_tags(s: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", s)).strip()


# ------------------------------------------------------------------ sources


async def wiki_search(session, query: str, n: int = 3) -> list[dict]:
    """Wikipedia articles for the query, with plain-text extracts of the top ones."""
    url = (
        "https://en.wikipedia.org/w/api.php?action=query&format=json&generator=search"
        f"&gsrlimit={n}&gsrsearch={quote_plus(query)}&prop=extracts|info&inprop=url"
        "&explaintext=1&exintro=1&exchars=1400&exlimit=max"
    )
    async with session.get(url, headers={"User-Agent": UA}) as r:
        data = await r.json()
    pages = sorted(data.get("query", {}).get("pages", {}).values(), key=lambda p: p.get("index", 99))
    return [
        {"title": p["title"], "url": p.get("fullurl", ""), "snippet": re.sub(r"\s+", " ", p.get("extract", ""))}
        for p in pages
    ]


async def ddg_instant(session, query: str) -> dict | None:
    """DuckDuckGo's official Instant Answer API: a short abstract when it has one."""
    url = f"https://api.duckduckgo.com/?q={quote_plus(query)}&format=json&no_html=1&skip_disambig=1"
    async with session.get(url, headers={"User-Agent": UA}) as r:
        d = await r.json(content_type=None)
    if d.get("AbstractText"):
        return {"title": d.get("Heading") or query, "url": d.get("AbstractURL", ""),
                "snippet": d["AbstractText"]}
    if d.get("Answer"):
        return {"title": query, "url": "https://duckduckgo.com", "snippet": str(d["Answer"])}
    return None


async def news(session, query: str, n: int = 6) -> list[dict]:
    """Recent headlines from the Google News RSS feed."""
    url = f"https://news.google.com/rss/search?q={quote_plus(query)}&hl=en-IN&gl=IN&ceid=IN:en"
    async with session.get(url, headers={"User-Agent": UA}) as r:
        xml = await r.text()
    items = []
    for it in re.findall(r"<item>(.*?)</item>", xml, re.S)[:n]:
        get = lambda tag: _strip_tags(  # noqa: E731
            (re.search(rf"<{tag}[^>]*>(.*?)</{tag}>", it, re.S) or [None, ""])[1]
        )
        items.append({"title": get("title"), "url": get("link"), "source": get("source"),
                      "snippet": f"{get('pubDate')[:16]}"})
    return items


WEATHER_CODES = {
    0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "fog",
    51: "light drizzle", 53: "drizzle", 55: "heavy drizzle", 61: "light rain", 63: "rain",
    65: "heavy rain", 71: "light snow", 73: "snow", 75: "heavy snow", 80: "rain showers",
    81: "rain showers", 82: "violent rain showers", 95: "thunderstorm", 96: "thunderstorm with hail",
    99: "thunderstorm with hail",
}


async def weather(session, place: str) -> tuple[str, list[dict]]:
    geo_url = f"https://geocoding-api.open-meteo.com/v1/search?count=1&name={quote_plus(place)}"
    async with session.get(geo_url) as r:
        geo = (await r.json()).get("results") or []
    if not geo:
        return f"No location found for {place}.", []
    g = geo[0]
    url = (
        f"https://api.open-meteo.com/v1/forecast?latitude={g['latitude']}&longitude={g['longitude']}"
        "&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m"
        "&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code"
        "&timezone=auto&forecast_days=2"
    )
    async with session.get(url) as r:
        w = await r.json()
    c, d = w["current"], w["daily"]
    name = ", ".join(x for x in [g.get("name"), g.get("admin1"), g.get("country")] if x)
    text = (
        f"Source: Open-Meteo. Weather for {name} right now: {WEATHER_CODES.get(c['weather_code'], 'unknown conditions')}, "
        f"{c['temperature_2m']}°C (feels like {c['apparent_temperature']}°C), humidity "
        f"{c['relative_humidity_2m']}%, wind {c['wind_speed_10m']} km/h. Today: "
        f"{d['temperature_2m_min'][0]} to {d['temperature_2m_max'][0]}°C, "
        f"{d['precipitation_probability_max'][0]}% chance of rain. Tomorrow: "
        f"{WEATHER_CODES.get(d['weather_code'][1], '')}, {d['temperature_2m_min'][1]} to "
        f"{d['temperature_2m_max'][1]}°C, {d['precipitation_probability_max'][1]}% chance of rain."
    )
    return text, [{"title": f"Open-Meteo forecast for {name}", "url": "https://open-meteo.com"}]


FILLER = re.compile(
    r"\b(explained|explain|how (does|do|to)|works?|working|what (is|are)|tell me about|overview|"
    r"guide|tutorial|meaning|definition|please|can you|research|about)\b",
    re.IGNORECASE,
)


def _topic(query: str) -> str:
    """'how blue green deployment works' -> 'blue green deployment' for encyclopedia lookups."""
    return re.sub(r"\s+", " ", FILLER.sub(" ", query)).strip() or query


async def web_research(session, query: str) -> tuple[str, list[dict]]:
    recent = bool(re.search(r"\b(news|latest|today|yesterday|this week|recent|current|price|score|won)\b",
                            query, re.I))
    results: list[dict] = []
    if recent:
        results = await news(session, query)
        blocks = [f"[{i + 1}] {r['title']} ({r['source'] or 'Google News'}, {r['snippet']})"
                  for i, r in enumerate(results)]
    else:
        topic = _topic(query)
        instant, wiki = await asyncio.gather(ddg_instant(session, topic), wiki_search(session, topic),
                                             return_exceptions=True)
        if isinstance(instant, dict):
            results.append(instant)
        if isinstance(wiki, list):
            results += [w for w in wiki if not instant or w["url"] != instant.get("url")]
        if not results:  # nothing encyclopedic: try the news
            results = await news(session, query)
        blocks = [f"[{i + 1}] {r['title']} ({urlparse(r['url']).netloc or r.get('source', '')}): {r['snippet']}"
                  for i, r in enumerate(results[:4])]
    if not results:
        return f"No results found for '{query}'.", []
    return "\n".join(blocks), [
        {"title": r["title"], "url": r["url"], "source": r.get("source", "")} for r in results[:5]
    ]


# ------------------------------------------------------------------ routing


async def route(session, base_url: str, model: str, text: str) -> tuple[str, str]:
    """Ask the local model: ('none'|'weather'|'search', argument)."""
    payload = {
        "model": model,
        "temperature": 0,
        "max_tokens": 24,
        "messages": [
            {"role": "system", "content": ROUTER_PROMPT},
            {"role": "user", "content": f"User: {text} ->"},
        ],
    }
    async with session.post(f"{base_url.rstrip('/')}/chat/completions", json=payload) as r:
        out = (await r.json())["choices"][0]["message"]["content"].strip().splitlines()[0]
    m = re.match(r"\s*(WEATHER|SEARCH)\s*:\s*(.+)", out, re.I)
    if not m:
        return "none", ""
    return m.group(1).lower(), m.group(2).strip().strip('"')


# ------------------------------------------------------------------ pipeline


def _text_of(msg) -> str:
    c = msg.get("content")
    if isinstance(c, str):
        return c
    if isinstance(c, list):
        return " ".join(p.get("text", "") for p in c if isinstance(p, dict))
    return ""


def _strip_block(msg):
    c = msg.get("content")
    if isinstance(c, str) and MARK in c:
        msg["content"] = c.split(MARK)[0]


class Researcher(FrameProcessor):
    """Sits between the user aggregator and the LLM and adds web findings."""

    def __init__(self, *, llm_base_url: str, llm_model: str, **kwargs):
        super().__init__(**kwargs)
        self._base, self._model = llm_base_url, llm_model
        self._session: aiohttp.ClientSession | None = None

    async def cleanup(self):
        await super().cleanup()
        if self._session:
            await self._session.close()

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMContextFrame) and direction == FrameDirection.DOWNSTREAM:
            try:
                await self._maybe_research(frame)
            except Exception as e:
                logger.warning(f"Research step failed, answering without it: {e}")
        await self.push_frame(frame, direction)

    async def _maybe_research(self, frame: LLMContextFrame):
        messages = frame.context.get_messages()
        for m in messages:  # earlier findings shouldn't keep filling the context
            if isinstance(m, dict):
                _strip_block(m)
        last = next((m for m in reversed(messages) if isinstance(m, dict) and m.get("role") == "user"), None)
        if not last:
            return
        text = _text_of(last).strip()
        if not text or not HINTS.search(text):
            return

        self._session = self._session or aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=8))
        t0 = time.monotonic()
        kind, arg = await route(self._session, self._base, self._model, text)
        logger.info(f"Research route: {kind} {arg!r} ({time.monotonic() - t0:.2f}s)")
        if kind == "none":
            return

        await self.push_frame(TTSSpeakFrame("One moment, let me check."))
        await self.push_frame(
            RTVIServerMessageFrame(data={"type": "jarvis.research", "status": "searching", "query": arg})
        )
        if kind == "weather":
            findings, sources = await weather(self._session, arg)
        else:
            findings, sources = await web_research(self._session, arg)
        logger.info(f"Research done in {time.monotonic() - t0:.2f}s, {len(sources)} sources")
        await self.push_frame(
            RTVIServerMessageFrame(
                data={"type": "jarvis.research", "status": "done", "query": arg, "sources": sources}
            )
        )
        if isinstance(last.get("content"), str):
            last["content"] += (
                f"{MARK} Live results fetched just now for '{arg}'. Answer the question above from "
                "these in one to three short spoken sentences, name the website you used, and say "
                "when it happened if a date is given (don't guess times). "
                "If they don't answer it, say so plainly.\n" + findings
            )
