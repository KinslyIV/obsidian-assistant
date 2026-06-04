from __future__ import annotations

import contextlib
import io
import logging
import traceback
import uuid
import warnings
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeoutError
from typing import Annotated, Any

from langchain_core.tools import tool
from langgraph.types import interrupt

from ..models import ToolCall

log = logging.getLogger(__name__)


# ── Persistent REPL state ──────────────────────────────────────────────────────
_NAMESPACE: dict[str, Any] = {}


def _make_namespace() -> dict[str, Any]:
    import builtins
    return {"__builtins__": builtins}


def _run(code: str, ns: dict[str, Any]) -> tuple[str, str]:
    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
            exec(compile(code, "<repl>", "exec"), ns)  # noqa: S102
    except SystemExit as e:
        stderr_buf.write(f"SystemExit({e.code})\n")
    except Exception:
        traceback.print_exc(file=stderr_buf)
    return stdout_buf.getvalue(), stderr_buf.getvalue()


# ── Tool ───────────────────────────────────────────────────────────────────────

@tool
def python_repl(
    code: Annotated[str, "Python code to execute"],
    reset: Annotated[bool, "Clear all session state before executing"] = False,
    timeout: Annotated[float, "Execution time limit in seconds (1–60, default 15)"] = 15.0,
) -> str:
    """Execute Python code in a persistent REPL.

    Variables and imports survive across calls within the same session.
    All modules are available including os, subprocess, pathlib, etc.
    Available libraries include docling (PDF/document conversion) and standard
    data-science packages (e.g. json, math, statistics, datetime, re).

    Set reset=True to wipe all session state before running.
    On timeout the session state is automatically cleared.
    """
    global _NAMESPACE

    timeout = min(max(1.0, timeout), 60.0)

    if not code.strip():
        return "# No code provided"

    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        try:
            compile(code, "<repl>", "exec")
        except SyntaxError as e:
            return f"SyntaxError: {e}"

    tool_call = ToolCall(
        id=str(uuid.uuid4()),
        action="python_repl",
        prompt="Do you approve executing this code?",
        path="",
        content=code,
    )
    feedback = interrupt(tool_call.model_dump())

    status = feedback.get("status")
    if status == "rejected":
        reason = feedback.get("reason") or "none"
        log.debug("tool[python_repl]: rejected reason=%s", reason)
        return f"Execution rejected. Reason: {reason}"

    if status == "modified":
        modified = feedback.get("final_content")
        if not modified:
            return "Error: modified status requires final_content"
        log.debug("tool[python_repl]: user modified code")
        code = modified

    elif status != "approved":
        return f"Error: unknown status {status!r}"

    if reset or not _NAMESPACE:
        _NAMESPACE = _make_namespace()
        if reset:
            log.debug("tool[python_repl]: state reset")

    ns = _NAMESPACE
    log.debug("tool[python_repl]: running %d chars (timeout=%.1fs)", len(code), timeout)

    executor = ThreadPoolExecutor(max_workers=1)
    future = executor.submit(_run, code, ns)
    try:
        stdout, stderr = future.result(timeout=timeout)
        executor.shutdown(wait=False)
    except FuturesTimeoutError:
        executor.shutdown(wait=False)
        _NAMESPACE = _make_namespace()
        log.warning("tool[python_repl]: timed out after %.1fs — state reset", timeout)
        return f"Error: timed out after {timeout:.0f}s. Session state has been reset."

    parts: list[str] = []
    if stdout:
        parts.append(stdout.rstrip())
    if stderr:
        parts.append(f"[stderr]\n{stderr.rstrip()}")
    if not parts:
        parts.append("# (no output)")

    log.debug("tool[python_repl]: done stdout=%d stderr=%d", len(stdout), len(stderr))
    return "\n".join(parts)
