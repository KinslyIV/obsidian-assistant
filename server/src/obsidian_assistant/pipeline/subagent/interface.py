from __future__ import annotations

import logging
from typing import Annotated, Any

from langchain_core.messages import AIMessage, HumanMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.runnables.config import var_child_runnable_config
from langchain_core.tools import InjectedToolArg, tool
from langgraph.config import get_stream_writer

from obsidian_assistant.models import SilentEvent

log = logging.getLogger(__name__)


async def call_subagent(
    message: str,
    thread_id: str,
    olw_config: Any,
    api_key: str | None = None,
) -> str:
    """Invoke the web-researcher subagent and return the final AI message content."""
    # Lazy import to avoid triggering graph compilation at module load time
    from obsidian_assistant.pipeline.subagent.graph import subagent

    config: dict = {
        "configurable": {
            "thread_id": thread_id,
            "olw_config": olw_config,
            "api_key_override": api_key,
        },
        "callbacks": [],
    }
    # Reset the LangChain callback context variable so the parent graph's StreamCallback
    # is not inherited by the subagent's LLM calls (config dict alone is not enough because
    # LangChain merges var_child_runnable_config into every child config via ensure_config).
    _ctx_token = var_child_runnable_config.set(None)
    try:
        # pyrefly: ignore [no-matching-overload]
        result = await subagent.ainvoke(
            {"messages": [HumanMessage(content=message)]},
            config=config,
        )
    finally:
        var_child_runnable_config.reset(_ctx_token)
    for msg in reversed(result.get("messages", [])):
        if isinstance(msg, AIMessage) and msg.content:
            print(f"Final response: {msg.content}")
            return msg.content if isinstance(msg.content, str) else str(msg.content)
    return "No response from researcher."


@tool
async def ask_researcher(
    request: str,
    *,
    config: Annotated[RunnableConfig, InjectedToolArg],
) -> str:
    """Delegate a web research request to a persistent sub-agent that has memory across turns.

    The researcher remembers everything found in this session thread, so you can ask
    follow-up questions freely without repeating context. It decides autonomously whether
    to issue a new web search, scrape a page for full content, or reuse prior findings.

    Use this tool whenever the user's question requires current or external information
    that is not present in the vault.
    """
    stream_writer = get_stream_writer()
    stream_writer(SilentEvent(message="Searching the web...").model_dump())

    from obsidian_assistant.config import Config

    olw_config: Config = config["configurable"]["olw_config"]
    api_key: str | None = config["configurable"].get("api_key_override")
    thread_id: str = config["configurable"].get("thread_id", "default")
    sub_thread_id = f"sub-{thread_id}"

    log.debug("ask_researcher: thread=%s sub_thread=%s", thread_id, sub_thread_id)
    log.debug(f"Searching for {request}")
    return await call_subagent(request, sub_thread_id, olw_config, api_key=api_key)
