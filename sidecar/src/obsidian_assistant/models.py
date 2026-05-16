from __future__ import annotations

import logging
from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, TypeAdapter, field_serializer, field_validator

log = logging.getLogger(__name__)


class ChatContext(BaseModel):
    current_file: str | None = None
    attached_files: list[str] = []
    attached_folders: list[str] = []


class ChatRequest(BaseModel):
    message: str
    session_id: str
    context: ChatContext = ChatContext()


class CommandRequest(BaseModel):
    name: str
    paths: list[str] = []


class SessionSummary(BaseModel):
    session_id: str
    topic: str
    created_at: int  # Unix timestamp
    updated_at: int  # Unix timestamp
    message_count: int


class BaseMessage(BaseModel):
    id: str
    content: str
    timestamp: int  # Unix timestamp


class UserMessage(BaseMessage):
    role: Literal["user"] = "user"
    context: ChatContext | None = None


class AssistantMessage(BaseMessage):
    role: Literal["assistant"] = "assistant"
    context: ChatContext | None = None
    thinking: str | None = None
    partial: bool = False


class CommandMessage(BaseMessage):
    role: Literal["command"] = "command"
    command: str
    command_id: str
    command_status: Literal["running", "completed", "failed"]
    command_log: str | None = None


class ToolMessage(BaseMessage):
    """A resolved tool-call entry. `content` holds the effective content written to disk.
    `result` holds the tool execution result string; excluded from API serialization."""

    role: Literal["tool"] = "tool"
    tool_action: Literal["write_note", "edit_note", "python_repl"]
    tool_path: str
    tool_status: Literal["approved", "rejected", "modified"]
    tool_final_content: str | None = None
    tool_reason: str | None = None
    result: str | None = None

    @field_serializer("result")
    def _serialize_result(self, v: str | None) -> str | None:
        if self.tool_action in ("write_note", "edit_note"):
            return None
        return v


Message = Annotated[
    UserMessage | AssistantMessage | CommandMessage | ToolMessage,
    Field(discriminator="role"),
]

_message_adapter: TypeAdapter[Message] = TypeAdapter(Message)


class CreateSessionResponse(BaseModel):
    session_id: str


class CommandStartResponse(BaseModel):
    command_id: str


class CommandStatusResponse(BaseModel):
    status: Literal["running", "completed", "failed"]


class ModelRequest(BaseModel):
    model: str
    url: str | None = None

    @field_validator("url", mode="after")
    @classmethod
    def url_required_for_non_default(cls, v: str | None, info: Any) -> str | None:
        if info.data.get("model", "default") != "default" and not v:
            raise ValueError("url is required when model is not 'default'")
        return v


# ── WebSocket Stream Events ───────────────────────────────────────────────────


class TokenEvent(BaseModel):
    type: Literal["token"] = "token"
    content: str


class ThinkingEvent(BaseModel):
    type: Literal["thinking"] = "thinking"
    content: str


class DoneEvent(BaseModel):
    type: Literal["done"] = "done"
    session_id: str | None = None


class ErrorEvent(BaseModel):
    type: Literal["error"] = "error"
    message: str

class SilentEvent(BaseModel):
    type: Literal["tool"] = "tool"
    message: str


class CanceledEvent(BaseModel):
    type: Literal["canceled"] = "canceled"
    session_id: str | None = None


# ── Tool Calls ────────────────────────────────────────────────────────────────


class ToolCall(BaseModel):
    """A tool invocation that requires user approval. Used both as the live
    interrupt payload (status="pending") and as the resolved record echoed back
    by the client (status approved/rejected/modified)."""

    id: str
    action: Literal["write_note", "edit_note", "python_repl"]
    prompt: str
    path: str
    content: str  # original content as proposed by the LLM
    status: Literal["pending", "approved", "rejected", "modified"] = "pending"
    final_content: str | None = None  # set when the user modifies the content
    reason: str | None = None  # optional, set when rejected


class ToolCallEvent(BaseModel):
    """WS envelope for tool calls. Sent server→client with status="pending" and
    echoed client→server with the resolved status."""

    type: Literal["tool_call"] = "tool_call"
    tool_call: ToolCall


class ToolResultEvent(BaseModel):
    """Sent server→client after a tool call resolves and the graph produces a result."""

    type: Literal["tool_result"] = "tool_result"
    message: ToolMessage


StreamEvent = Annotated[
    TokenEvent | ThinkingEvent | DoneEvent | ErrorEvent | ToolCallEvent | ToolResultEvent |
    SilentEvent | CanceledEvent,
    Field(discriminator="type"),
]
