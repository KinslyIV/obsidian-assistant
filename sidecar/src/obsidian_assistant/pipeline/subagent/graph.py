from __future__ import annotations

import logging
from typing import Annotated, TypedDict

from langchain_core.messages import BaseMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import START, StateGraph, add_messages
from langgraph.prebuilt import ToolNode, tools_condition

from obsidian_assistant.pipeline.subagent.tools import tools

log = logging.getLogger(__name__)


class SubagentState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]


SUBAGENT_SYSTEM = """\
You are a web researcher with persistent memory across this conversation thread.

Guidelines:
- Before issuing a new search, review what you have already found in this thread's history.
  Reuse prior results when they are sufficient — avoid redundant searches.
- Use web_search to discover pages; use scrape_url as a follow-up when a snippet is not
  detailed enough to answer the question.
- Always state whether your answer comes from memory (earlier in this thread) or a fresh search.
- Summarise your findings concisely rather than dumping raw content.
"""


async def agent_node(state: SubagentState, config: RunnableConfig) -> dict:
    # Lazy import to avoid circular dependency (chat.py ← subagent ← chat.py)
    from obsidian_assistant.config import Config
    from obsidian_assistant.pipeline.chat import _build_llm

    olw_config: Config = config["configurable"]["olw_config"]
    api_key: str | None = config["configurable"].get("api_key_override")

    llm = _build_llm(olw_config, api_key=api_key).bind_tools(tools)
    messages = [SystemMessage(content=SUBAGENT_SYSTEM), *state["messages"]]
    response = await llm.ainvoke(messages)
    return {"messages": [response]}


# pyrefly: ignore [bad-specialization]
_graph = StateGraph(SubagentState)
_graph.add_node("agent", agent_node)
_graph.add_node("tools", ToolNode(tools))
_graph.add_edge(START, "agent")
_graph.add_conditional_edges("agent", tools_condition)
_graph.add_edge("tools", "agent")

subagent = _graph.compile(checkpointer=MemorySaver())
