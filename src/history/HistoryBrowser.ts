import { setIcon } from "obsidian";
import { Conversation, Message } from "../types";
import { SidecarClient } from "../sidecar/SidecarClient";

interface HistoryBrowserOptions {
	onLoad: (messages: Message[], sessionId: string) => void;
}

export class HistoryBrowser {
	private el: HTMLElement;
	private listEl: HTMLElement;
	private client: SidecarClient;
	private options: HistoryBrowserOptions;
	private conversations: Conversation[] = [];
	private isOpen = false;

	constructor(parent: HTMLElement, client: SidecarClient, options: HistoryBrowserOptions) {
		this.client = client;
		this.options = options;

		this.el = parent.createDiv({ cls: "sidecar-history sidecar-hidden" });

		const header = this.el.createDiv({ cls: "sidecar-history__header" });
		header.createSpan({ cls: "sidecar-history__title", text: "Past conversations" });
		const closeBtn = header.createEl("button", {
			cls: "sidecar-btn sidecar-btn--icon",
			attr: { "aria-label": "Close history" },
		});
		setIcon(closeBtn, "x");
		closeBtn.addEventListener("click", () => this.close());

		this.listEl = this.el.createDiv({ cls: "sidecar-history__list" });

		document.addEventListener("keydown", this.handleEscape);
	}

	async open() {
		this.isOpen = true;
		this.el.removeClass("sidecar-hidden");
		this.renderList();
		try {
			const conversations = await this.client.getConversationList();
			this.setConversations(conversations);
		} catch {
			// Leave the stale list visible if fetch fails
		}
	}

	close() {
		this.isOpen = false;
		this.el.addClass("sidecar-hidden");
	}

	setConversations(conversations: Conversation[]) {
		this.conversations = conversations.slice().sort((a, b) => b.updated_at - a.updated_at);
		if (this.isOpen) this.renderList();
	}

	destroy() {
		document.removeEventListener("keydown", this.handleEscape);
		this.el.remove();
	}

	// ── Private ────────────────────────────────────────────────────────────────

	private renderList() {
		this.listEl.empty();

		if (this.conversations.length === 0) {
			const empty = this.listEl.createDiv({ cls: "sidecar-history__empty" });
			const icon = empty.createDiv();
			setIcon(icon, "messages-square");
			empty.createDiv({ text: "No past conversations yet" });
			return;
		}

		for (const conv of this.conversations) {
			this.renderRow(conv);
		}
	}

	private renderRow(conv: Conversation) {
		const row = this.listEl.createDiv({ cls: "sidecar-history__row" });

		const content = row.createDiv({ cls: "sidecar-history__row-content" });
		const topic = (conv.topic ?? "").slice(0, 30) || "Untitled";
		content.createDiv({ cls: "sidecar-history__topic", text: topic });

		const meta = content.createDiv({ cls: "sidecar-history__meta" });
		meta.createSpan({ text: formatDate(conv.updated_at) });
		if (conv.message_count !== undefined) {
			meta.createSpan({ text: ` · ${conv.message_count} messages` });
		}

		const deleteBtn = row.createEl("button", {
			cls: "sidecar-btn sidecar-history__delete",
			attr: { "aria-label": "Delete conversation" },
		});
		setIcon(deleteBtn, "x");
		deleteBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			this.deleteConversation(conv);
		});

		row.addEventListener("click", () => this.loadConversation(conv));
	}

	private async deleteConversation(conv: Conversation) {
		try {
			await this.client.deleteSession(conv.session_id);
			this.conversations = this.conversations.filter(c => c.session_id !== conv.session_id);
			this.renderList();
		} catch {
			// If delete fails, leave the list unchanged
		}
	}

	private async loadConversation(conv: Conversation) {
		this.close();
		try {
			const messages = await this.client.getConversation(conv.session_id);
			this.options.onLoad(messages, conv.session_id);
		} catch {
			// If fetch fails the panel stays in its current state
		}
	}

	private handleEscape = (e: KeyboardEvent) => {
		if (this.isOpen && e.key === "Escape") {
			e.preventDefault();
			this.close();
		}
	};
}

function formatDate(ts: number): string {
	const d = new Date(ts * 1000);
	return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
