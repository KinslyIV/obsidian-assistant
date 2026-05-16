from __future__ import annotations

import asyncio
import logging
import os
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from langchain_core.messages import AIMessage as LCAIMessage
from langchain_core.messages import HumanMessage as LCHumanMessage
from langchain_core.messages import ToolMessage as LCToolMessage
from langchain_core.runnables import RunnableConfig
from langgraph.graph.state import CompiledStateGraph
from langgraph.types import Command
from pydantic import TypeAdapter

from obsidian_llm_wiki.config import Config
from obsidian_llm_wiki.global_config import load_global_config
from obsidian_llm_wiki.models import (
    AssistantMessage,
    CanceledEvent,
    ChatContext,
    CommandRequest,
    CommandStartResponse,
    CommandStatusResponse,
    CreateSessionResponse,
    DoneEvent,
    ErrorEvent,
    Message,
    ModelRequest,
    SessionSummary,
    ToolCall,
    ToolCallEvent,
    ToolMessage,
    ToolResultEvent,
    UserMessage,
)
from obsidian_llm_wiki.pipeline.chat import StreamCallback, build_graph

from . import command_runner, session_store, watcher_manager

log = logging.getLogger(__name__)

_tool_call_adapter: TypeAdapter[ToolCall] = TypeAdapter(ToolCall)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logging.basicConfig(
        level=logging.DEBUG,
        format="%(levelname)s:%(name)s: %(message)s",
        force=True,
    )

    from obsidian_llm_wiki.cli import _load_config
    from obsidian_llm_wiki.client_factory import build_client
    from obsidian_llm_wiki.state import StateDB

    vault_str = os.environ.get("OLW_VAULT")
    config: Config = _load_config(vault_str)
    client = build_client(config)
    db = StateDB(config.state_db_path)

    (config.vault / "chat").mkdir(parents=True, exist_ok=True)

    app.state.config = config
    app.state.original_config = config
    app.state.client = client
    app.state.db = db
    app.state.graph = await build_graph(config.state_db_path)
    app.state.api_key_override = None

    yield

    db.close()


app = FastAPI(lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── /health ───────────────────────────────────────────────────────────────────


@app.get("/health")
async def health():
    return {"status": "ok"}


# ── /model ────────────────────────────────────────────────────────────────────


@app.post("/model")
async def set_model(
    body: ModelRequest, request: Request, authorization: str | None = Header(default=None)
):
    from obsidian_llm_wiki.client_factory import build_client

    if body.model == "default":
        request.app.state.config = request.app.state.original_config
        request.app.state.client = build_client(request.app.state.original_config)
        global_cfg = load_global_config()
        request.app.state.api_key_override = global_cfg.api_key if global_cfg else ""
        log.info("model reset to defaults")
        return {"ok": True}

    api_key: str | None = None
    if authorization and authorization.lower().startswith("bearer "):
        api_key = authorization[7:]

    config = request.app.state.original_config
    patched_models = config.models.model_copy(update={"fast": body.model, "heavy": body.model})
    effective = config.effective_provider
    patched_provider = effective.model_copy(update={"url": body.url, "name": "custom"})
    patched_config = config.model_copy(
        update={"models": patched_models, "provider": patched_provider}
    )

    request.app.state.config = patched_config
    request.app.state.client = build_client(patched_config, api_key=api_key)
    request.app.state.api_key_override = api_key
    log.info("model set to %s with url: %s", body.model, body.url)
    return {"ok": True}


# ── /models ───────────────────────────────────────────────────────────────────


@app.get("/models")
async def list_models(
    request: Request,
    api_url: str | None = None,
    authorization: str | None = Header(default=None),
):
    config = request.app.state.config

    api_key: str | None = None
    if authorization and authorization.lower().startswith("bearer "):
        api_key = authorization[7:]

    from obsidian_llm_wiki.client_factory import build_client

    if api_url:
        patched_provider = config.effective_provider.model_copy(
            update={"url": api_url, "name": "custom"}
        )
        config = config.model_copy(update={"provider": patched_provider})

    client = build_client(config, api_key=api_key)
    try:
        models = client.list_models()
    except Exception:
        log.exception("Failed to list models")
        raise HTTPException(status_code=502, detail="Could not reach model provider")
    return {"models": models}


# ── /session ──────────────────────────────────────────────────────────────────


@app.post("/session", response_model=CreateSessionResponse)
async def create_session(request: Request):
    config = request.app.state.config
    session_id = str(uuid.uuid4())
    session_store.create_session(config.vault, session_id)
    return CreateSessionResponse(session_id=session_id)


# ── /session/{session_id} DELETE ─────────────────────────────────────────────


@app.delete("/session/{session_id}")
async def delete_session(session_id: str, request: Request):
    config = request.app.state.config
    found = session_store.delete_session(config.vault, session_id)
    if not found:
        raise HTTPException(status_code=404, detail="Session not found")
    return {"deleted": True}


# ── /history ──────────────────────────────────────────────────────────────────


@app.get("/history", response_model=list[SessionSummary])
async def list_history(request: Request):
    config = request.app.state.config
    return session_store.list_sessions(config.vault)


@app.get("/history/{session_id}", response_model=list[Message])
async def get_history(session_id: str, request: Request):
    config = request.app.state.config
    messages = session_store.get_session(config.vault, session_id)
    if messages is None:
        raise HTTPException(status_code=404, detail="Session not found")
    return messages


# ── /command ──────────────────────────────────────────────────────────────────


@app.post("/command", response_model=CommandStartResponse)
async def start_command(body: CommandRequest, request: Request):
    config = request.app.state.config
    client = request.app.state.client
    db = request.app.state.db

    paths_info = f" paths={body.paths}" if body.paths else ""
    log.info("command requested: %s%s", body.name, paths_info)

    try:
        command_id = await command_runner.run_command(
            body.name, config, client, db, paths=body.paths
        )
    except ValueError as e:
        log.warning("command rejected: %s — %s", body.name, e)
        return JSONResponse(status_code=400, content={"error": str(e)})
    except RuntimeError as e:
        existing_id = str(e)
        if body.name == "watch":
            log.warning("command rejected: watch already running")
            return JSONResponse(
                status_code=409,
                content={"error": "Watch is already running.", "command_id": "watch"},
            )
        log.warning("command rejected: %s — command %s already running", body.name, existing_id)
        return JSONResponse(
            status_code=409,
            content={
                "error": "A command is already running.",
                "command_id": existing_id,
            },
        )

    log.info("command started: %s id=%s", body.name, command_id)
    return CommandStartResponse(command_id=command_id)


@app.get("/command/{command_id}/status", response_model=CommandStatusResponse)
async def command_status(command_id: str):
    if command_id == "watch":
        status = "running" if watcher_manager.is_watch_running() else "completed"
        log.debug("command status: watch → %s", status)
        return CommandStatusResponse(status=status)

    status = command_runner.get_status(command_id)
    if status is None:
        log.warning("command status: unknown id=%s", command_id)
        raise HTTPException(status_code=404, detail="Not found")
    log.debug("command status: id=%s → %s", command_id, status)
    return CommandStatusResponse(status=status)


# ── /chat ─────────────────────────────────────────────────────────────────────


def _context_annotations(context: ChatContext) -> str:
    lines: list[str] = []
    if context.current_file:
        lines.append(f"[User has the file open: {context.current_file}]")
    for f in context.attached_files:
        lines.append(f"[User attached: {f}]")
    for folder in context.attached_folders:
        lines.append(f"[User attached: {folder}]")
    return "\n".join(lines)


async def _run_turn(
    graph: CompiledStateGraph,
    input_: dict | Command | None,
    graph_config: dict,
    websocket: WebSocket,
    conv_id: str,
    event: asyncio.Event,
    conv_file: Path | None = None,
    approved_tc: ToolCall | None = None,
) -> tuple[tuple | None, bool]:
    """Invoke the graph once, stream tokens, and persist messages as they arrive.

    Saves AI messages from the generate-node update and tool results from the
    tools-node update directly into session_store during the astream pass.

    Returns (interrupts_tuple_or_None, canceled).
    """

    callback = StreamCallback()

    async def stream_nodes() -> tuple[dict | None, list[LCAIMessage]]:
        last_updates: dict | None = None
        ai_messages: list[LCAIMessage] = []

        try:
            # pyrefly: ignore [no-matching-overload]
            async for chunk in graph.astream(
                input_,
                config={**graph_config, "callbacks": [callback]},
                stream_mode=["custom", "updates"],
                version="v2",
            ):
                if chunk["type"] == "custom":
                    log.info(f"Custom chunk: {chunk['data']}")
                    await websocket.send_json(chunk["data"])
                elif chunk["type"] == "updates":
                    log.info(f"Updates chunk: {chunk['data'].keys()}")
                    node_data: dict = chunk["data"]
                    last_updates = node_data

                    # ── Collect AI messages; written to disk only after task
                    # completes so a mid-stream cancel cannot double-write. ───
                    if "generate" in node_data:
                        for msg in node_data["generate"].get("messages", []):
                            if isinstance(msg, LCAIMessage) and msg.content:
                                ai_messages.append(msg)
                                log.debug(
                                    "ws[%s] AI message queued lg_id=%s", conv_id, msg.id
                                )

                    # ── Capture tool result from tools node (after approval) ──
                    # Only save the message whose name matches the approved tool; this
                    # prevents silent-tool results (read_file, grep, navigate_raw) from
                    # being stored, even if they run in the same turn after the approved
                    # tool completes.
                    if (
                        "tools" in node_data
                        and approved_tc is not None
                        and conv_file is not None
                    ):
                        for msg in node_data["tools"].get("messages", []):
                            if isinstance(msg, LCToolMessage) and msg.name == approved_tc.action:
                                result_str = (
                                    msg.content
                                    if isinstance(msg.content, str)
                                    else str(msg.content)
                                )
                                tool_msg = ToolMessage(
                                    id=msg.id or str(uuid.uuid4()),
                                    content=approved_tc.content,
                                    timestamp=int(time.time()),
                                    tool_action=approved_tc.action,
                                    tool_path=approved_tc.path,
                                    # pyrefly: ignore [bad-argument-type]
                                    tool_status=approved_tc.status,
                                    tool_final_content=approved_tc.final_content,
                                    tool_reason=approved_tc.reason,
                                    result=result_str,
                                )
                                session_store.append_message(conv_file, tool_msg)
                                await websocket.send_json(
                                    ToolResultEvent(message=tool_msg).model_dump()
                                )
                                log.debug(
                                    "ws[%s] tool result saved in stream lg_id=%s", conv_id, msg.id
                                )

                if event.is_set():
                    log.info("ws[%s] turn interrupted by event, stopping stream", conv_id)
                    break
        finally:
            # Always unblock the token-reading loop, even if astream raised.
            callback._queue.put_nowait(None)

        return last_updates, ai_messages

    task = asyncio.create_task(stream_nodes())

    token_count = 0
    canceled = False
    partial_content = ""

    async for ws_ev in callback:
        if event.is_set():
            log.info("ws[%s] turn interrupted, saving partial message", conv_id)
            partial_content = callback.accumulated_content
            if conv_file is not None and partial_content:
                partial_msg = AssistantMessage(
                    id=str(uuid.uuid4()),
                    content=partial_content,
                    timestamp=int(time.time()),
                    partial=True,
                )
                session_store.append_message(conv_file, partial_msg)
                log.info(
                    "ws[%s] partial AI message saved (len=%d)", conv_id, len(partial_content)
                )
            await websocket.send_json(
                CanceledEvent(session_id=conv_id).model_dump(exclude_none=True)
            )
            canceled = True
            break
        await websocket.send_json(ws_ev.model_dump())
        token_count += 1
    log.info("ws[%s] stream done (%d tokens)", conv_id, token_count)

    if canceled:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
        if partial_content:
            await graph.aupdate_state(
                RunnableConfig(**graph_config),
                {"messages": [LCAIMessage(content=partial_content)]},
                as_node="generate",
            )
        return None, True

    try:
        result, ai_messages = await task
    except asyncio.CancelledError:
        await websocket.send_json(
            ErrorEvent(message="Task Cancelled").model_dump(exclude_none=True)
        )
        return None, True
    except Exception as exc:
        log.error("turn failed: %s", exc)
        await websocket.send_json(ErrorEvent(message=str(exc)).model_dump(exclude_none=True))
        return None, False

    if conv_file is not None:
        for lc_msg in ai_messages:
            session_store.append_message(conv_file, _build_assistant_message(lc_msg))
            log.debug("ws[%s] AI message saved lg_id=%s", conv_id, lc_msg.id)

    if result:
        interrupts = result.get("__interrupt__", None)
        return interrupts, canceled
    return None, canceled


def _build_assistant_message(lc_msg: LCAIMessage, partial: bool = False) -> AssistantMessage:
    """Wrap a LangChain AIMessage as an AssistantMessage, using its LangGraph ID."""
    raw = lc_msg.content
    if isinstance(raw, list):
        content = "".join(p["text"] for p in raw if isinstance(p, dict) and "text" in p)
    else:
        content = raw if isinstance(raw, str) else str(raw)
    return AssistantMessage(
        id=lc_msg.id or str(uuid.uuid4()),
        content=content,
        timestamp=int(time.time()),
        thinking=lc_msg.additional_kwargs.get("thinking"),
        partial=partial,
    )


@app.websocket("/ws/chat/{conversation_id}")
async def chat(websocket: WebSocket, conversation_id: str):
    config: Config = websocket.app.state.config
    graph: CompiledStateGraph = websocket.app.state.graph

    await websocket.accept()
    log.info("ws[%s] connected", conversation_id)


    websocket_queue = asyncio.Queue()
    stop_event: asyncio.Event | None = None

    conv_file = session_store.find_session_file(config.vault, conversation_id)
    if conv_file is None:
        log.info("ws[%s] no session file found, creating new one", conversation_id)
        conv_file = session_store.create_session(config.vault, conversation_id)

    async def receive_msg():
        try:
            async for ev in websocket.iter_json():
                if ev["type"] == "interrupt":
                    nonlocal stop_event
                    if stop_event is not None:
                        log.info("ws[%s] received interrupt, setting event", conversation_id)
                        stop_event.set()
                    else:
                        log.warning(
                            "ws[%s] received interrupt but no active event found",
                            conversation_id,
                        )
                    continue
                await websocket_queue.put(ev)
        finally:
            await websocket_queue.put(None)

    receive_task = asyncio.create_task(receive_msg())

    try:
        while (event := await websocket_queue.get()) is not None:
            log.debug("ws[%s] received event type=%s", conversation_id, event.get("type"))

            graph_config = {
                "configurable": {
                    "olw_config": websocket.app.state.config,
                    "api_key_override": websocket.app.state.api_key_override,
                    "thread_id": conversation_id,
                },
            }

            try:

                if event["type"] == "message":
                    message = UserMessage.model_validate_json(event["data"])
                    log.info("ws[%s] user message: %.80r", conversation_id, message.content)
                    session_store.append_message(conv_file, message)

                    ctx = message.context or ChatContext()
                    graph_input = {
                        "messages": [LCHumanMessage(content=message.content)],
                        "current_file": (
                            {ctx.current_file: ctx.current_file} if ctx.current_file else {}
                        ),
                        "context": {p: p for p in ctx.attached_files + ctx.attached_folders},
                    }

                    if not stop_event or stop_event.is_set():
                        stop_event = asyncio.Event()

                    interrupts, canceled = await _run_turn(
                        graph, graph_input, graph_config, websocket, conversation_id, stop_event,
                        conv_file=conv_file,
                    )

                elif event["type"] == "tool_call":
                    tce = ToolCallEvent.model_validate(event)
                    tc = tce.tool_call
                    if tc.status == "pending":
                        log.warning(
                            "ws[%s] tool_call reply with pending status, ignoring", conversation_id
                        )
                        continue
                    log.info(
                        "ws[%s] resuming graph with tool_call id=%s status=%s",
                        conversation_id,
                        tc.id,
                        tc.status,
                    )

                    stop_event = asyncio.Event()

                    # ToolMessage and ToolResultEvent are saved/sent inside _run_turn
                    # from the tools-node update, using the LangGraph message ID.
                    interrupts, canceled = await _run_turn(
                        graph, Command(resume=tc.model_dump()), graph_config, websocket,
                        conversation_id, stop_event,
                        conv_file=conv_file, approved_tc=tc,
                    )

                elif event["type"] == "retry":
                    # Re-run from the last checkpoint without adding a new HumanMessage.
                    # Only valid when there is no active tool-call interrupt pending.
                    log.info("ws[%s] retry requested, resuming from checkpoint", conversation_id)
                    if not stop_event or stop_event.is_set():
                        stop_event = asyncio.Event()

                    interrupts, canceled = await _run_turn(
                        graph, {}, graph_config, websocket, conversation_id, stop_event,
                        conv_file=conv_file,
                    )

                else:
                    log.warning("ws[%s] unknown event type: %s", conversation_id, event.get("type"))
                    continue

                if interrupts:
                    log.info("ws[%s] %d tool call(s) pending", conversation_id, len(interrupts))
                    for intr in interrupts:
                        tc = _tool_call_adapter.validate_python(intr.value)
                        log.debug("ws[%s] pending tool_call: %s", conversation_id, tc)
                        await websocket.send_json(ToolCallEvent(tool_call=tc).model_dump())
                    continue

                if not canceled:
                    await websocket.send_json(
                        DoneEvent(session_id=conversation_id).model_dump(exclude_none=True)
                    )
                    log.debug("ws[%s] turn complete", conversation_id)

            except Exception as e:
                log.exception(e)
                await websocket.send_json(ErrorEvent(message=str(e)).model_dump())

    except Exception as e:
        log.exception("ws[%s] error: %s", conversation_id, e)
    finally:
        log.info("ws[%s] disconnected", conversation_id)
        receive_task.cancel()


# ── global error handler ──────────────────────────────────────────────────────


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    log.exception("Unhandled exception on %s", request.url)
    return JSONResponse(status_code=500, content={"error": "Internal server error"})
