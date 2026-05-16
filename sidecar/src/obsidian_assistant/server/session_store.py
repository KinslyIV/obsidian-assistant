from __future__ import annotations

import json
import logging
import re
from datetime import datetime
from pathlib import Path

import frontmatter

from obsidian_assistant.models import (
    AssistantMessage,
    ChatContext,
    CommandMessage,
    Message,
    SessionSummary,
    ToolMessage,
    UserMessage,
)

log = logging.getLogger(__name__)

_HEADER_RE = re.compile(r"^\*\*(User|Assistant(?:\s+\(partial\))?|Command|Tool)\*\* · (.+)$")
_MSG_ID_RE = re.compile(r"^<!-- id: (.+) -->$")
_CTX_COMMENT_RE = re.compile(r"^<!-- context (.+) -->$")
_TOOL_FIELD_RE = re.compile(r"^- \*\*(Action|Path|Status):\*\* (.+)$")
_TOOL_ORIGINAL_CALLOUT = "> [!quote]- Original content"
_TOOL_FINAL_CALLOUT = "> [!quote]- Final content"
_TOOL_REASON_CALLOUT = "> [!warning]- Reason"
_TOOL_RESULT_CALLOUT = "> [!info]- Result"


def _now_iso() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _to_unix(iso: str) -> int:
    try:
        return int(datetime.fromisoformat(iso).timestamp())
    except Exception:
        return 0


def _slug(text: str) -> str:
    text = text[:50].lower()
    text = re.sub(r"[^a-z0-9\s-]", "", text)
    text = re.sub(r"\s+", "-", text.strip())
    return text or "session"


def _unique_path(chat_dir: Path, date_str: str, slug: str) -> Path:
    base = f"{date_str}-{slug}"
    candidate = chat_dir / f"{base}.md"
    if not candidate.exists():
        return candidate
    n = 2
    while True:
        candidate = chat_dir / f"{base}-{n}.md"
        if not candidate.exists():
            return candidate
        n += 1


_THINKING_CALLOUT = "> [!note]- Thinking"


def _strip_callout_lines(lines: list[str]) -> str:
    """Strip leading `> ` (or `>`) from callout body lines, preserving content."""
    out: list[str] = []
    for line in lines:
        if line.startswith("> "):
            out.append(line[2:])
        elif line.startswith(">"):
            out.append(line[1:])
        else:
            out.append(line)
    return "\n".join(out).strip()


def _extract_callout(block_lines: list[str], header: str) -> tuple[str | None, list[str]]:
    """Find a callout starting with `header` and return (body, lines_minus_callout).

    Body lines are those starting with `>` directly after the header line; the
    returned lines list has the entire callout (header + body) removed.
    """
    for i, line in enumerate(block_lines):
        if line.strip() == header:
            j = i + 1
            while j < len(block_lines) and block_lines[j].startswith(">"):
                j += 1
            body = _strip_callout_lines(block_lines[i + 1 : j]) or None
            remaining = block_lines[:i] + block_lines[j:]
            return body, remaining
    return None, block_lines


def _parse_thinking(block_lines: list[str]) -> tuple[str | None, str]:
    """Extract > [!note]- Thinking callout from start of message body lines."""
    start = 0
    while start < len(block_lines) and not block_lines[start].strip():
        start += 1

    if start < len(block_lines) and block_lines[start].strip() == _THINKING_CALLOUT:
        end = start + 1
        while end < len(block_lines) and block_lines[end].startswith(">"):
            end += 1
        thinking = _strip_callout_lines(block_lines[start + 1 : end]) or None
        rest = block_lines[end:]
        return thinking, "\n".join(rest).strip()

    return None, "\n".join(block_lines).strip()


def _count_user_messages(file_path: Path) -> int:
    count = 0
    try:
        for line in file_path.read_text(encoding="utf-8").splitlines():
            if line.startswith("**User** ·") and _HEADER_RE.match(line):
                count += 1
    except Exception:
        pass
    return count


def _parse_body(body: str) -> list[Message]:
    lines = body.splitlines()

    # Collect (line_index, role_raw, timestamp_str) for all headers
    headers: list[tuple[int, str, str]] = []
    for i, line in enumerate(lines):
        m = _HEADER_RE.match(line)
        if m:
            headers.append((i, m.group(1), m.group(2)))

    messages: list[Message] = []

    for h_pos, (line_idx, role_raw, ts_str) in enumerate(headers):
        next_line = headers[h_pos + 1][0] if h_pos + 1 < len(headers) else len(lines)
        block_lines = lines[line_idx + 1 : next_line]

        # Strip trailing blank lines and --- separator
        while block_lines and block_lines[-1].strip() in ("---", ""):
            block_lines.pop()

        # Extract LangGraph message ID from first line if present (new format),
        # fall back to positional ID for files written before this change.
        msg_id = f"msg-{len(messages) + 1:03d}"
        if block_lines:
            id_match = _MSG_ID_RE.match(block_lines[0].strip())
            if id_match:
                msg_id = id_match.group(1)
                block_lines = block_lines[1:]

        timestamp = _to_unix(ts_str.strip())

        if role_raw.startswith("Assistant"):
            is_partial = "(partial)" in role_raw
            thinking, content = _parse_thinking(block_lines)
            messages.append(
                AssistantMessage(
                    id=msg_id,
                    content=content,
                    timestamp=timestamp,
                    thinking=thinking,
                    partial=is_partial,
                )
            )
        elif role_raw == "User":
            context: ChatContext | None = None
            if block_lines:
                m = _CTX_COMMENT_RE.match(block_lines[-1])
                if m:
                    try:
                        context = ChatContext(**json.loads(m.group(1)))
                    except Exception:
                        pass
                    block_lines = block_lines[:-1]
            content = "\n".join(block_lines).strip()
            messages.append(
                UserMessage(
                    id=msg_id,
                    content=content,
                    timestamp=timestamp,
                    context=context,
                )
            )
        elif role_raw == "Tool":
            messages.append(_parse_tool_block(msg_id, timestamp, block_lines))
        else:  # Command
            messages.append(
                CommandMessage(
                    id=msg_id,
                    content="\n".join(block_lines).strip(),
                    timestamp=timestamp,
                    command="",
                    command_id="",
                    command_status="completed",
                )
            )

    return messages


def _parse_tool_block(msg_id: str, timestamp: int, block_lines: list[str]) -> ToolMessage:
    """Parse a Tool message block: bullet preamble + Original/Final/Reason callouts."""
    # Pull out the three optional callouts in any order.
    original, block_lines = _extract_callout(block_lines, _TOOL_ORIGINAL_CALLOUT)
    final, block_lines = _extract_callout(block_lines, _TOOL_FINAL_CALLOUT)
    reason, block_lines = _extract_callout(block_lines, _TOOL_REASON_CALLOUT)
    result, block_lines = _extract_callout(block_lines, _TOOL_RESULT_CALLOUT)

    # Remaining lines should hold the bullet preamble.
    fields: dict[str, str] = {}
    for line in block_lines:
        m = _TOOL_FIELD_RE.match(line.strip())
        if m:
            fields[m.group(1).lower()] = m.group(2).strip()

    action = fields.get("action", "write_note")
    if action not in ("write_note", "edit_note", "python_repl"):
        action = "write_note"
    status = fields.get("status", "approved")
    if status not in ("approved", "rejected", "modified"):
        status = "approved"

    return ToolMessage(
        id=msg_id,
        content=original or "",
        timestamp=timestamp,
        tool_action=action,  # type: ignore[arg-type]
        tool_path=fields.get("path", ""),
        tool_status=status,  # type: ignore[arg-type]
        tool_final_content=final,
        tool_reason=reason,
        result=result,
    )


def _quote_block(text: str) -> list[str]:
    """Format `text` as Obsidian callout body — each line prefixed with `> `."""
    return [f"> {line}" for line in text.splitlines()]


def _build_message_block(message: Message) -> str:
    ts = datetime.fromtimestamp(message.timestamp).isoformat(timespec="seconds")
    if isinstance(message, AssistantMessage) and message.partial:
        role_label = "Assistant (partial)"
    else:
        role_label = {
            "user": "User",
            "assistant": "Assistant",
            "command": "Command",
            "tool": "Tool",
        }[message.role]
    lines: list[str] = [f"**{role_label}** · {ts}", f"<!-- id: {message.id} -->", ""]

    if isinstance(message, AssistantMessage):
        if message.thinking:
            lines += [_THINKING_CALLOUT, *_quote_block(message.thinking), ""]
        lines.append(message.content)

    elif isinstance(message, UserMessage):
        lines.append(message.content)
        if message.context:
            ctx = message.context
            if ctx.current_file or ctx.attached_files or ctx.attached_folders:
                lines += ["", f"<!-- context {json.dumps(ctx.model_dump())} -->"]

    elif isinstance(message, ToolMessage):
        # write_note+modified: only final content matters; edit_note: always keep both
        original = (
            message.tool_final_content
            if message.tool_action == "write_note"
            and message.tool_status == "modified"
            and message.tool_final_content is not None
            else message.content
        )
        lines += [
            f"- **Action:** {message.tool_action}",
            f"- **Path:** {message.tool_path}",
            f"- **Status:** {message.tool_status}",
            "",
            _TOOL_ORIGINAL_CALLOUT,
            *_quote_block(original),
        ]
        if message.tool_action == "edit_note" and message.tool_final_content is not None:
            lines += ["", _TOOL_FINAL_CALLOUT, *_quote_block(message.tool_final_content)]
        if message.tool_reason:
            lines += ["", _TOOL_REASON_CALLOUT, *_quote_block(message.tool_reason)]
        if message.result:
            lines += ["", _TOOL_RESULT_CALLOUT, *_quote_block(message.result)]

    else:  # CommandMessage
        lines.append(message.content)

    lines += ["", "---", ""]
    return "\n".join(lines)


# ── Public API ────────────────────────────────────────────────────────────────


def list_sessions(vault: Path) -> list[SessionSummary]:
    chat_dir = vault / "chat"
    if not chat_dir.exists():
        return []

    summaries: list[SessionSummary] = []
    for md_file in chat_dir.glob("*.md"):
        try:
            post = frontmatter.load(str(md_file))
        except Exception:
            continue
        session_id = post.metadata.get("session_id")
        if not session_id:
            continue
        summaries.append(
            SessionSummary(
                session_id=str(session_id),
                topic=str(post.metadata.get("topic", "")),
                created_at=_to_unix(str(post.metadata.get("created_at", ""))),
                updated_at=_to_unix(str(post.metadata.get("updated_at", ""))),
                message_count=_count_user_messages(md_file),
            )
        )

    summaries.sort(key=lambda s: s.updated_at, reverse=True)
    return summaries


def find_session_file(vault: Path, session_id: str) -> Path | None:
    chat_dir = vault / "chat"
    if not chat_dir.exists():
        return None
    for md_file in chat_dir.glob("*.md"):
        try:
            post = frontmatter.load(str(md_file))
        except Exception:
            continue
        if str(post.metadata.get("session_id", "")) == session_id:
            return md_file
    return None


def get_session(vault: Path, session_id: str) -> list[Message] | None:
    chat_dir = vault / "chat"
    if not chat_dir.exists():
        return None

    for md_file in chat_dir.glob("*.md"):
        try:
            post = frontmatter.load(str(md_file))
        except Exception:
            continue
        if str(post.metadata.get("session_id", "")) == session_id:
            return _parse_body(post.content)

    return None


def create_session(vault: Path, session_id: str) -> Path:
    chat_dir = vault / "chat"
    chat_dir.mkdir(parents=True, exist_ok=True)

    now = _now_iso()
    date_str = now[:10]
    path = _unique_path(chat_dir, date_str, "session")

    post = frontmatter.Post(
        content="",
        session_id=session_id,
        created_at=now,
        updated_at=now,
        topic="",
    )
    path.write_text(frontmatter.dumps(post) + "\n", encoding="utf-8")
    log.info("session created: %s → %s", session_id, path.name)
    return path


def append_message(file_path: Path, message: Message) -> None:
    block = _build_message_block(message)

    post = frontmatter.load(str(file_path))
    post.content = (post.content or "") + "\n" + block
    post.metadata["updated_at"] = _now_iso()

    if message.role == "user" and not post.metadata.get("topic"):
        post.metadata["topic"] = message.content[:50]

    file_path.write_text(frontmatter.dumps(post) + "\n", encoding="utf-8")
    log.debug("appended %s message to %s", message.role, file_path.name)


def delete_session(vault: Path, session_id: str) -> bool:
    chat_dir = vault / "chat"
    if not chat_dir.exists():
        return False

    for md_file in chat_dir.glob("*.md"):
        try:
            post = frontmatter.load(str(md_file))
        except Exception:
            continue
        if str(post.metadata.get("session_id", "")) == session_id:
            md_file.unlink()
            return True

    return False
