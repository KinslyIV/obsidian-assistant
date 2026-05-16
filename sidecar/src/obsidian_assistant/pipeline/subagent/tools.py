from __future__ import annotations

import json
import logging
import re

from langchain_core.tools import tool

log = logging.getLogger(__name__)


@tool
def web_search(query: str, max_results: int = 5) -> str:
    """Search the web using DuckDuckGo.

    Returns a JSON list of results with title, url, and body (snippet) fields.
    """
    try:
        from ddgs import DDGS

        with DDGS() as ddgs:
            results = list(ddgs.text(query, max_results=max_results))
            log.debug(f"Query Succesful with results {results}")
        return json.dumps(results, ensure_ascii=False)
    except Exception as exc:
        log.warning("web_search failed query=%r: %s", query, exc)
        return f"Error: {exc}"


@tool
async def scrape_url(url: str) -> str:
    """Fetch a URL and return its content converted to Markdown (truncated to 8000 chars).

    Use this as a follow-up when a web_search snippet isn't detailed enough.
    """
    try:
        import httpx
        from markdownify import markdownify

        async with httpx.AsyncClient(follow_redirects=True, timeout=15) as client:
            resp = await client.get(url, headers={"User-Agent": "Mozilla/5.0"})
            resp.raise_for_status()
            html = resp.text

        md = markdownify(html, heading_style="ATX")
        md = re.sub(r"\n{3,}", "\n\n", md)
        return md[:8000]
    except Exception as exc:
        log.warning("scrape_url failed url=%r: %s", url, exc)
        return f"Error: {exc}"


tools = [web_search, scrape_url]
tools_by_name: dict = {t.name: t for t in tools}
