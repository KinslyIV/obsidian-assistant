from __future__ import annotations

import builtins
import io
import logging
import traceback
import uuid
import warnings
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FuturesTimeoutError
from pathlib import Path
from typing import Annotated, Any

from langchain_core.runnables import RunnableConfig
from langchain_core.tools import InjectedToolArg, tool
from langgraph.types import interrupt
from RestrictedPython import PrintCollector, compile_restricted, safe_builtins
from RestrictedPython.Eval import default_guarded_getitem
from RestrictedPython.Guards import (
    full_write_guard,
    guarded_iter_unpack_sequence,
    guarded_unpack_sequence,
    safer_getattr,
)

from ..models import ToolCall

log = logging.getLogger(__name__)

# ── Blocked module list ────────────────────────────────────────────────────────
_BLOCKED_MODULES: frozenset[str] = frozenset({
    # System / process
    "os", "sys", "subprocess", "signal", "resource", "syslog",
    "pty", "tty", "termios", "fcntl", "mmap",
    "winreg", "msvcrt",
    # Network
    "socket", "ssl", "select", "selectors",
    "http", "urllib", "ftplib", "smtplib", "imaplib",
    "poplib", "xmlrpc", "telnetlib",
    "asyncio", "concurrent",
    # Unsafe serialisation
    "pickle", "shelve", "marshal",
    # FFI / native
    "ctypes", "cffi", "cython",
    # Dynamic import machinery
    "importlib", "imp", "zipimport",
    # Concurrency (prevents timeout bypass)
    "multiprocessing", "threading", "_thread",
    # Memory / internals
    "gc", "weakref", "_io",
    # Filesystem
    "pathlib", "glob", "fnmatch", "shutil", "tempfile",
    "zipfile", "tarfile",
    # Code generation / reflection
    "code", "codeop", "dis", "ast", "inspect",
    "tokenize", "compileall", "py_compile",
    "site",
    # Package installation
    "pip", "setuptools", "pkg_resources", "distutils",
})


def _inplacevar_(op: str, x: Any, y: Any) -> Any:
    """Guard for augmented assignment (x += y, x -= y, …)."""
    _ops: dict[str, Any] = {
        "+=": lambda a, b: a + b,
        "-=": lambda a, b: a - b,
        "*=": lambda a, b: a * b,
        "/=": lambda a, b: a / b,
        "//=": lambda a, b: a // b,
        "%=": lambda a, b: a % b,
        "**=": lambda a, b: a**b,
        "&=": lambda a, b: a & b,
        "|=": lambda a, b: a | b,
        "^=": lambda a, b: a ^ b,
        "<<=": lambda a, b: a << b,
        ">>=": lambda a, b: a >> b,
    }
    if op not in _ops:
        raise NotImplementedError(f"Unsupported operator: {op}")
    return _ops[op](x, y)


def _make_import() -> Any:
    _original = builtins.__import__

    def _import(name: str, *args: Any, **kwargs: Any) -> Any:
        if name.split(".")[0] in _BLOCKED_MODULES:
            raise ImportError(f"Import of '{name}' is blocked in the sandbox")
        return _original(name, *args, **kwargs)

    return _import


def _make_open(vault_root: Path | None) -> Any:
    vault_abs = vault_root.resolve() if vault_root is not None else None
    _real_open = open

    def _guarded_open(file: Any, mode: str = "r", *args: Any, **kwargs: Any) -> Any:
        if any(c in mode for c in "wax+"):
            if vault_abs is None:
                raise PermissionError("Write operations are not available (no vault configured)")
            target = Path(file) if isinstance(file, str) else Path(str(file))
            if not target.is_absolute():
                target = vault_abs / target
            target = target.resolve()
            try:
                target.relative_to(vault_abs)
            except ValueError:
                raise PermissionError(f"Write outside vault is not allowed: {file!r}")
            target.parent.mkdir(parents=True, exist_ok=True)
            return _real_open(target, mode, *args, **kwargs)
        return _real_open(file, mode, *args, **kwargs)

    return _guarded_open


def _make_namespace(vault_root: Path | None = None) -> dict[str, Any]:
    safe_b = dict(safe_builtins)
    safe_b["__import__"] = _make_import()
    safe_b["open"] = _make_open(vault_root)
    # safe_builtins intentionally omits these common names
    safe_b.update({
        "print": print,
        "sum": sum, "min": min, "max": max,
        "any": any, "all": all,
        "enumerate": enumerate, "map": map, "filter": filter,
        "next": next, "iter": iter,
        "list": list, "dict": dict, "set": set, "frozenset": frozenset,
        "hasattr": hasattr,
    })
    return {
        "__builtins__": safe_b,
        "_print_": PrintCollector,
        "_getiter_": iter,
        "_getitem_": default_guarded_getitem,
        "_getattr_": safer_getattr,
        "_write_": full_write_guard,
        "_inplacevar_": _inplacevar_,
        "_unpack_sequence_": guarded_unpack_sequence,
        "_iter_unpack_sequence_": guarded_iter_unpack_sequence,
        "_apply_": lambda f, *a, **kw: f(*a, **kw),
    }


# ── Persistent REPL state ──────────────────────────────────────────────────────
_NAMESPACE: dict[str, Any] = {}


def _run(code: str, ns: dict[str, Any]) -> tuple[str, str]:
    stderr_buf = io.StringIO()

    # compile_restricted warns when print is used but 'printed' is never read;
    # we read output via ns['_print']() instead, so suppress that warning.
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        try:
            byte_code = compile_restricted(code, filename="<repl>", mode="exec")
        except SyntaxError as e:
            return "", f"SyntaxError: {e}\n"

    # Each exec creates a fresh _print instance; clear any stale one first so
    # we don't surface output from a previous call when there is no new print.
    ns.pop("_print", None)

    try:
        exec(byte_code, ns)  # noqa: S102
    except SystemExit as e:
        return ns.get("_print", PrintCollector(None))(), f"SystemExit({e.code})\n"
    except Exception:
        traceback.print_exc(file=stderr_buf)

    collector = ns.get("_print")
    stdout = collector() if collector is not None else ""
    return stdout, stderr_buf.getvalue()


# ── Tool ───────────────────────────────────────────────────────────────────────

@tool
def python_repl(
    code: Annotated[str, "Python code to execute"],
    reset: Annotated[bool, "Clear all session state before executing"] = False,
    timeout: Annotated[float, "Execution time limit in seconds (1–60, default 15)"] = 15.0,
    *,
    config: Annotated[RunnableConfig, InjectedToolArg],
) -> str:
    """Execute Python code in a persistent sandboxed REPL.

    Variables and imports survive across calls within the same session.
    RestrictedPython enforces sandboxing: dunder attribute access and dangerous
    patterns are blocked at compile time. Dangerous modules (os, subprocess,
    socket, threading, importlib, ctypes …) are blocked at import time.
    Package installation is blocked.

    open() is available: reads from any path, writes only inside the vault.

    Available libraries include docling (PDF/document conversion) and standard
    data-science packages (e.g. json, math, statistics, datetime, re).

    Set reset=True to wipe all session state before running.
    On timeout the session state is automatically cleared.
    """
    global _NAMESPACE

    timeout = min(max(1.0, timeout), 60.0)

    if not code.strip():
        return "# No code provided"

    # Catch syntax errors before asking the user for approval.
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", SyntaxWarning)
        try:
            compile_restricted(code, filename="<repl>", mode="exec")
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

    olw_config = (config.get("configurable") or {}).get("olw_config")
    vault_root: Path | None = olw_config.vault if olw_config is not None else None

    if reset:
        _NAMESPACE = _make_namespace(vault_root)
        log.debug("tool[python_repl]: state reset")

    if not _NAMESPACE:
        _NAMESPACE = _make_namespace(vault_root)
    else:
        # Re-inject guards in case user code overwrote them
        _NAMESPACE.setdefault("_print_", PrintCollector)
        _NAMESPACE.setdefault("_getiter_", iter)
        _NAMESPACE.setdefault("_getitem_", default_guarded_getitem)
        _NAMESPACE.setdefault("_getattr_", safer_getattr)
        _NAMESPACE.setdefault("_write_", full_write_guard)
        _NAMESPACE.setdefault("_inplacevar_", _inplacevar_)
        _NAMESPACE.setdefault("_unpack_sequence_", guarded_unpack_sequence)
        _NAMESPACE.setdefault("_iter_unpack_sequence_", guarded_iter_unpack_sequence)
        _NAMESPACE.setdefault("_apply_", lambda f, *a, **kw: f(*a, **kw))
        # Always overwrite so vault_root stays current and user code can't poison it
        _NAMESPACE["__builtins__"]["open"] = _make_open(vault_root)

    ns = _NAMESPACE
    log.debug("tool[python_repl]: running %d chars (timeout=%.1fs)", len(code), timeout)

    executor = ThreadPoolExecutor(max_workers=1)
    future = executor.submit(_run, code, ns)
    try:
        stdout, stderr = future.result(timeout=timeout)
        executor.shutdown(wait=False)
    except FuturesTimeoutError:
        executor.shutdown(wait=False)
        _NAMESPACE = _make_namespace(vault_root)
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
