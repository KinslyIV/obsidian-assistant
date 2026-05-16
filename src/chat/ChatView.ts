import { setIcon } from "obsidian";
import { ChatContext, ToolCall, ToolMessage } from "../types";
import {
	AssistantBubbleHandle,
	CommandBubbleHandle,
	ToolCallBubbleHandle,
	createAssistantBubble,
	createCommandBubble,
	createPastToolBubble,
	createToolCallBubble,
	createUserBubble,
} from "./MessageBubble";
import type MyPlugin from "../main";

export class ChatView {
	private el: HTMLElement;
	private listEl: HTMLElement;
	private scrollBtn: HTMLElement;
	private plugin: MyPlugin;
	private userScrolledUp = false;
	private lastAssistantBubble: AssistantBubbleHandle | null = null;

	constructor(parent: HTMLElement, plugin: MyPlugin) {
		this.plugin = plugin;
		this.el = parent.createDiv({ cls: "sidecar-chatview" });

		this.listEl = this.el.createDiv({ cls: "sidecar-chatview__list" });
		this.renderEmptyState();

		this.scrollBtn = this.el.createDiv({
			cls: "sidecar-chatview__scroll-btn sidecar-hidden",
			attr: { "aria-label": "Scroll to bottom" },
		});
		setIcon(this.scrollBtn, "chevron-down");
		this.scrollBtn.addEventListener("click", () => this.scrollToBottom());

		this.listEl.addEventListener("scroll", () => this.onScroll());
	}

	addUserMessage(text: string, context: ChatContext | null, timestamp?: number): HTMLElement {
		this.clearEmptyState();
		const el = createUserBubble(this.listEl, text, context, timestamp);
		this.maybeScrollToBottom();
		return el;
	}

	startAssistantMessage(): AssistantBubbleHandle {
		this.clearEmptyState();
		const handle = createAssistantBubble(this.listEl, this.plugin);
		this.lastAssistantBubble = handle;
		this.maybeScrollToBottom();
		return handle;
	}

	replaceLastAssistantMessage(): AssistantBubbleHandle {
		if (this.lastAssistantBubble) {
			const oldEl = this.lastAssistantBubble.el;
			const handle = createAssistantBubble(this.listEl, this.plugin);
			oldEl.replaceWith(handle.el);
			this.lastAssistantBubble = handle;
			return handle;
		}
		return this.startAssistantMessage();
	}

	addCommandMessage(name: string): CommandBubbleHandle {
		this.clearEmptyState();
		const handle = createCommandBubble(this.listEl, name);
		this.maybeScrollToBottom();
		return handle;
	}

	addToolCallBubble(toolCall: ToolCall): ToolCallBubbleHandle {
		this.clearEmptyState();
		const handle = createToolCallBubble(this.listEl, toolCall, this.plugin);
		this.maybeScrollToBottom();
		return handle;
	}

	addPastToolBubble(msg: ToolMessage): HTMLElement {
		this.clearEmptyState();
		const el = createPastToolBubble(this.listEl, msg, this.plugin);
		this.maybeScrollToBottom();
		return el;
	}

	clearMessages() {
		this.listEl.empty();
		this.lastAssistantBubble = null;
		this.userScrolledUp = false;
		this.scrollBtn.addClass("sidecar-hidden");
		this.renderEmptyState();
	}

	scrollToBottom() {
		this.listEl.scrollTop = this.listEl.scrollHeight;
		this.userScrolledUp = false;
		this.scrollBtn.addClass("sidecar-hidden");
	}

	// ── Private ────────────────────────────────────────────────────────────────

	private renderEmptyState() {
		if (this.listEl.childElementCount === 0) {
			const empty = this.listEl.createDiv({ cls: "sidecar-chatview__empty" });
			const icon = empty.createDiv();
			setIcon(icon, "message-square");
			empty.createDiv({
				cls: "sidecar-chatview__empty-title",
				text: "Start a conversation",
			});
			empty.createDiv({
				cls: "sidecar-chatview__empty-hint",
				text: "Type a message or / for commands",
			});
		}
	}

	private clearEmptyState() {
		const empty = this.listEl.querySelector(".sidecar-chatview__empty");
		empty?.remove();
	}

	private onScroll() {
		const { scrollTop, scrollHeight, clientHeight } = this.listEl;
		const atBottom = scrollHeight - scrollTop - clientHeight < 8;
		this.userScrolledUp = !atBottom;
		if (atBottom) {
			this.scrollBtn.addClass("sidecar-hidden");
		} else {
			this.scrollBtn.removeClass("sidecar-hidden");
		}
	}

	private maybeScrollToBottom() {
		if (!this.userScrolledUp) this.scrollToBottom();
	}
}
