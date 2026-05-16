import { useEffect, useReducer, useRef } from "react";
import type React from "react";
import { useClient, usePlugin } from "../PluginContext";
import type {
	ChatContext, ChatPayload, Message, ToolCall,
} from "../../types";

export type ToolDecision =
	| { status: "approved" }
	| { status: "rejected"; reason: string | null }
	| { status: "modified"; final_content: string };

export type DisplayedMessage =
	| { kind: "user"; id: string; content: string; context: ChatContext | null; timestamp: number }
	| { kind: "assistant"; id: string; content: string; thinking: string | null; timestamp: number }
	| { kind: "tool"; id: string; toolCall: ToolCall; result: string | null }
	| { kind: "command"; id: string; name: string; status: "running" | "done" | "failed" };

export type LiveSegment =
	| { kind: "streaming"; content: string; thinking: string; toolStatus: string | null }
	| { kind: "error"; message: string; payload: ChatPayload }
	| { kind: "timeout"; payload: ChatPayload };

export interface StreamState {
	sessionId: string | null;
	messages: DisplayedMessage[];
	live: LiveSegment | null;
	awaitingToolId: string | null;
	isStreaming: boolean;
}

type Action =
	| { type: "SET_SESSION"; sessionId: string | null }
	| { type: "LOAD_MESSAGES"; messages: DisplayedMessage[] }
	| { type: "CLEAR_MESSAGES" }
	| { type: "ADD_USER_MESSAGE"; message: DisplayedMessage & { kind: "user" } }
	| { type: "ADD_COMMAND"; id: string; name: string }
	| { type: "SET_COMMAND_STATUS"; id: string; status: "done" | "failed" }
	| { type: "STREAM_START" }
	| { type: "APPEND_TOKEN"; content: string }
	| { type: "APPEND_THINKING"; content: string }
	| { type: "SET_TOOL_STATUS"; message: string }
	| { type: "AWAIT_TOOL"; toolCall: ToolCall }
	| {
		type: "RESOLVE_TOOL";
		id: string;
		status: "approved" | "rejected" | "modified";
		finalContent: string | null;
		reason: string | null;
	}
	| { type: "APPEND_TOOL_RESULT"; id: string; result: string }
	| { type: "STREAM_DONE"; sessionId?: string }
	| { type: "STREAM_ERROR"; message: string; payload: ChatPayload }
	| { type: "STREAM_TIMEOUT"; payload: ChatPayload }
	| { type: "STREAM_CANCEL" }
	| { type: "REPLACE_LIVE_FROM_RETRY" };

const INITIAL: StreamState = {
	sessionId: null,
	messages: [],
	live: null,
	awaitingToolId: null,
	isStreaming: false,
};

function commitLive(state: StreamState): DisplayedMessage[] {
	if (state.live && state.live.kind === "streaming" && state.live.content.length > 0) {
		return [
			...state.messages,
			{
				kind: "assistant",
				id: crypto.randomUUID(),
				content: state.live.content,
				thinking: state.live.thinking || null,
				timestamp: Date.now(),
			},
		];
	}
	return state.messages;
}

function reducer(state: StreamState, action: Action): StreamState {
	switch (action.type) {
		case "SET_SESSION":
			return { ...state, sessionId: action.sessionId };
		case "LOAD_MESSAGES":
			return {
				...state,
				messages: action.messages,
				live: null,
				awaitingToolId: null,
				isStreaming: false,
			};
		case "CLEAR_MESSAGES":
			return { ...state, messages: [], live: null, awaitingToolId: null };
		case "ADD_USER_MESSAGE":
			return { ...state, messages: [...state.messages, action.message] };
		case "ADD_COMMAND":
			return {
				...state,
				messages: [
					...state.messages,
					{ kind: "command", id: action.id, name: action.name, status: "running" },
				],
			};
		case "SET_COMMAND_STATUS":
			return {
				...state,
				messages: state.messages.map(m =>
					m.kind === "command" && m.id === action.id ? { ...m, status: action.status } : m
				),
			};
		case "STREAM_START":
			return {
				...state,
				isStreaming: true,
				live: { kind: "streaming", content: "", thinking: "", toolStatus: null },
			};
		case "APPEND_TOKEN": {
			if (!state.live || state.live.kind !== "streaming") {
				return {
					...state,
					live: { kind: "streaming", content: action.content, thinking: "", toolStatus: null },
				};
			}
			return {
				...state,
				live: {
					...state.live,
					content: state.live.content + action.content,
					toolStatus: null,
				},
			};
		}
		case "APPEND_THINKING": {
			if (!state.live || state.live.kind !== "streaming") {
				return {
					...state,
					live: { kind: "streaming", content: "", thinking: action.content, toolStatus: null },
				};
			}
			return {
				...state,
				live: {
					...state.live,
					thinking: state.live.thinking + action.content,
					toolStatus: null,
				},
			};
		}
		case "SET_TOOL_STATUS": {
			if (!state.live || state.live.kind !== "streaming") {
				return {
					...state,
					live: { kind: "streaming", content: "", thinking: "", toolStatus: action.message },
				};
			}
			return { ...state, live: { ...state.live, toolStatus: action.message } };
		}
		case "AWAIT_TOOL": {
			const committed = commitLive(state);
			return {
				...state,
				messages: [
					...committed,
					{ kind: "tool", id: action.toolCall.id, toolCall: action.toolCall, result: null },
				],
				live: null,
				awaitingToolId: action.toolCall.id,
			};
		}
		case "RESOLVE_TOOL":
			return {
				...state,
				awaitingToolId: null,
				messages: state.messages.map(m =>
					m.kind === "tool" && m.id === action.id
						? {
							...m,
							toolCall: {
								...m.toolCall,
								status: action.status,
								final_content: action.finalContent,
								reason: action.reason,
							},
						}
						: m
				),
			};
		case "APPEND_TOOL_RESULT":
			return {
				...state,
				messages: state.messages.map(m =>
					m.kind === "tool" && m.id === action.id
						? { ...m, result: (m.result ?? "") + action.result }
						: m
				),
			};
		case "STREAM_DONE": {
			const committed = commitLive(state);
			return {
				...state,
				messages: committed,
				live: null,
				isStreaming: false,
				sessionId: action.sessionId ?? state.sessionId,
			};
		}
		case "STREAM_ERROR":
			return {
				...state,
				isStreaming: false,
				live: { kind: "error", message: action.message, payload: action.payload },
			};
		case "STREAM_TIMEOUT":
			return {
				...state,
				isStreaming: false,
				live: { kind: "timeout", payload: action.payload },
			};
		case "STREAM_CANCEL":
			return { ...state, isStreaming: false, live: null, awaitingToolId: null };
		case "REPLACE_LIVE_FROM_RETRY":
			return { ...state, live: null };
	}
}

function decisionToToolCallPatch(d: ToolDecision): Partial<ToolCall> {
	if (d.status === "approved") return { status: "approved" };
	if (d.status === "rejected") return { status: "rejected", reason: d.reason };
	return { status: "modified", final_content: d.final_content };
}

function decisionToPatchFields(d: ToolDecision): {
	status: "approved" | "rejected" | "modified";
	finalContent: string | null;
	reason: string | null;
} {
	if (d.status === "approved") return { status: "approved", finalContent: null, reason: null };
	if (d.status === "rejected") return { status: "rejected", finalContent: null, reason: d.reason };
	return { status: "modified", finalContent: d.final_content, reason: null };
}

export function convertBackendMessages(msgs: Message[]): DisplayedMessage[] {
	return msgs.map((m): DisplayedMessage => {
		if (m.role === "user") {
			return {
				kind: "user",
				id: m.id,
				content: m.content,
				context: m.context ?? null,
				timestamp: m.timestamp * 1000,
			};
		}
		if (m.role === "assistant") {
			return {
				kind: "assistant",
				id: m.id,
				content: m.content,
				thinking: m.thinking ?? null,
				timestamp: m.timestamp * 1000,
			};
		}
		if (m.role === "command") {
			const status: "running" | "done" | "failed" =
				m.command_status === "completed" ? "done" :
				m.command_status === "failed" ? "failed" : "running";
			return { kind: "command", id: m.id, name: m.command, status };
		}
		const toolCall: ToolCall = {
			id: m.id,
			action: m.tool_action,
			prompt: "",
			path: m.tool_path,
			content: m.content,
			status: m.tool_status,
			final_content: m.tool_final_content,
			reason: m.tool_reason,
		};
		return { kind: "tool", id: m.id, toolCall, result: m.result ?? null };
	});
}

export interface UseStream {
	state: StreamState;
	dispatch: React.Dispatch<Action>;
	send: (text: string, context: ChatContext) => Promise<void>;
	retry: () => void;
	stop: () => void;
	cancel: () => void;
	decideToolCall: (decision: ToolDecision, opts?: { force?: boolean }) => void;
	loadConversation: (messages: Message[], sessionId: string) => Promise<void>;
	newConversation: () => Promise<void>;
}

type ToolDecisionResolver = (args: { decision: ToolDecision; forced: boolean }) => void;

export function useStream(): UseStream {
	const client = useClient();
	const plugin = usePlugin();
	const [state, dispatch] = useReducer(reducer, INITIAL);

	const stateRef = useRef<StreamState>(state);
	useEffect(() => { stateRef.current = state; }, [state]);

	const pendingDecisionRef = useRef<ToolDecisionResolver | null>(null);
	const cancelRef = useRef<boolean>(false);

	// Re-bind setModelOnServer on every new WebSocket + once on mount.
	// If `client` identity changes (port change), this effect re-runs and rewires.
	useEffect(() => {
		client.onNewSocket = () => plugin.setModelOnServer(plugin.settings.activeModel);
		void plugin.setModelOnServer(plugin.settings.activeModel);
		return () => {
			client.onNewSocket = null;
		};
	}, [client, plugin]);

	// Load the most-recent conversation on mount.
	useEffect(() => {
		let cancelled = false;
		(async () => {
			try {
				const conversations = await client.getConversationList();
				if (cancelled) return;
				const latest = conversations.sort((a, b) => b.updated_at - a.updated_at)[0];
				if (latest) {
					const messages = await client.getConversation(latest.session_id);
					if (cancelled) return;
					dispatch({ type: "LOAD_MESSAGES", messages: convertBackendMessages(messages) });
					dispatch({ type: "SET_SESSION", sessionId: latest.session_id });
				}
			} catch {
				// Backend not yet available — health poll will surface the disconnect
			}
		})();
		return () => { cancelled = true; };
	}, [client]);

	const decideToolCall = (decision: ToolDecision, opts?: { force?: boolean }) => {
		const forced = opts?.force === true;
		if (forced && stateRef.current.awaitingToolId) {
			const pendingId = stateRef.current.awaitingToolId;
			const pendingTool = stateRef.current.messages.find(
				m => m.kind === "tool" && m.id === pendingId
			);
			if (pendingTool && pendingTool.kind === "tool") {
				client.sendToolCall({ ...pendingTool.toolCall, ...decisionToToolCallPatch(decision) });
			}
		}
		const resolver = pendingDecisionRef.current;
		if (resolver) {
			resolver({ decision, forced });
		}
	};

	const startStream = async (payload: ChatPayload, opts?: { retry?: boolean }) => {
		cancelRef.current = false;
		dispatch({ type: "STREAM_START" });

		const timeoutMs = 210_000;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const resetTimer = () => {
			if (timer) clearTimeout(timer);
			timer = setTimeout(() => {
				dispatch({ type: "STREAM_TIMEOUT", payload });
			}, timeoutMs);
		};
		resetTimer();

		const retryMode = opts?.retry === true;
		const sid = stateRef.current.sessionId;
		const source = retryMode && sid
			? client.retry(sid)
			: client.chat(payload);

		try {
			for await (const ev of source) {
				if (cancelRef.current) break;
				resetTimer();
				if (ev.type === "thinking") {
					dispatch({ type: "APPEND_THINKING", content: ev.content });
				} else if (ev.type === "tool") {
					dispatch({ type: "SET_TOOL_STATUS", message: ev.message });
				} else if (ev.type === "token") {
					dispatch({ type: "APPEND_TOKEN", content: ev.content });
				} else if (ev.type === "tool_call") {
					dispatch({ type: "AWAIT_TOOL", toolCall: ev.tool_call });
					const result = await new Promise<{ decision: ToolDecision; forced: boolean }>(
						resolve => { pendingDecisionRef.current = resolve; }
					);
					pendingDecisionRef.current = null;
					if (!result.forced) {
						client.sendToolCall({
							...ev.tool_call,
							...decisionToToolCallPatch(result.decision),
						});
					}
					dispatch({
						type: "RESOLVE_TOOL",
						id: ev.tool_call.id,
						...decisionToPatchFields(result.decision),
					});
					if (result.forced) {
						if (result.decision.status === "rejected" && result.decision.reason) {
							// Loop continues — the LLM will respond to the typed text.
							continue;
						}
						if (timer) clearTimeout(timer);
						return;
					}
				} else if (ev.type === "tool_result") {
					dispatch({
						type: "APPEND_TOOL_RESULT",
						id: ev.message.id,
						result: ev.message.result ?? "",
					});
				} else if (ev.type === "done") {
					dispatch({ type: "STREAM_DONE", sessionId: ev.session_id });
					if (timer) clearTimeout(timer);
					return;
				} else if (ev.type === "canceled") {
					dispatch({ type: "STREAM_DONE" });
					if (timer) clearTimeout(timer);
					return;
				} else if (ev.type === "error") {
					dispatch({ type: "STREAM_ERROR", message: ev.message, payload });
					if (timer) clearTimeout(timer);
					return;
				}
			}
		} catch {
			dispatch({ type: "STREAM_ERROR", message: "Connection lost during streaming.", payload });
		}
		if (timer) clearTimeout(timer);
	};

	const send = async (text: string, context: ChatContext) => {
		if (stateRef.current.awaitingToolId && text.length > 0) {
			decideToolCall({ status: "rejected", reason: text }, { force: true });
			return;
		}
		if (stateRef.current.isStreaming) return;

		let sid = stateRef.current.sessionId;
		if (!sid) {
			try {
				const { session_id } = await client.createSession();
				sid = session_id;
				dispatch({ type: "SET_SESSION", sessionId: sid });
			} catch {
				return;
			}
		}

		const userMsg: DisplayedMessage & { kind: "user" } = {
			kind: "user",
			id: crypto.randomUUID(),
			content: text,
			context,
			timestamp: Date.now(),
		};
		dispatch({ type: "ADD_USER_MESSAGE", message: userMsg });

		const payload: ChatPayload = { message: text, session_id: sid, context };
		await startStream(payload);
	};

	const retry = () => {
		const live = stateRef.current.live;
		if (!live || (live.kind !== "error" && live.kind !== "timeout")) return;
		const payload = live.payload;
		dispatch({ type: "REPLACE_LIVE_FROM_RETRY" });
		void startStream(payload, { retry: true });
	};

	// Stop button: ask the backend to interrupt. The WebSocket stays open;
	// the backend will send a `canceled` event which the for-await loop
	// receives and commits any partial content via STREAM_DONE.
	const stop = () => {
		client.sendInterrupt();
	};

	// Full abandon: used when the user switches conversations or starts a new
	// one. Closes the WebSocket and resets state without preserving partial
	// content. If a tool decision is pending, force-reject it first so the
	// backend doesn't hang.
	const cancel = () => {
		if (pendingDecisionRef.current) {
			decideToolCall({ status: "rejected", reason: null }, { force: true });
		}
		cancelRef.current = true;
		client.closeSession();
		dispatch({ type: "STREAM_CANCEL" });
	};

	const loadConversation = async (messages: Message[], sessionId: string) => {
		cancel();
		dispatch({ type: "LOAD_MESSAGES", messages: convertBackendMessages(messages) });
		dispatch({ type: "SET_SESSION", sessionId });
		await plugin.setModelOnServer(plugin.settings.activeModel);
	};

	const newConversation = async () => {
		cancel();
		try {
			const { session_id } = await client.createSession();
			dispatch({ type: "SET_SESSION", sessionId: session_id });
			dispatch({ type: "CLEAR_MESSAGES" });
			await plugin.setModelOnServer(plugin.settings.activeModel);
		} catch {
			// Silently ignore — sidecar may be disconnected
		}
	};

	return {
		state,
		dispatch,
		send,
		retry,
		stop,
		cancel,
		decideToolCall,
		loadConversation,
		newConversation,
	};
}
