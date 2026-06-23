# Obsidian Assistant — Monorepo Instructions

## What This Project Is

A first-release monorepo for the Obsidian Assistant: a right-sidebar Obsidian plugin (TypeScript) plus its local backend (Python / FastAPI, LangGraph). The plugin is a pure UI layer; the server hosts all LLM logic.

Both halves ship from this single repo. The plugin lives at the repo root (Obsidian requires `manifest.json` / `main.js` / `styles.css` at the root of a plugin directory), and the Python server lives under `server/`.

---

## Repo Layout

```
obsidian-assistant/
├── manifest.json
├── styles.css
├── package.json
├── tsconfig.json
├── esbuild.config.mjs
│
├── src/                              ← TypeScript plugin source (React)
│   ├── main.ts                       ← plugin entry, registers panel
│   ├── panel.tsx                     ← root layout + host bridge
│   ├── types.ts                      ← shared TS types (mirrors server models)
│   ├── settings/
│   │   └── SettingsTab.ts            ← port, auto-attach, API key/URL, models
│   ├── sidecar/
│   │   └── SidecarClient.ts          ← WebSocket + REST client
│   └── ui/
│       ├── App.tsx                   ← main React app shell
│       ├── PluginContext.tsx         ← shared context/provider
│       ├── components/
│       │   ├── ChatView.tsx          ← message list + scroll
│       │   ├── CommandMenu.tsx       ← slash command dropdown (currently empty)
│       │   ├── ContextBar.tsx        ← attach button + context pills
│       │   ├── FilePicker.tsx        ← file/folder overlay
│       │   ├── HistoryBrowser.tsx    ← past conversations popup
│       │   ├── InputBar.tsx          ← textarea + send/stop + model picker
│       │   ├── ModelDropdown.tsx     ← active model selection
│       │   ├── StatusBar.tsx         ← connection indicator OR disconnection banner
│       │   └── bubbles/
│       │       ├── AssistantBubble.tsx
│       │       ├── CommandBubble.tsx
│       │       ├── ToolCallBubble.tsx
│       │       └── UserBubble.tsx
│       ├── hooks/
│       │   ├── useAutoAttach.ts
│       │   ├── useCommandRunner.ts
│       │   ├── useHealthCheck.ts
│       │   ├── useOutsideClick.ts
│       │   ├── usePluginSettings.ts
│       │   └── useStream.ts
│       └── primitives/
│           ├── DiffView.tsx
│           ├── ObsidianIcon.tsx
│           └── ObsidianMarkdown.tsx
│
└── server/                           ← Python backend
    ├── pyproject.toml
    └── src/obsidian_assistant/
        ├── config.py                 ← wiki.toml parser
        ├── config_loader.py          ← vault resolution (OLW_VAULT / global / cwd)
        ├── global_config.py
        ├── models.py                 ← pydantic models shared with plugin
        ├── sanitize.py
        ├── vault.py                  ← atomic file writes
        ├── client_factory.py         ← LLM provider client builder
        ├── protocols.py
        ├── providers.py
        ├── ollama_client.py
        ├── openai_compat_client.py
        ├── pipeline/
        │   ├── chat.py               ← main LangGraph chat graph + tools
        │   ├── python_repl.py        ← RestrictedPython tool
        │   └── subagent/
        │       ├── graph.py          ← web-research subagent graph
        │       ├── interface.py      ← ask_researcher tool
        │       └── tools.py          ← web_search, scrape_url
        └── server/
            ├── main.py               ← FastAPI app + WebSocket handler
            └── session_store.py      ← reads/writes vault/chat/*.md
```

---

## Hard Rules — Plugin Side

- **No hardcoded colors.** All styling via Obsidian CSS variables (`--text-normal`, `--background-primary`, `--interactive-accent`, …).
- **No Node.js `fs` calls.** Use Obsidian's Vault API for all file access.
- **No direct LLM calls.** Every network call goes to `http://localhost:{port}` (or `ws://localhost:{port}`) only.
- **No local persistence of messages.** `plugin.loadData()` / `plugin.saveData()` are for settings only (`port`, `autoAttach`, `apiKey`, `apiUrl`, `enabledModels`, `activeModel`). All conversation history comes from the server.

## Hard Rules — Server Side

- Source of truth for sessions: markdown files in `<vault>/chat/`. The plugin never writes there.
- LangGraph SQLite checkpoint state lives in `<vault>/.olw/state.db`.
- Localhost-only by design. No auth except an optional `Authorization: Bearer <key>` header that the server forwards to external LLM providers.

---

## Build & Run

### Plugin

```bash
npm install           # first time
npm run dev           # watch mode, writes main.js at repo root
npm run build         # production build (tsc + esbuild)
```

To install into a vault during development: symlink the repo root into `<vault>/.obsidian/plugins/obsidian-assistant/`.

### Server

```bash
cd server
OLW_VAULT=/path/to/vault uv run uvicorn obsidian_assistant.server.main:app --port 8000
```

Vault path resolution order: `OLW_VAULT` env → global config → `wiki.toml` auto-discovery walking up from CWD.

---

## API Surface (Plugin ↔ Server)

| Endpoint | Method | Purpose |
|---|---|---|
| `/health` | GET | Connection check (polled every 10s) |
| `/model` | POST | Switch active LLM at runtime (optional `Authorization: Bearer`) |
| `/models` | GET | List models from configured provider (optional `Authorization: Bearer`, optional `?api_url=`) |
| `/session` | POST | Create empty session → `{ session_id }` |
| `/session/{id}` | DELETE | Delete session file |
| `/history` | GET | List all session summaries |
| `/history/{id}` | GET | Full `Message[]` for a session |
| `/ws/chat/{id}` | WS | Streaming chat (see below) |
| `/command` | POST | **501 stub** — pipeline commands removed |
| `/command/{id}/status` | GET | **501 stub** |

## WebSocket Protocol (`/ws/chat/{session_id}`)

**Client → Server**
- `{ type: "message", data: <UserMessage JSON> }` — new user turn
- `{ type: "tool_call", tool_call: <ToolCall> }` — approve/reject/modify decision
- `{ type: "retry" }` — resume graph from last checkpoint, no new HumanMessage
- `{ type: "interrupt" }` — cancel current stream (server saves partial AssistantMessage)

**Server → Client**
- `{ type: "token", content }` / `{ type: "thinking", content }` — streamed model output
- `{ type: "tool", message }` — silent tool progress ("Reading…", "Searching the web…")
- `{ type: "tool_call", tool_call }` — pending tool, needs user approval
- `{ type: "tool_result", message }` — tool result after user approval
- `{ type: "done", session_id }` / `{ type: "canceled", session_id }` / `{ type: "error", message }`

---

## Key Behaviors (High-Risk Areas)

**Streaming render.** Tokens buffer until `\n`, then the segment is rendered via `MarkdownRenderer.render()` into a new child element appended to the bubble. The bubble is never wiped. Two buffers: `segmentBuffer` (cleared per `\n`) and `fullBuffer` (full response, used by the copy button).

**Tool-call approval flow.** When the graph hits `interrupt()` inside a tool (`write_note`, `edit_note`, `python_repl`), the server sends `{ type: "tool_call", tool_call }`. The plugin renders an approval bubble; the user can approve / reject (with optional reason) / modify (edit content). The decision is sent back as `tool_call` with the patched status, and the server resumes the graph via `Command(resume=tc.model_dump())`. The full flow lives in [panel.tsx](src/panel.tsx) `streamPayload`.

**History.** All session data lives in the server (`vault/chat/*.md`). On load: `GET /history` for the list, then `GET /history/{most_recent}` for messages. New conversation = `POST /session`. The plugin holds zero message state across reloads.

**Model selection.** Settings carry `apiKey`, `apiUrl`, `enabledModels`, `activeModel`. On every session init and conversation load, the plugin calls `POST /model` with the active model so the server's `app.state.config` and `app.state.client` are kept in sync.

---

## What Is Explicitly Out

- Pipeline commands (`/ingest`, `/compile`, `/run`, `/approve`, `/query`, `/status`, `/init`, `/maintain`, `/watch`)
- File watcher, auto-commit, git integration, structured-output, lint pipelines
- Mobile support, in-plugin markdown editing, history search, conversation topic editing, file upload

---

## Working Style

- For non-trivial changes, plan the work as a task list and present it before writing code.
- When you hit ambiguity, stop and ask. Describe what's unclear and what the options are — do not silently make assumptions.
- When something is technically complex (touches the WebSocket protocol, the LangGraph interrupt/resume flow, or session persistence), flag it before proceeding.
- Keep it simple — when there are multiple ways to do something, choose the simplest solution.
