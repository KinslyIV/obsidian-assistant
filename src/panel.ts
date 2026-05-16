import { ItemView, WorkspaceLeaf } from "obsidian";
import type MyPlugin from "./main";
import { ChatPayload, Message, ToolCall } from "./types";
import { SidecarClient } from "./sidecar/SidecarClient";
import { StatusBar } from "./status/StatusBar";
import { ChatView } from "./chat/ChatView";
import { InputBar } from "./chat/InputBar";
import { ContextBar } from "./context/ContextBar";
import { HistoryBrowser } from "./history/HistoryBrowser";
import { AssistantBubbleHandle, ToolCallBubbleHandle, ToolDecision } from "./chat/MessageBubble";

function decisionToToolCallPatch(d: ToolDecision): Partial<ToolCall> {
	switch (d.status) {
		case "approved":
			return { status: "approved" };
		case "rejected":
			return { status: "rejected", reason: d.reason };
		case "modified":
			return { status: "modified", final_content: d.final_content };
	}
}

export const VIEW_TYPE_CHAT = "sidecar-chat";

export class ChatPanel extends ItemView {
	plugin: MyPlugin;
	client: SidecarClient;

	private sessionId: string | null = null;
	private isStreaming = false;
	private activeCommandId: string | null = null;
	private activeCommandPoll: number | null = null;
	private activeBubble: AssistantBubbleHandle | null = null;
	private pendingToolCall: {
		handle: ToolCallBubbleHandle;
		toolCall: ToolCall;
	} | null = null;

	private statusBar!: StatusBar;
	private chatView!: ChatView;
	private contextBar!: ContextBar;
	private inputBar!: InputBar;
	private historyBrowser!: HistoryBrowser;

	constructor(leaf: WorkspaceLeaf, plugin: MyPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.client = plugin.sidecarClient;
	}

	getViewType(): string { return VIEW_TYPE_CHAT; }
	getDisplayText(): string { return "Sidecar chat"; }
	getIcon(): string { return "message-square"; }

	async onOpen() {
		const root = this.containerEl.children[1] as HTMLElement;
		root.empty();
		root.addClass("sidecar-panel");

		this.statusBar = new StatusBar(root, this.client, {
			onHistoryClick: () => this.historyBrowser.open(),
			onNewConversation: () => this.newConversation(),
		});

		this.chatView = new ChatView(root, this.plugin);

		const inputArea = root.createDiv({ cls: "sidecar-input-area" });
		this.contextBar = new ContextBar(inputArea, this.plugin);

		this.inputBar = new InputBar(inputArea, {
			onSend: (text: string) => this.handleSend(text),
			onStop: () => this.client.sendInterrupt(),
			onOpenPicker: () => this.contextBar.openPicker(),
			plugin: this.plugin,
		});

		this.inputBar.setPanel(this);

		this.historyBrowser = new HistoryBrowser(root, this.client, {
			onLoad: (messages: Message[], sessionId: string) =>
				this.loadConversation(messages, sessionId),
		});

		this.statusBar.onConnectionChange = (connected: boolean) => {
			this.inputBar.setConnected(connected);
		};

		this.client.onNewSocket = () => this.plugin.setModelOnServer(this.plugin.settings.activeModel);

		await this.initSession();
		await this.plugin.setModelOnServer(this.plugin.settings.activeModel);
	}

	async onClose(): Promise<void> {
		this.cancelActiveStream();
		if (this.activeCommandPoll !== null) {
			clearInterval(this.activeCommandPoll);
			this.activeCommandPoll = null;
		}
		this.statusBar?.destroy();
		this.contextBar?.destroy();
		this.historyBrowser?.destroy();
	}

	/**
	 * Abandon any in-flight stream / pending tool call and close the socket.
	 * Called when the panel is closing or the user navigates to a different
	 * conversation. Sends a `rejected` echo for the pending tool call so the
	 * backend can clean up its end before the socket goes away.
	 */
	private cancelActiveStream() {
		if (this.pendingToolCall) {
			const { handle, toolCall } = this.pendingToolCall;
			this.pendingToolCall = null;
			this.client.sendToolCall({ ...toolCall, status: "rejected", reason: null });
			handle.forceReject(null);
		}
		if (this.activeBubble) {
			this.activeBubble.cancel();
			this.activeBubble = null;
		}
		this.client.closeSession();
		if (this.isStreaming) {
			this.isStreaming = false;
			this.inputBar?.setStreaming(false);
		}
	}

	onClientChanged(client: SidecarClient) {
		this.client = client;
		this.client.onNewSocket = () => this.plugin.setModelOnServer(this.plugin.settings.activeModel);
		this.statusBar.setClient(client);
	}

	onModelListChanged() {
		this.inputBar.refreshModels();
	}

	// ── Session lifecycle ──────────────────────────────────────────────────────

	private async initSession() {
		try {
			const conversations = await this.client.getConversationList();
			this.historyBrowser.setConversations(conversations);

			const latest = conversations.sort((a, b) => b.updated_at - a.updated_at)[0];
			if (latest) {
				const messages = await this.client.getConversation(latest.session_id);
				this.sessionId = latest.session_id;
				this.renderMessages(messages);
				this.chatView.scrollToBottom();
			}
		} catch {
			// Backend not yet available — StatusBar health poll surfaces the disconnect
		}
	}

	private async newConversation() {
		this.cancelActiveStream();
		try {
			const { session_id } = await this.client.createSession();
			this.sessionId = session_id;
			this.chatView.clearMessages();
			await this.plugin.setModelOnServer(this.plugin.settings.activeModel);
		} catch {
			// Silently ignore — sidecar may be disconnected
		}
	}

	private async loadConversation(messages: Message[], sessionId: string) {
		// Always abandon any in-flight stream — the visible bubble is about to be removed.
		this.cancelActiveStream();
		this.sessionId = sessionId;
		this.chatView.clearMessages();
		this.renderMessages(messages);
		this.chatView.scrollToBottom();
		await this.plugin.setModelOnServer(this.plugin.settings.activeModel);
	}

	private renderMessages(messages: Message[]) {
		for (const msg of messages) {
			if (msg.role === "user") {
				this.chatView.addUserMessage(msg.content, msg.context ?? null, msg.timestamp * 1000);
			} else if (msg.role === "assistant") {
				const bubble = this.chatView.startAssistantMessage();
				bubble.clearDots();
				if (msg.thinking) bubble.appendThinking(msg.thinking);
				bubble.appendInstant(msg.content);
				void bubble.finalize(msg.content);
			} else if (msg.role === "command") {
				const { setStatus } = this.chatView.addCommandMessage(msg.command);
				if (msg.command_status === "completed") setStatus("done");
				else if (msg.command_status === "failed") setStatus("failed");
			} else if (msg.role === "tool") {
				this.chatView.addPastToolBubble(msg);
			}
		}
	}

	// ── Send flow ──────────────────────────────────────────────────────────────

	private async handleSend(text: string) {
		// If a tool call is awaiting a decision, route the typed message as a
		// rejection reason instead of sending it as a normal chat message.
		if (this.pendingToolCall) {
			const { handle, toolCall } = this.pendingToolCall;
			this.pendingToolCall = null;
			this.client.sendToolCall({ ...toolCall, status: "rejected", reason: text });
			handle.forceReject(text);
			return;
		}
		if (this.isStreaming) return;
		if (!this.sessionId) {
			try {
				const { session_id } = await this.client.createSession();
				this.sessionId = session_id;
			} catch {
				return;
			}
		}
		const context = this.contextBar.getContext();
		const payload: ChatPayload = { message: text, session_id: this.sessionId, context };
		this.chatView.addUserMessage(text, context);
		this.contextBar.clearAfterSend();
		await this.streamPayload(payload);
	}

	private async streamPayload(payload: ChatPayload, retryBubble = false, retryMode = false) {
		let bubble = retryBubble
			? this.chatView.replaceLastAssistantMessage()
			: this.chatView.startAssistantMessage();
		this.activeBubble = bubble;

		this.isStreaming = true;
		this.inputBar.setStreaming(true);

		const toolHandles = new Map<string, ToolCallBubbleHandle>();
		let fullBuffer = "";
		let firstToken = true;
		let needsNewBubble = false;
		let tokenTimer: ReturnType<typeof setTimeout> | null = null;
		let timedOut = false;
		let cancelled = false;

		const resetTimer = () => {
			if (tokenTimer) clearTimeout(tokenTimer);
			tokenTimer = setTimeout(() => {
				timedOut = true;
				bubble.showTimeout(() => this.streamPayload(payload, true, true));
				this.isStreaming = false;
				this.inputBar.setStreaming(false);
			}, 210_000);
		};

		const ensureBubble = () => {
			if (needsNewBubble) {
				bubble = this.chatView.startAssistantMessage();
				this.activeBubble = bubble;
				needsNewBubble = false;
				firstToken = true;
			}
		};

		resetTimer();

		const eventSource = retryMode && this.sessionId
			? this.client.retry(this.sessionId)
			: this.client.chat(payload);

		try {
			for await (const event of eventSource) {
				if (timedOut || cancelled) break;
				// activeBubble being null means the panel/conversation was abandoned.
				if (this.activeBubble === null) { cancelled = true; break; }

				if (event.type === "thinking") {
					resetTimer();
					ensureBubble();
					if (firstToken) {
						bubble.clearToolStatus();
						bubble.clearDots();
						firstToken = false;
					}
					bubble.appendThinking(event.content);
				} else if (event.type === "tool") {
					resetTimer();
					ensureBubble();
					bubble.setToolStatus(event.message);
				} else if (event.type === "token") {
					resetTimer();
					ensureBubble();
					if (firstToken) {
						bubble.clearToolStatus();
						bubble.clearDots();
						firstToken = false;
					}
					fullBuffer += event.content;
					bubble.appendStream(event.content);
				} else if (event.type === "tool_call") {
					console.log("[panel] tool_call received:", event.tool_call);
					if (tokenTimer) clearTimeout(tokenTimer);
					if (!needsNewBubble && firstToken) bubble.clearDots();
					fullBuffer = "";
					const incoming = event.tool_call;
					const handle = this.chatView.addToolCallBubble(incoming);
					this.pendingToolCall = { handle, toolCall: incoming };
					this.inputBar.setAwaitingToolDecision(true);
					console.log("[panel] tool call bubble shown, awaiting decision…");
					const decision = await handle.decision;
					const wasForced = handle.wasForceRejected();
					this.pendingToolCall = null;
					this.inputBar.setAwaitingToolDecision(false);
					console.log("[panel] user decision:", decision, "forced:", wasForced);
					if (wasForced) {
						// handleSend / cancelActiveStream already sent the reject.
						// If the user typed a message as the reason, stay in the
						// loop so the LLM can respond; otherwise we're abandoning.
						if (decision.status === "rejected" && decision.reason) {
							needsNewBubble = true;
							resetTimer();
							continue;
						}
						cancelled = true;
						break;
					}
					this.client.sendToolCall({ ...incoming, ...decisionToToolCallPatch(decision) });
					toolHandles.set(incoming.id, handle);
					needsNewBubble = true;
					resetTimer();
				} else if (event.type === "tool_result") {
					const h = toolHandles.get(event.message.id);
					if (h && event.message.result) h.appendResult(event.message.result);
				} else if (event.type === "canceled") {
					if (tokenTimer) clearTimeout(tokenTimer);
					if (!needsNewBubble) {
						await bubble.finalize(fullBuffer);
					}
					break;
				} else if (event.type === "done") {
					if (tokenTimer) clearTimeout(tokenTimer);
					if (!needsNewBubble) {
						await bubble.finalize(fullBuffer);
					}
					if (event.session_id) this.sessionId = event.session_id;
					break;
				} else if (event.type === "error") {
					if (tokenTimer) clearTimeout(tokenTimer);
					ensureBubble();
					bubble.showError(event.message, () => this.streamPayload(payload, true, true));
					break;
				}
			}
		} catch {
			if (tokenTimer) clearTimeout(tokenTimer);
			if (!cancelled && this.activeBubble) {
				ensureBubble();
				bubble.showError("Connection lost during streaming.", () => this.streamPayload(payload, true, true));
			}
		}

		if (this.activeBubble === bubble) this.activeBubble = null;

		if (!timedOut) {
			this.isStreaming = false;
			this.inputBar.setStreaming(false);
		}
	}

	// ── Command flow ───────────────────────────────────────────────────────────

	async runCommand(name: string) {
		if (this.activeCommandId !== null) return;

		const ctx = this.contextBar.getContext();
		const paths = [
			...(ctx.current_file ? [ctx.current_file] : []),
			...ctx.attached_files,
			...ctx.attached_folders,
		];

		let commandId: string;
		try {
			const result = await this.client.startCommand(name, paths);
			commandId = result.command_id;
		} catch {
			this.chatView.addCommandMessage(name).setStatus("failed");
			return;
		}

		this.activeCommandId = commandId;
		const { setStatus } = this.chatView.addCommandMessage(name);
		this.inputBar.setCommandRunning(true);
		this.statusBar.setCommandStatus("running", name);

		this.activeCommandPoll = this.plugin.registerInterval(
			window.setInterval(async () => {
				try {
					const { status } = await this.client.getCommandStatus(commandId);
					if (status === "completed") {
						this.clearCommandPoll();
						setStatus("done");
						this.statusBar.setCommandStatus("done", name);
						this.inputBar.setCommandRunning(false);
					} else if (status === "failed") {
						this.clearCommandPoll();
						setStatus("failed");
						this.statusBar.setCommandStatus("failed", name);
						this.inputBar.setCommandRunning(false);
					}
				} catch {
					// Network error — retry on next poll tick
				}
			}, 30_000)
		);
	}

	private clearCommandPoll() {
		if (this.activeCommandPoll !== null) {
			clearInterval(this.activeCommandPoll);
			this.activeCommandPoll = null;
		}
		this.activeCommandId = null;
	}
}
