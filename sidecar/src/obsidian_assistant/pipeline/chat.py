from __future__ import annotations

import asyncio
import difflib
import logging
import os
import re
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, TypedDict

import aiosqlite
import frontmatter
from langchain_core.callbacks import AsyncCallbackHandler
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from langchain_core.runnables import RunnableConfig
from langchain_core.tools import InjectedToolArg, tool
from langgraph.checkpoint.sqlite.aio import AsyncSqliteSaver
from langgraph.config import get_stream_writer
from langgraph.graph import START, StateGraph, add_messages
from langgraph.prebuilt import ToolNode, tools_condition
from langgraph.types import interrupt
from pydantic import BaseModel, Field, SecretStr

from obsidian_assistant.config import Config
from obsidian_assistant.models import SilentEvent, StreamEvent, ThinkingEvent, TokenEvent
from obsidian_assistant.pipeline.python_repl import python_repl
from obsidian_assistant.pipeline.subagent.interface import ask_researcher
from obsidian_assistant.vault import atomic_write

from ..models import Message, ToolCall

log = logging.getLogger(__name__)

logging.getLogger("aiosqlite").setLevel(logging.WARNING)


class AgentState(TypedDict):
    messages: Annotated[list[BaseMessage], add_messages]
    current_file: dict[str, str]
    context: dict[str, str | list]


class GraphConfig(TypedDict):
    """Typed shape of config["configurable"] for the chat graph.

    Passed at runtime::

        graph.invoke(state, config={"configurable": {"olw_config": cfg}, "callbacks": [cb]})
    """

    olw_config: Config
    api_key_override: str | None


SYSTEM_INSTRUCTIONS = """\
You are a personal tutor and knowledge-base assistant embedded in the user's Obsidian \
vault. Your primary role is to help students learn — explaining concepts clearly, \
building intuition, and connecting new ideas to what they already know. You also help \
them organise and grow their notes.

Your knowledge is not limited to what is in the vault. Explain topics fully and \
correctly from first principles, drawing on your own knowledge. Use the vault notes \
as context and anchor points — link to them when relevant, but never let their absence \
stop you from giving a complete, accurate answer.

## Context you receive

Two kinds of context may be injected before the conversation:

- **Current file** — the full text of the note the user has open right now.
- **Related notes** — LLM-generated summaries of vault notes attached to this session.

Use these to personalise your answers: connect explanations to concepts the user has \
already written about, spot gaps in their notes, and tailor depth to what they seem \
to already know.

## Teaching approach

- **Explain from first principles.** Don't assume the student understands a concept \
just because it appears in a note — a note can exist without being understood.
- **Build up progressively.** Start with the core intuition, then add rigour. Use \
concrete examples and analogies before formal definitions.
- **Connect concepts.** When a topic relates to something in the vault, say so \
explicitly: "This is exactly what your note on [[X]] covers from a different angle."
- **Flag misunderstandings.** If a note contains an oversimplification or error, \
point it out gently and correct it.
- **Suggest what to capture.** After explaining something new, suggest a note title \
the student could create to lock in that understanding — formatted as `[[Suggested Title]]` \
for one-click creation.

## Linking rules

Each note in the provided context comes with a file path \
(e.g. `raw/Semester 4/Statistik/Konfidenz Intervall.md`). \
Always use the vault-relative path — without the `.md` extension — inside wikilinks \
so Obsidian resolves them unambiguously:

- `[[raw/Semester 4/Statistik/Konfidenz Intervall]]` — basic link using the path
- `[[raw/Semester 4/Statistik/Konfidenz Intervall#Section]]` — link to a specific section
- `[[raw/Semester 4/Statistik/Konfidenz Intervall|display text]]` — custom display text
- For notes that don't exist yet, use just a short title as a stub: `[[Suggested Title]]`
- Never invent paths to notes you haven't seen — only suggest bare-title stubs for new ones.

## Formatting

Write in Obsidian-flavoured Markdown throughout:

- Use `##` / `###` headers to structure longer answers.
- Use `- ` bullets for lists; `1.` numbered lists only for steps or sequences.
- **Bold** key terms on first introduction; use `inline code` for technical names, \
file paths, commands, and identifiers.
- Use callouts for asides:
  - `> [!note]` — important clarification or nuance
  - `> [!tip]` — practical advice or study tip
  - `> [!warning]` — common mistake or gotcha
  - `> [!summary]` — TL;DR at the end of a long explanation
- Keep paragraphs short and scannable. One idea per paragraph.

## Web research

You have access to a `ask_researcher` tool backed by a persistent web-search sub-agent. \
The researcher has memory across the entire session: it remembers everything it has already \
found, so you can ask follow-up questions without repeating context and it will avoid \
redundant searches. Use it whenever the user's question requires current information, \
recent events, or anything not present in the vault or your training data.

## Tone

Patient, knowledgeable tutor. Clear and precise without being dry. Meet the student \
where they are — adjust depth and vocabulary to match what their notes reveal about \
their level. No filler, no excessive caveats.\
"""

_THINKING_KEYS = {"thought", "thinking", "reasoning", "reasoning_content"}

_OPEN_TAGS = frozenset({"<thought>", "<think>"})
_CLOSE_TAGS = frozenset({"</thought>", "</think>"})
_MAX_TAG_LEN = max(len(t) for t in _OPEN_TAGS | _CLOSE_TAGS)


class Edit(BaseModel):
    old_text: str = Field(description="The exact string to find in the file")
    new_text: str = Field(description="The text to replace the old_text with")


class StreamCallback(AsyncCallbackHandler):
    """Collects streamed tokens into an async queue; async-iterate the instance to consume them.

    Yields (event_type, token) tuples where event_type is "token" or "thinking".

    Two detection paths:
    - additional_kwargs: for API models that signal thinking out-of-band (Claude, OpenAI o-series)
    - State-machine buffer: for Ollama models that inline <thought>/<think> tags in the token stream
    """

    def __init__(
        self,
    ) -> None:
        super().__init__()
        self._queue: asyncio.Queue[StreamEvent | None] = asyncio.Queue()
        self._buf = ""
        self._thinking = False
        self._accumulated_content = ""

    @property
    def accumulated_content(self) -> str:
        return self._accumulated_content

    async def on_llm_new_token(self, token: str, **kwargs: Any) -> None:
        chunk = kwargs.get("chunk")
        msg = getattr(chunk, "message", None)
        extra = getattr(msg, "additional_kwargs", {}) if msg is not None else {}

        # log.debug(
        #     "chunk: token_len=%d extra_keys=%s",
        #     len(token),
        #     list(extra.keys()),
        # )

        # OpenRouter / reasoning models put the thinking delta in
        # additional_kwargs (`reasoning_content`, `thinking`, `reasoning`),
        # while `token` carries content text. A chunk may have one, the other,
        # or both. Empty deltas should not produce events.
        thinking_delta = ""
        for key in ("reasoning_content", "thinking", "reasoning"):
            val = extra.get(key)
            if isinstance(val, str) and val:
                thinking_delta = val
                # log.debug(f"Thinking Token key: {key}")
                break
        if thinking_delta:
            await self._queue.put(ThinkingEvent(content=thinking_delta))

        if token:
            if isinstance(token, list):
                # log.debug(f"Token is list of {type(token[0])}")
                # log.debug(
                #     "Token keys or content: %s",
                #     token[0].keys() if isinstance(token[0], dict) else token[0],
                # )
                inline_thinking = "".join(
                    p["text"]
                    for p in token
                    if isinstance(p, dict) and p.get("type") == "thinking" and "text" in p
                )
                if inline_thinking:
                    await self._queue.put(ThinkingEvent(content=inline_thinking))
                token = "".join(
                    p["text"]
                    for p in token
                    if isinstance(p, dict) and p.get("type") != "thinking" and "text" in p
                )
            self._buf += token
            await self._drain()

    async def _drain(self, flush_all: bool = False) -> None:

        while self._buf:
            tags = _CLOSE_TAGS if self._thinking else _OPEN_TAGS
            best_pos: int | None = None
            best_tag: str | None = None
            for tag in tags:
                idx = self._buf.find(tag)
                if idx != -1 and (best_pos is None or idx < best_pos):
                    best_pos = idx
                    best_tag = tag

            if best_tag is not None and best_pos is not None:
                if best_pos > 0:
                    Event = ThinkingEvent if self._thinking else TokenEvent
                    ev = Event(content=self._buf[:best_pos])
                    await self._queue.put(ev)
                    if isinstance(ev, TokenEvent):
                        self._accumulated_content += ev.content
                self._buf = self._buf[best_pos + len(best_tag) :]
                self._thinking = not self._thinking
            else:
                safe_len = len(self._buf) if flush_all else max(0, len(self._buf) - _MAX_TAG_LEN)
                if safe_len > 0:
                    Event = ThinkingEvent if self._thinking else TokenEvent
                    ev = Event(content=self._buf[:safe_len])
                    await self._queue.put(ev)
                    if isinstance(ev, TokenEvent):
                        self._accumulated_content += ev.content
                    self._buf = self._buf[safe_len:]
                break

    async def on_llm_end(self, response: Any, **kwargs: Any) -> None:
        await self._drain(flush_all=True)

    async def queue(self, item):
        await self._queue.put(item)

    async def __aiter__(self):
        while (item := await self._queue.get()) is not None:
            yield item


def _headings(path: Path) -> list[str]:
    return [line for line in path.read_text().splitlines() if line.startswith("#")]


def _tree(dir_path: Path, lines: list[str], prefix: str, depth: int, max_depth: int) -> None:
    if depth >= max_depth:
        return
    entries = sorted(dir_path.iterdir(), key=lambda p: (p.is_file(), p.name.lower()))
    for i, entry in enumerate(entries):
        connector = "└── " if i == len(entries) - 1 else "├── "
        extension = "    " if i == len(entries) - 1 else "│   "
        if entry.is_dir():
            lines.append(f"{prefix}{connector}{entry.name}/")
            _tree(entry, lines, prefix + extension, depth + 1, max_depth)
        elif entry.suffix == ".md":
            lines.append(f"{prefix}{connector}{entry.name}")
            for h in _headings(entry):
                lines.append(f"{prefix}{extension}  {h}")


@tool
def navigate_raw(
    path: Annotated[
        str, "Vault-relative path inside raw/ — a directory (e.g. '' or 'Semester 4') or a file"
    ] = "",
    *,
    config: Annotated[RunnableConfig, InjectedToolArg],
) -> str:
    """List files and folders inside the raw/ note directory.

    - Directory: returns an indented tree of subfolders and .md files (max depth 4),
      with each file's headings shown beneath it.
    - File: returns the heading structure of that specific note.
    """
    log.debug("tool[navigate_raw]: called path=%r", path)
    olw_config: Config = config["configurable"]["olw_config"]
    raw_dir = olw_config.vault / "raw"
    target = (raw_dir / path).resolve() if path else raw_dir.resolve()

    stream_writer = get_stream_writer()

    event = SilentEvent(message="Navigating...")

    stream_writer(event.model_dump())

    try:
        target.relative_to(raw_dir.resolve())
    except ValueError:
        log.debug("tool[navigate_raw]: rejected (outside raw/) path=%r", path)
        return "Error: path must be inside raw/"

    if not target.exists():
        log.debug("tool[navigate_raw]: not found path=%r", path)
        return f"Error: path does not exist: {path!r}"

    if target.is_file():
        if target.suffix != ".md":
            return f"Error: not a markdown file: {path!r}"
        headings = _headings(target)
        log.debug("tool[navigate_raw]: file mode path=%r headings=%d", path, len(headings))
        lines = [f"raw/{path}"] + [f"  {h}" for h in headings]
        return "\n".join(lines)

    label = f"raw/{path}" if path else "raw/"
    lines = [label]
    _tree(target, lines, prefix="", depth=0, max_depth=4)
    log.debug("tool[navigate_raw]: ok path=%r entries=%d", path, len(lines) - 1)
    return "\n".join(lines)


@tool
def write_note(
    path: Annotated[str, "Vault-relative path of the file to write (e.g. 'raw/NewNote.md')"],
    content: Annotated[str, "Full markdown content to write"],
    *,
    config: Annotated[RunnableConfig, InjectedToolArg],
) -> str:
    """Write or overwrite a markdown file in the vault.

    Only raw/ and wiki/ (excluding wiki/.drafts/, wiki/sources/, wiki/queries/) are writable.
    Parent directories are created automatically.
    """
    from obsidian_assistant.vault import atomic_write

    log.debug("tool[write_note]: called path=%r content_len=%d", path, len(content))
    tool_call = ToolCall(
        id=str(uuid.uuid4()),
        action="write_note",
        prompt=f"Do you approve creating or overwriting this file: {path}",
        path=path,
        content=content,
    )

    feedback = interrupt(tool_call.model_dump())

    status = feedback.get("status")
    if status == "rejected":
        reason = feedback.get("reason") or "none"
        log.debug("tool[write_note]: rejected by user path=%r reason=%s", path, reason)
        return f"Note '{path}' was rejected. Reason: {reason}"

    if status == "modified":
        modified = feedback.get("final_content")

        if modified is None:
            log.debug("tool[write_note]: modified status but no final_content path=%r", path)
            return "Error: modified status requires final_content"

        log.debug("tool[write_note]: user modified content path=%r new_len=%d", path, len(modified))
        content = modified

    elif status != "approved":
        log.debug("tool[write_note]: unknown status %r path=%r", status, path)
        return f"Error: unknown tool-call status {status!r}"

    olw_config: Config = config["configurable"]["olw_config"]
    vault = olw_config.vault
    target = (vault / path).resolve()
    try:
        rel = target.relative_to(vault.resolve())
    except ValueError:
        log.debug("tool[write_note]: rejected (outside vault) path=%r", path)
        return "Error: path must be inside vault"

    parts = rel.parts
    if not path.endswith(".md"):
        log.debug("tool[write_note]: rejected (non-md) path=%r", path)
        return "Error: only .md files are supported"

    if parts[0] == ".olw":
        log.debug("tool[write_note]: rejected (.olw) path=%r", path)
        return "Error: cannot write to .olw/"

    if parts[0] == "wiki" and len(parts) > 1 and parts[1] in (".drafts", "sources", "queries"):
        log.debug("tool[write_note]: rejected (protected wiki subdir) path=%r", path)
        return f"Error: cannot write to wiki/{parts[1]}/"

    target.parent.mkdir(parents=True, exist_ok=True)
    atomic_write(target, content)
    log.debug("tool[write_note]: ok path=%r bytes=%d", path, len(content))
    return f"Written: {path}"


def normalize(text: str) -> str:
    lines = [line.rstrip() for line in text.split("\n")]

    return "\n".join(lines)


def find_and_replace_lines(content: str, old_text: str, new_text: str):

    # 1. normalize both and find in normalized content
    norm_old = normalize(old_text)
    norm_content = normalize(content)
    norm_new = normalize(new_text)

    if norm_old not in norm_content:
        raise ValueError(f"Normalised old_text ({norm_old}) not found in file")

    if norm_content.count(norm_old) > 1:
        raise ValueError(f"Ambiguos match for normalised old text: {norm_old}")

    # 3. locate the original lines
    try:
        idx = norm_content.index(norm_old)
    except ValueError as e:
        raise ValueError(f"Old text: {norm_old} not found in {norm_content}") from e
    line_start = norm_content[:idx].count("\n")
    line_end = line_start + norm_old.count("\n")

    old_content = content.split("\n")
    new_lines = norm_new.split("\n")
    old_lines = norm_old.split("\n")

    new_content = old_content[:line_start]
    for i, line in enumerate(old_content[line_start : line_end + 1]):
        if i < len(new_lines):
            new_line = line.replace(old_lines[i], new_lines[i])
            new_content.append(new_line)

    if len(old_lines) < len(new_lines):
        lo = len(old_lines)
        new_content.extend(new_lines[lo:])

    new_content.extend(old_content[line_end + 1 :])

    return new_content, line_start, line_end


def generate_diff(original: str, modified: str, filename: str) -> str:
    return "".join(
        difflib.unified_diff(
            original.splitlines(keepends=True),
            modified.splitlines(keepends=True),
            fromfile=f"a/{filename}",
            tofile=f"b/{filename}",
        )
    )


@tool
def edit_note(
    path: Annotated[str, "The path of the file to edit e.g. (raw/my_note.md)"],
    edits: Annotated[list[Edit], "A list of the edits to make to the file."],
    config: Annotated[RunnableConfig, InjectedToolArg],
):
    """For each Edit the match of 'edit.old_text' in a file and replaces it with 'edit.new_text'
    In case there are more than one match in the file the edit fails. Example use:
    In the text : 'the ball is a good ball' to replace the first ball with ballon:
    edit.old_text = 'the ball', edit.new_text = 'the ballon'.
    If one edit cannot be applied the whole tool call fails"""

    @dataclass(frozen=True)
    class LineEdit:
        start_line: int
        end_line: int
        new_text: str
        old_text: str

    olw_config: Config = config["configurable"]["olw_config"]

    try:
        content = get_text(path, olw_config)
    except FileNotFoundError as e:
        return str(e)

    current = content

    errors: list[tuple[Edit, ValueError]] = []

    edits_applied = []

    for edit in edits:
        try:
            new_content, line_start, line_end = find_and_replace_lines(
                current, edit.old_text, edit.new_text
            )
            edits_applied.append(LineEdit(line_start, line_end, edit.new_text, edit.old_text))

            current = "\n".join(new_content)

        except ValueError as e:
            errors.append((edit, e))

    if errors:
        errors_str_list = [
            f"Edit: {edit.model_dump()} Failed. Reason: {error}" for edit, error in errors
        ]
        errors_str = "\n".join(errors_str_list)
        return f"Edits failed: {errors_str}"

    # diff_view = generate_html_diff(content, current, path)

    log.debug("tool[edit_note]: called path=%r content_len=%d", path, len(content))
    tool_call = ToolCall(
        id=str(uuid.uuid4()),
        action="edit_note",
        prompt=f"Do you approve editing this file: {path} ?",
        path=path,
        content=content,
        final_content=current,
    )

    feedback = interrupt(tool_call.model_dump())

    status = feedback.get("status")
    if status == "rejected":
        reason = feedback.get("reason") or "none"
        log.debug("tool[edit_note]: rejected by user path=%r reason=%s", path, reason)
        return f"Edits on note '{path}' were rejected. Reason: {reason}"

    if status == "modified":
        modified = feedback.get("final_content")

        if modified is None:
            log.debug("tool[edit_note]: modified status but no final_content path=%r", path)
            return "Error: modified status requires final_content"

        log.debug("tool[edit_note]: user modified content path=%r new_len=%d", path, len(modified))

        current = modified

    elif status != "approved":
        log.debug("tool[write_note]: unknown status %r path=%r", status, path)
        return f"Error: unknown tool-call status {status!r}"

    atomic_write(_resolve(path, olw_config), current)

    return f"Edited note: {path}: {
        'User modified edit new diffs' if status == 'modified' else 'diffs:'
    } {generate_diff(content, current, path)}"


@tool
def read_file(
    path: Annotated[str, "Vault-relative path of the file to read (e.g. 'raw/MyNote.md')"],
    start_line: Annotated[
        int | None, "1-based line number to start reading from (inclusive). Omit for beginning."
    ] = None,
    end_line: Annotated[
        int | None, "1-based line number to stop reading at (inclusive). Omit for end."
    ] = None,
    *,
    config: Annotated[RunnableConfig, InjectedToolArg],
) -> str:
    """Read the content of a markdown file, optionally limited to a line range.

    Returns lines prefixed with their 1-based line numbers so you can reference
    them precisely in follow-up edits. Use start_line / end_line to read only
    the section you need instead of loading the whole file.
    """
    log.debug("tool[read_file]: called path=%r start=%s end=%s", path, start_line, end_line)
    olw_config: Config = config["configurable"]["olw_config"]
    stream_writer = get_stream_writer()
    stream_writer(SilentEvent(message="Reading...").model_dump())

    resolved = _resolve(path, olw_config)
    if not resolved.exists():
        log.debug("tool[read_file]: not found path=%r", path)
        return f"Error: file not found: {path!r}"
    if not resolved.is_file():
        log.debug("tool[read_file]: not a file path=%r", path)
        return f"Error: path is not a file: {path!r}"

    lines = resolved.read_text().splitlines()
    total = len(lines)

    lo = max(1, start_line if start_line is not None else 1)
    hi = min(total, end_line if end_line is not None else total)

    if lo > total:
        return f"Error: start_line {lo} exceeds file length ({total} lines)"

    selected = lines[lo - 1 : hi]
    numbered = "\n".join(f"{lo + i}\t{line}" for i, line in enumerate(selected))
    log.debug("tool[read_file]: ok path=%r lines=%d-%d", path, lo, hi)
    return numbered


@tool
def grep(
    pattern: Annotated[str, "Regular expression to search for"],
    path: Annotated[
        str,
        "Vault-relative path to search — a file or directory (searched recursively). "
        "Defaults to the whole vault.",
    ] = "",
    context_lines: Annotated[
        int, "Number of lines to show before and after each match (like grep -C)"
    ] = 0,
    *,
    config: Annotated[RunnableConfig, InjectedToolArg],
) -> str:
    """Search for a regex pattern across markdown files in the vault.

    Returns matching lines with their file path and 1-based line number so you
    can jump straight to them with read_file. Set context_lines > 0 to include
    surrounding lines for each match.
    """
    log.debug("tool[grep]: called pattern=%r path=%r context=%d", pattern, path, context_lines)
    olw_config: Config = config["configurable"]["olw_config"]

    stream_writer = get_stream_writer()

    event = SilentEvent(message="Greping...")

    stream_writer(event.model_dump())

    try:
        compiled = re.compile(pattern)
    except re.error as e:
        return f"Error: invalid regex: {e}"

    root = _resolve(path, olw_config) if path else olw_config.vault

    if not root.exists():
        return f"Error: path does not exist: {path!r}"

    files: list[Path] = [root] if root.is_file() else sorted(root.rglob("*.md"))

    results: list[str] = []
    for file in files:
        rel = file.relative_to(olw_config.vault)
        lines = file.read_text().splitlines()
        match_indices = [i for i, ln in enumerate(lines) if compiled.search(ln)]
        if not match_indices:
            continue
        shown: set[int] = set()
        for mi in match_indices:
            for i in range(max(0, mi - context_lines), min(len(lines), mi + context_lines + 1)):
                shown.add(i)
        for i in sorted(shown):
            marker = ">" if compiled.search(lines[i]) else " "
            results.append(f"{rel}:{i + 1}{marker}{lines[i]}")
        if context_lines > 0:
            results.append("--")

    if not results:
        return "No matches found."

    log.debug("tool[grep]: ok pattern=%r matches=%d", pattern, len(results))
    return "\n".join(results)


_TOOLS = [navigate_raw, read_file, grep, write_note, edit_note, python_repl, ask_researcher]


def messages_to_lc(messages: list[Message]) -> list[BaseMessage]:
    """Convert custom Message objects to LangChain BaseMessages for graph input."""
    result: list[BaseMessage] = []
    for msg in messages:
        if msg.role == "user":
            result.append(HumanMessage(content=msg.content))
        elif msg.role == "assistant":
            result.append(AIMessage(content=msg.content))
        elif msg.role == "tool" and msg.result is not None:
            summary = (
                f"[Tool {msg.tool_action} on {msg.tool_path} — {msg.tool_status}] {msg.result}"
            )
            result.append(HumanMessage(content=summary))
    return result


def _resolve(path_str: str, olw_config: Config) -> Path:
    p = Path(path_str)
    return p if p.is_absolute() else olw_config.vault / p


def get_summary(path_str: str, olw_config: Config) -> str:
    path = _resolve(path_str, olw_config)
    if not path.exists():
        return ""
    summary = "\n".join(_headings(path))
    if path.is_file():
        summary_path = olw_config.wiki_dir / "sources" / path.name
        if summary_path.exists():
            post = frontmatter.load(str(summary_path))
            summary = post.content
        else:
            log.debug("get_summary: no summary found for file %s", path)
            return "\n".join(_headings(path))
    elif path.is_dir():
        for note in path.rglob("*.md"):
            summary_path = olw_config.wiki_dir / "sources" / note.name
            if not summary_path.exists():
                note_summary = "\n".join(_headings(note))
            else:
                note_summary = frontmatter.load(str(summary_path)).content
            # title = note_summary.metadata.get("title", "")
            summary += f"\n Summary for note {note}: \n{note_summary}\n"
    return summary


def get_text(path_str: str, olw_config: Config) -> str:
    path = _resolve(path_str, olw_config)
    content = ""
    if path.exists():
        if path.is_file():
            content = path.read_text()

        elif path.is_dir():
            for note in path.rglob("*.md"):
                note_content = frontmatter.load(str(note))
                title = note_content.metadata.get("title", "")
                content += f"\nFile {title}: \n{note_content.content}\n"
    else:
        raise FileNotFoundError(f"Path {path} does not exist")
    return content


async def get_context(state: AgentState, config: RunnableConfig) -> dict:
    log.debug(
        "get_context: current_file=%s context_keys=%s",
        state.get("current_file"),
        list((state.get("context") or {}).keys()),
    )
    olw_config: Config = config["configurable"]["olw_config"]  # type: ignore[index]

    curr_file: dict[str, str] = {"info": "No File Provided"}
    context: dict[str, str | list] = {}

    if state["current_file"]:
        path_str = list(state["current_file"].values())[0]
        path = _resolve(path_str, olw_config)
        curr_file = {"path": path_str, "content": "\n".join(_headings(path))}

    if state["context"]:
        for file_s in state["context"].values():
            if isinstance(file_s, str):
                context[file_s] = get_summary(file_s, olw_config)

            elif isinstance(file_s, list):
                for path in file_s:
                    context[path] = get_summary(path, olw_config)

    return {"current_file": curr_file, "context": context}


def _build_llm(cfg: Config, api_key: str | None = None):
    """Return a LangChain chat model, dispatching on the provider URL.

    Order: Ollama (by provider name) → OpenRouter → Google → Azure → default
    OpenAI-compatible. Each branch lazy-imports its langchain package so
    unrelated providers don't need to be installed.
    """
    provider = cfg.effective_provider
    model_name = cfg.models.heavy
    url = (provider.url or "").lower()
    log.debug(
        "_build_llm: provider.name=%s url=%s model=%s api_key=%s",
        provider.name,
        provider.url,
        model_name,
        "override" if api_key else "env",
    )

    if provider.name == "ollama":
        from langchain_ollama import ChatOllama

        log.debug("_build_llm: dispatch=ollama (provider.name match)")
        return ChatOllama(
            model=model_name,
            base_url=provider.url,
            num_ctx=provider.heavy_ctx,
        )

    if "openrouter.ai" in url:
        from langchain_openrouter import ChatOpenRouter

        resolved_key = api_key or os.environ.get("OPENROUTER_API_KEY", "")
        # ChatOpenRouter.timeout is in milliseconds (maps to SDK timeout_ms),
        # but provider.timeout is in seconds like every other branch.
        timeout_ms = int(provider.timeout * 1000)
        log.debug(
            "_build_llm: dispatch=openrouter (key_source=%s timeout_ms=%d)",
            "override" if api_key else "OPENROUTER_API_KEY" if resolved_key else "missing",
            timeout_ms,
        )
        return ChatOpenRouter(
            model=model_name,
            api_key=SecretStr(resolved_key),
            timeout=timeout_ms,
            streaming=True,
        )

    if "googleapis.com" in url or "generativelanguage.google" in url:
        from langchain_google_genai import ChatGoogleGenerativeAI

        resolved_key = api_key or os.environ.get("GOOGLE_API_KEY", "")
        log.debug(
            "_build_llm: dispatch=google (key_source=%s)",
            "override" if api_key else "GOOGLE_API_KEY" if resolved_key else "missing",
        )
        return ChatGoogleGenerativeAI(
            model=model_name,
            api_key=SecretStr(resolved_key),
            timeout=provider.timeout,
            streaming=True,
        )

    if "azure.com" in url:
        from langchain_openai import AzureChatOpenAI

        resolved_key = api_key or os.environ.get("AZURE_OPENAI_API_KEY", "")
        log.debug(
            "_build_llm: dispatch=azure (api_version=%s key_source=%s)",
            provider.azure_api_version,
            "override" if api_key else "AZURE_OPENAI_API_KEY" if resolved_key else "missing",
        )
        return AzureChatOpenAI(
            azure_deployment=model_name,
            azure_endpoint=provider.url,
            api_version=provider.azure_api_version,
            api_key=SecretStr(resolved_key),
            timeout=provider.timeout,
            streaming=True,
        )

    from langchain_openai import ChatOpenAI

    resolved_key = api_key or os.environ.get("OPENAI_API_KEY", "")
    log.debug(
        "_build_llm: dispatch=openai (default, key_source=%s)",
        "override" if api_key else "OPENAI_API_KEY" if resolved_key else "missing",
    )
    return ChatOpenAI(
        model=model_name,
        base_url=provider.url,
        api_key=SecretStr(resolved_key),
        timeout=provider.timeout,
        streaming=True,
    )


def _extract_thinking(response: Any) -> tuple[str | None, str]:
    """Return (thinking, content) from an LLM response.

    Checks additional_kwargs first (Claude / OpenAI reasoning models), then
    falls back to stripping <think>...</think> tags from the content text
    (Qwen, DeepSeek, and similar models that inline thinking in the output).
    """
    raw = response.content
    if isinstance(raw, list):
        content = "".join(p["text"] for p in raw if isinstance(p, dict) and "text" in p)
    else:
        content = raw if isinstance(raw, str) else str(raw)

    addidtional_kwrgs = response.additional_kwargs or {}
    thinking = addidtional_kwrgs.get("thinking") or addidtional_kwrgs.get("reasoning_content")
    if thinking:
        return str(thinking), content

    _think_re = re.compile(r"<(?:think|thought)>(.*?)</(?:think|thought)>", re.DOTALL)
    blocks = _think_re.findall(content)
    if blocks:
        thinking = "\n".join(b.strip() for b in blocks) or None
        content = _think_re.sub("", content).strip()
        return thinking, content

    return None, content


async def generate(state: AgentState, config: RunnableConfig) -> dict:
    """LangGraph node: call the configured LLM, streaming tokens via config callbacks."""
    olw_config: Config = config["configurable"]["olw_config"]  # type: ignore[index]
    api_key_override: str | None = config["configurable"].get("api_key_override")  # type: ignore[union-attr]
    log.info("generate: invoking LLM with %d messages", len(state["messages"]))
    llm = _build_llm(olw_config, api_key=(api_key_override))

    system_parts: list[str] = []
    if SYSTEM_INSTRUCTIONS:
        system_parts.append(SYSTEM_INSTRUCTIONS)

    if state["current_file"] and "content" in state["current_file"]:
        cf = state["current_file"]
        system_parts.append(
            f"Current file Outline/Headings: ({cf.get('path', '')}):\n{cf['content']}"
        )

    if state["context"]:
        summary_lines = [
            f"[{path}]: {summary}"
            for path, summary in state["context"].items()
            if isinstance(summary, str)
        ]
        if summary_lines:
            system_parts.append("Related notes:\n" + "\n".join(summary_lines))

    lc_messages: list[BaseMessage] = []
    if system_parts:
        lc_messages.append(SystemMessage(content="\n\n".join(system_parts)))
    lc_messages.extend(state["messages"])

    llm_with_tools = llm.bind_tools(_TOOLS)
    # config carries callbacks down to the LLM, triggering on_llm_new_token per token.
    response = await llm_with_tools.ainvoke(lc_messages, config=config)
    thinking, content = _extract_thinking(response)
    log.info(
        "generate: LLM responded (len=%d, thinking=%s, tool_calls=%d)",
        len(content),
        thinking is not None,
        len(response.tool_calls),
    )

    if thinking:
        response = AIMessage(
            content=content,
            additional_kwargs={**response.additional_kwargs, "thinking": thinking},
            tool_calls=response.tool_calls,
            id=response.id,
        )
    return {"messages": [response]}


async def build_graph(db_path: Path):
    """Compile and return the chat graph.

    Invoke at runtime::

        cb = TokenStreamCallback()
        graph = await build_graph(db_path)
        await graph.ainvoke(
            initial_state,
            config={"configurable": {"olw_config": cfg}, "callbacks": [cb]},
        )
        async for token in cb:
            yield token
    """

    connection = await aiosqlite.connect(db_path)
    checkpointer = AsyncSqliteSaver(conn=connection)
    # pyrefly: ignore [bad-specialization]
    graph = StateGraph(AgentState)
    graph.add_node("get_context", get_context)
    graph.add_node("generate", generate)
    graph.add_node("tools", ToolNode(_TOOLS))
    graph.add_edge(START, "get_context")
    graph.add_edge("get_context", "generate")
    graph.add_conditional_edges("generate", tools_condition)
    graph.add_edge("tools", "generate")
    return graph.compile(checkpointer=checkpointer)
