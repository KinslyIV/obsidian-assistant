import { ChatPayload, CommandStatus, Conversation, Message, StreamEvent, ToolCall } from "../types";

export class SidecarClient {
	private baseUrl: string;
	private wsBaseUrl: string;
	private ws: WebSocket | null = null;
	private wsSessionId: string | null = null;

	onNewSocket: (() => Promise<void>) | null = null;

	constructor(port: number) {
		this.baseUrl = `http://localhost:${port}`;
		this.wsBaseUrl = `ws://localhost:${port}`;
	}

	closeSession(): void {
		if (this.ws) {
			this.ws.close();
			this.ws = null;
			this.wsSessionId = null;
		}
	}

	private ensureWs(sessionId: string): Promise<WebSocket> {
		if (this.ws?.readyState === WebSocket.OPEN && this.wsSessionId === sessionId) {
			return Promise.resolve(this.ws);
		}
		this.closeSession();
		return new Promise((resolve, reject) => {
			const url = `${this.wsBaseUrl}/ws/chat/${encodeURIComponent(sessionId)}`;
			console.log("[sidecar] opening ws:", url);
			const ws = new WebSocket(url);
			ws.onopen = async () => {
				console.log("[sidecar] ws open");
				this.ws = ws;
				this.wsSessionId = sessionId;
				try { if (this.onNewSocket) await this.onNewSocket(); } catch { /* sidecar may not be ready */ }
				resolve(ws);
			};
			ws.onerror = (err) => { console.error("[sidecar] ws connect error:", err); reject(new Error("WebSocket connection failed.")); };
		});
	}

	async health(): Promise<boolean> {
		try {
			const res = await fetch(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(5000) });
			return res.ok;
		} catch {
			return false;
		}
	}

	private async *streamOnWs(
		sessionId: string,
		initFn: (ws: WebSocket) => void,
	): AsyncGenerator<StreamEvent> {
		let ws: WebSocket;
		try {
			ws = await this.ensureWs(sessionId);
		} catch {
			yield { type: "error", message: "Could not connect to sidecar." };
			return;
		}

		const queue: Array<StreamEvent | null> = [];
		let notify: (() => void) | null = null;
		const enqueue = (item: StreamEvent | null) => {
			queue.push(item);
			if (notify) { const fn = notify; notify = null; fn(); }
		};

		const onMessage = (ev: MessageEvent) => {
			console.log("[sidecar] ws ←", ev.data);
			try {
				const event = JSON.parse(ev.data as string) as StreamEvent;
				console.log("[sidecar] parsed event:", event.type, event);
				enqueue(event);
				if (event.type === "done" || event.type === "canceled" || event.type === "error") cleanup();
			} catch (err) {
				console.error("[sidecar] failed to parse frame:", err, ev.data);
			}
		};
		const onError = () => { enqueue({ type: "error", message: "WebSocket error." }); enqueue(null); };
		const onClose = () => { enqueue({ type: "error", message: "Connection closed — send a message to reconnect." }); enqueue(null); };
		const cleanup = () => {
			ws.removeEventListener("message", onMessage);
			ws.removeEventListener("error", onError);
			ws.removeEventListener("close", onClose);
		};

		ws.addEventListener("message", onMessage);
		ws.addEventListener("error", onError);
		ws.addEventListener("close", onClose);

		initFn(ws);

		try {
			while (true) {
				if (queue.length > 0) {
					const item = queue.shift()!;
					if (item === null) break;
					yield item;
					if (item.type === "done" || item.type === "canceled" || item.type === "error") break;
				} else {
					await new Promise<void>(resolve => { notify = resolve; });
				}
			}
		} finally {
			cleanup();
		}
	}

	async *chat(payload: ChatPayload): AsyncGenerator<StreamEvent> {
		if (!payload.session_id) {
			yield { type: "error", message: "No active session." };
			return;
		}
		yield* this.streamOnWs(payload.session_id, (ws) => {
			ws.send(JSON.stringify({
				type: "message",
				data: JSON.stringify({
					id: crypto.randomUUID(),
					role: "user",
					content: payload.message,
					timestamp: Math.floor(Date.now() / 1000),
					context: payload.context ?? null,
				} satisfies Extract<Message, { role: "user" }>),
			}));
		});
	}

	async *retry(sessionId: string): AsyncGenerator<StreamEvent> {
		yield* this.streamOnWs(sessionId, (ws) => {
			console.log("[sidecar] ws → retry");
			ws.send(JSON.stringify({ type: "retry" }));
		});
	}

	sendToolCall(tool_call: ToolCall): void {
		if (this.ws?.readyState !== WebSocket.OPEN) {
			console.warn("[sidecar] cannot send tool_call — ws not open. readyState=", this.ws?.readyState);
			return;
		}
		const payload = JSON.stringify({ type: "tool_call", tool_call });
		console.log("[sidecar] ws →", payload);
		this.ws.send(payload);
	}

	sendInterrupt(): void {
		if (this.ws?.readyState !== WebSocket.OPEN) {
			console.warn("[sidecar] cannot send interrupt — ws not open.");
			return;
		}
		const payload = JSON.stringify({ type: "interrupt" });
		console.log("[sidecar] ws →", payload);
		this.ws.send(payload);
	}

	async startCommand(name: string, paths: string[] = []): Promise<{ command_id: string }> {
		const res = await fetch(`${this.baseUrl}/command`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name, paths }),
		});
		if (!res.ok) throw new Error(`Command start failed: ${res.status}`);
		return res.json() as Promise<{ command_id: string }>;
	}

	async getCommandStatus(id: string): Promise<{ status: CommandStatus }> {
		const res = await fetch(`${this.baseUrl}/command/${encodeURIComponent(id)}/status`);
		if (!res.ok) throw new Error(`Status check failed: ${res.status}`);
		return res.json() as Promise<{ status: CommandStatus }>;
	}

	async getConversationList(): Promise<Conversation[]> {
		const res = await fetch(`${this.baseUrl}/history`);
		if (!res.ok) throw new Error(`History fetch failed: ${res.status}`);
		return res.json() as Promise<Conversation[]>;
	}

	async getConversation(session_id: string): Promise<Message[]> {
		const res = await fetch(`${this.baseUrl}/history/${encodeURIComponent(session_id)}`);
		if (!res.ok) throw new Error(`Conversation fetch failed: ${res.status}`);
		return res.json() as Promise<Message[]>;
	}

	async createSession(): Promise<{ session_id: string }> {
		const res = await fetch(`${this.baseUrl}/session`, { method: "POST" });
		if (!res.ok) throw new Error(`Session creation failed: ${res.status}`);
		return res.json() as Promise<{ session_id: string }>;
	}

	async deleteSession(session_id: string): Promise<void> {
		const res = await fetch(`${this.baseUrl}/session/${encodeURIComponent(session_id)}`, {
			method: "DELETE",
		});
		if (!res.ok) throw new Error(`Delete session failed: ${res.status}`);
	}

	async getModels(apiKey: string, apiUrl: string): Promise<string[]> {
		const url = new URL(`${this.baseUrl}/models`);
		if (apiUrl) url.searchParams.set("api_url", apiUrl);
		const res = await fetch(url.toString(), {
			headers: { "Authorization": `Bearer ${apiKey}` },
		});
		if (!res.ok) throw new Error(`Fetch models failed: ${res.status}`);
		const data = await res.json() as { models: string[] };
		return data.models;
	}

	async setModel(model: string, apiKey?: string, apiUrl?: string): Promise<void> {
		const headers: Record<string, string> = { "Content-Type": "application/json" };
		const body: Record<string, string> = { model };
		if (model !== "default" && apiKey) {
			headers["Authorization"] = `Bearer ${apiKey}`;
			if (apiUrl) body["url"] = apiUrl;
		}
		const res = await fetch(`${this.baseUrl}/model`, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
		});
		if (!res.ok) throw new Error(`Set model failed: ${res.status}`);
	}
}
