import { MarkdownRenderer, Component, setIcon } from "obsidian";
import { diffLines } from "diff";
import { ChatContext, ToolCall, ToolMessage } from "../types";
import type MyPlugin from "../main";

export interface AssistantBubbleHandle {
	el: HTMLElement;
	clearDots: () => void;
	setToolStatus: (message: string) => void;
	clearToolStatus: () => void;
	appendThinking: (text: string) => void;
	appendStream: (text: string) => void;
	appendInstant: (text: string) => void;
	finalize: (fullBuffer: string) => Promise<void>;
	showError: (msg: string, onRetry?: () => void) => void;
	showTimeout: (onRetry: () => void) => void;
	cancel: () => void;
}

export interface CommandBubbleHandle {
	el: HTMLElement;
	setStatus: (status: "done" | "failed") => void;
}

export type ToolDecision =
	| { status: "approved" }
	| { status: "rejected"; reason: string | null }
	| { status: "modified"; final_content: string };

export interface ToolCallBubbleHandle {
	el: HTMLElement;
	decision: Promise<ToolDecision>;
	wasForceRejected: () => boolean;
	/** Resolve the bubble externally as a rejection (e.g. user typed a chat
	 *  message instead of clicking, or the panel is closing). */
	forceReject: (reason: string | null) => void;
	appendResult: (result: string) => void;
}

export function createUserBubble(
	parent: HTMLElement,
	text: string,
	context: ChatContext | null,
	timestamp = Date.now(),
): HTMLElement {
	const el = parent.createDiv({ cls: "sidecar-bubble sidecar-bubble--user" });
	el.createDiv({ cls: "sidecar-bubble__text sidecar-selectable", text });

	if (context) {
		const pills = [
			...context.attached_files.map(p => ({ path: p, type: "file" as const })),
			...context.attached_folders.map(p => ({ path: p, type: "folder" as const })),
			...(context.current_file ? [{ path: context.current_file, type: "file" as const }] : []),
		];
		if (pills.length > 0) {
			const row = el.createDiv({ cls: "sidecar-bubble__context-pills" });
			for (const item of pills) {
				const label = item.type === "file" ? baseName(item.path) : item.path;
				const pill = row.createSpan({ cls: "sidecar-pill" });
				const iconEl = pill.createSpan({ cls: "sidecar-pill__icon" });
				setIcon(iconEl, item.type === "file" ? "file-text" : "folder");
				pill.createSpan({ cls: "sidecar-pill__label", text: label });
			}
		}
	}

	el.createDiv({ cls: "sidecar-bubble__timestamp", text: formatTime(timestamp) });

	return el;
}

const TYPING_INTERVAL_MS = 22;

export function createAssistantBubble(parent: HTMLElement, plugin: MyPlugin): AssistantBubbleHandle {
	const el = parent.createDiv({ cls: "sidecar-bubble sidecar-bubble--assistant" });
	let toolStatusEl: HTMLElement | null = null;
	const dotsEl = el.createDiv({ cls: "sidecar-bubble__dots" });
	dotsEl.createSpan({ cls: "sidecar-dots", text: "···" });

	let dotsCleared = false;
	let thinkingContentEl: HTMLElement | null = null;
	let thinkingDetails: HTMLDetailsElement | null = null;
	let contentEl: HTMLElement | null = null;
	let tailEl: HTMLElement | null = null;

	let queue: string[] = [];
	let drainTimer: ReturnType<typeof setInterval> | null = null;
	let accumulated = "";       // committed segments (rendered as markdown)
	let segmentBuffer = "";     // current line, chars revealed but not yet committed
	let cancelled = false;
	let drainResolvers: Array<() => void> = [];

	const ensureContentEl = () => {
		if (!contentEl) {
			contentEl = el.createDiv({ cls: "sidecar-bubble__segment sidecar-selectable" });
		}
	};

	const renderAccumulated = () => {
		ensureContentEl();
		contentEl!.empty();
		MarkdownRenderer.render(plugin.app, accumulated, contentEl!, "", plugin as unknown as Component);
	};

	const ensureTailEl = () => {
		if (!tailEl) {
			tailEl = el.createDiv({ cls: "sidecar-bubble__tail sidecar-selectable" });
		}
	};

	const stopDrain = () => {
		if (drainTimer !== null) {
			clearInterval(drainTimer);
			drainTimer = null;
		}
	};

	const flushDrainResolvers = () => {
		const resolvers = drainResolvers;
		drainResolvers = [];
		for (const r of resolvers) r();
	};

	const tick = () => {
		if (cancelled) {
			stopDrain();
			flushDrainResolvers();
			return;
		}
		if (queue.length === 0) {
			stopDrain();
			flushDrainResolvers();
			return;
		}
		const ch = queue.shift()!;
		segmentBuffer += ch;
		if (ch === "\n") {
			accumulated += segmentBuffer;
			segmentBuffer = "";
			renderAccumulated();
			if (tailEl) {
				tailEl.empty();
				el.appendChild(tailEl); // keep tail after contentEl
			}
		} else {
			ensureTailEl();
			tailEl!.appendText(ch);
		}
	};

	const startDrain = () => {
		if (drainTimer !== null || cancelled) return;
		drainTimer = setInterval(tick, TYPING_INTERVAL_MS);
	};

	const waitForDrain = (): Promise<void> => {
		if (queue.length === 0 && drainTimer === null) return Promise.resolve();
		return new Promise<void>(resolve => { drainResolvers.push(resolve); });
	};

	const commitTail = () => {
		if (segmentBuffer.length > 0) {
			accumulated += segmentBuffer;
			segmentBuffer = "";
			renderAccumulated();
		}
		if (tailEl) {
			tailEl.remove();
			tailEl = null;
		}
	};

	return {
		el,

		clearDots() {
			if (dotsCleared) return;
			dotsCleared = true;
			dotsEl.remove();
		},

		setToolStatus(message: string) {
			if (!message) return;
			if (!toolStatusEl) {
				toolStatusEl = el.createDiv({ cls: "sidecar-bubble__tool-status" });
				if (dotsEl.isConnected) el.insertBefore(toolStatusEl, dotsEl);
			}
			toolStatusEl.setText(message);
			dotsEl.addClass("sidecar-bubble__dots--compact");
		},

		clearToolStatus() {
			if (toolStatusEl) {
				toolStatusEl.remove();
				toolStatusEl = null;
			}
			dotsEl.removeClass("sidecar-bubble__dots--compact");
		},

		appendThinking(text: string) {
			if (!thinkingDetails) {
				thinkingDetails = el.createEl("details", { cls: "sidecar-thinking" }) as HTMLDetailsElement;
				thinkingDetails.open = true;
				thinkingDetails.createEl("summary", {
					cls: "sidecar-thinking__summary",
					text: "Thinking…",
				});
				thinkingContentEl = thinkingDetails.createDiv({ cls: "sidecar-thinking__content" });
			}
			if (thinkingContentEl) {
				thinkingContentEl.appendText(text);
			}
		},

		appendStream(text: string) {
			if (cancelled || !text) return;
			for (const ch of text) queue.push(ch);
			startDrain();
		},

		appendInstant(text: string) {
			if (cancelled || !text) return;
			accumulated += text;
			renderAccumulated();
		},

		async finalize(fullBuffer: string): Promise<void> {
			if (cancelled) return;
			await waitForDrain();
			if (cancelled) return;
			commitTail();

			if (thinkingDetails) {
				thinkingDetails.open = false;
				const summary = thinkingDetails.querySelector("summary");
				if (summary) summary.textContent = "Reasoning";
			}

			const footer = el.createDiv({ cls: "sidecar-bubble__footer" });
			footer.createSpan({
				cls: "sidecar-bubble__timestamp",
				text: formatTime(Date.now()),
			});
			const copyBtn = footer.createEl("button", {
				cls: "sidecar-btn sidecar-bubble__copy",
				attr: { "aria-label": "Copy response" },
			});
			setIcon(copyBtn, "copy");
			copyBtn.addEventListener("click", () => {
				navigator.clipboard.writeText(fullBuffer);
			});
		},

		showError(msg: string, onRetry?: () => void) {
			cancelled = true;
			stopDrain();
			flushDrainResolvers();
			if (toolStatusEl) {
				toolStatusEl.remove();
				toolStatusEl = null;
			}
			dotsEl.remove();
			const wrap = el.createDiv({ cls: "sidecar-bubble__error" });
			const icon = wrap.createSpan();
			setIcon(icon, "alert-circle");
			wrap.createSpan({ cls: "sidecar-selectable", text: msg });
			if (onRetry) {
				const retryBtn = wrap.createEl("button", { cls: "sidecar-btn", text: "Retry" });
				retryBtn.addEventListener("click", () => {
					wrap.remove();
					onRetry();
				});
			}
		},

		showTimeout(onRetry: () => void) {
			cancelled = true;
			stopDrain();
			flushDrainResolvers();
			if (toolStatusEl) {
				toolStatusEl.remove();
				toolStatusEl = null;
			}
			dotsEl.remove();
			const wrap = el.createDiv({ cls: "sidecar-bubble__timeout" });
			const icon = wrap.createSpan();
			setIcon(icon, "alert-triangle");
			wrap.createSpan({ text: "Response timed out." });
			const retryBtn = wrap.createEl("button", { cls: "sidecar-btn", text: "Retry" });
			retryBtn.addEventListener("click", () => {
				wrap.remove();
				onRetry();
			});
		},

		cancel() {
			cancelled = true;
			queue = [];
			stopDrain();
			flushDrainResolvers();
		},
	};
}

function renderDiffLines(container: HTMLElement, original: string, modified: string) {
	container.empty();
	const changes = diffLines(original, modified);
	for (const change of changes) {
		const lines = change.value.split("\n");
		if (lines[lines.length - 1] === "") lines.pop();
		for (const line of lines) {
			const lineEl = container.createDiv({ cls: "sidecar-diff__line" });
			if (change.added) {
				lineEl.addClass("sidecar-diff__line--added");
				lineEl.createSpan({ cls: "sidecar-diff__gutter", text: "+" });
			} else if (change.removed) {
				lineEl.addClass("sidecar-diff__line--removed");
				lineEl.createSpan({ cls: "sidecar-diff__gutter", text: "−" });
			} else {
				lineEl.createSpan({ cls: "sidecar-diff__gutter", text: " " });
			}
			lineEl.createSpan({ cls: "sidecar-diff__text sidecar-selectable", text: line });
		}
	}
}

const TOOL_LABELS: Record<ToolCall["action"], string> = {
	write_note: "Write note",
	edit_note: "Edit note",
	python_repl: "Python REPL",
};
const TOOL_ICONS: Record<ToolCall["action"], string> = {
	write_note: "file-plus",
	edit_note: "file-pen",
	python_repl: "terminal",
};

function renderToolHeader(el: HTMLElement, action: ToolCall["action"], path: string) {
	const header = el.createDiv({ cls: "sidecar-tool-call__header" });
	const actionIcon = header.createSpan({ cls: "sidecar-tool-call__action" });
	setIcon(actionIcon, TOOL_ICONS[action]);
	header.createSpan({ cls: "sidecar-tool-call__title", text: `${TOOL_LABELS[action]} — ${baseName(path)}` });
}

interface ToolBodyHandle {
	body: HTMLElement;
	contentView: HTMLElement;
	setText: (text: string) => void;
}

function renderToolBody(
	parent: HTMLElement,
	content: string,
	action: ToolCall["action"],
	plugin?: MyPlugin,
	modified?: string | null,
): ToolBodyHandle {
	const body = parent.createDiv({
		cls: "sidecar-tool-call__body sidecar-tool-call__body--collapsed",
		attr: { role: "button", tabindex: "0", "aria-expanded": "false", "aria-label": "Toggle content" },
	});
	const chevron = body.createSpan({ cls: "sidecar-tool-call__chevron" });
	setIcon(chevron, "chevron-down");

	let contentView: HTMLElement;
	let setText: (text: string) => void;

	if (action === "edit_note" && modified != null) {
		const diffEl = body.createDiv({ cls: "sidecar-tool-call__diff sidecar-selectable" });
		renderDiffLines(diffEl, content, modified);
		contentView = diffEl;
		setText = (newModified: string) => { renderDiffLines(diffEl, content, newModified); };
	} else if ((action === "write_note" || action === "python_repl") && plugin) {
		const wrap = (text: string) => action === "python_repl" ? "```python\n" + text + "\n```" : text;
		const mdEl = body.createDiv({ cls: "sidecar-tool-call__md-content sidecar-selectable" });
		MarkdownRenderer.render(plugin.app, wrap(content), mdEl, "", plugin as unknown as Component);
		contentView = mdEl;
		setText = (text: string) => {
			mdEl.empty();
			MarkdownRenderer.render(plugin.app, wrap(text), mdEl, "", plugin as unknown as Component);
		};
	} else {
		const pre = body.createEl("pre", { cls: "sidecar-tool-call__content sidecar-selectable" });
		const codeEl = pre.createEl("code", { text: content });
		contentView = pre;
		setText = (text: string) => { codeEl.setText(text); };
	}

	let expanded = false;
	const toggleExpanded = () => {
		expanded = !expanded;
		body.toggleClass("sidecar-tool-call__body--collapsed", !expanded);
		body.toggleClass("sidecar-tool-call__body--expanded", expanded);
		body.setAttr("aria-expanded", String(expanded));
	};
	body.addEventListener("click", (e) => {
		const sel = window.getSelection();
		if (sel && sel.toString().length > 0 && body.contains(sel.anchorNode)) return;
		if ((e.target as HTMLElement).closest("a")) return;
		if (body.hasClass("sidecar-tool-call__body--editing")) return;
		toggleExpanded();
	});
	body.addEventListener("keydown", (e) => {
		if (body.hasClass("sidecar-tool-call__body--editing")) return;
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			toggleExpanded();
		}
	});

	return { body, contentView, setText };
}

function appendStatusBadge(
	el: HTMLElement,
	status: "approved" | "rejected" | "modified",
) {
	el.addClass(
		status === "approved" ? "sidecar-bubble--tool-call-approved" :
		status === "rejected" ? "sidecar-bubble--tool-call-rejected" :
		"sidecar-bubble--tool-call-modified",
	);
	const wrap = el.createDiv({ cls: "sidecar-tool-call__status" });
	const icon = wrap.createSpan();
	setIcon(icon, status === "approved" ? "check" : status === "rejected" ? "x" : "pencil");
	wrap.createSpan({
		text: status === "approved" ? "Approved" : status === "rejected" ? "Rejected" : "Modified",
	});
}

function appendReason(el: HTMLElement, reason: string) {
	const block = el.createDiv({ cls: "sidecar-tool-call__reason sidecar-selectable" });
	block.createDiv({ cls: "sidecar-tool-call__reason-label", text: "Reason" });
	block.createDiv({ cls: "sidecar-tool-call__reason-text", text: reason });
}

function appendToolResult(el: HTMLElement, result: string) {
	const block = el.createDiv({ cls: "sidecar-tool-call__result sidecar-selectable" });
	block.createDiv({ cls: "sidecar-tool-call__result-label", text: "Result" });
	block.createEl("pre", { cls: "sidecar-tool-call__result-content", text: result });
}

export function createToolCallBubble(
	parent: HTMLElement,
	toolCall: ToolCall,
	plugin: MyPlugin,
): ToolCallBubbleHandle {
	const el = parent.createDiv({ cls: "sidecar-bubble sidecar-bubble--tool-call" });

	renderToolHeader(el, toolCall.action, toolCall.path);

	if (toolCall.prompt) {
		el.createDiv({ cls: "sidecar-tool-call__prompt", text: toolCall.prompt });
	}

	el.createDiv({ cls: "sidecar-tool-call__path", text: toolCall.path });

	const bodyHandle = renderToolBody(
		el,
		toolCall.content,
		toolCall.action,
		plugin,
		toolCall.action === "edit_note" ? toolCall.final_content : null,
	);

	const actions = el.createDiv({ cls: "sidecar-tool-call__actions" });

	const editBtn = actions.createEl("button", {
		cls: "sidecar-btn sidecar-tool-call__btn sidecar-tool-call__btn--edit",
		text: "Edit",
	});
	const rejectBtn = actions.createEl("button", {
		cls: "sidecar-btn sidecar-tool-call__btn sidecar-tool-call__btn--reject",
		text: "Reject",
	});
	const approveBtn = actions.createEl("button", {
		cls: "sidecar-btn sidecar-tool-call__btn sidecar-tool-call__btn--approve",
		text: "Approve",
	});

	let resolveDecision!: (d: ToolDecision) => void;
	const decision = new Promise<ToolDecision>(resolve => { resolveDecision = resolve; });
	let resolved = false;
	let forceRejected = false;

	let editing = false;
	let hasBeenEdited = false;
	let currentContent = toolCall.action === "edit_note"
		? (toolCall.final_content ?? "")
		: toolCall.content;
	let textarea: HTMLTextAreaElement | null = null;

	const exitEditMode = () => {
		if (!editing || !textarea) return;
		currentContent = textarea.value;
		bodyHandle.setText(currentContent);
		textarea.remove();
		textarea = null;
		bodyHandle.contentView.show();
		bodyHandle.body.removeClass("sidecar-tool-call__body--editing");
		editing = false;
		editBtn.setText("Edit");
	};

	const enterEditMode = () => {
		if (editing || resolved) return;
		editing = true;
		hasBeenEdited = true;
		bodyHandle.body.addClass("sidecar-tool-call__body--editing");
		bodyHandle.body.removeClass("sidecar-tool-call__body--collapsed");
		bodyHandle.body.addClass("sidecar-tool-call__body--expanded");
		bodyHandle.body.setAttr("aria-expanded", "true");
		bodyHandle.contentView.hide();

		textarea = bodyHandle.body.createEl("textarea", {
			cls: "sidecar-tool-call__editor sidecar-selectable",
		}) as HTMLTextAreaElement;
		textarea.value = currentContent;
		textarea.rows = Math.min(20, Math.max(6, currentContent.split("\n").length));
		textarea.focus();
		textarea.addEventListener("click", e => e.stopPropagation());
		textarea.addEventListener("keydown", e => e.stopPropagation());

		editBtn.setText("Done");
	};

	const finalize = (chosen: ToolDecision, sourceForced = false) => {
		if (resolved) return;
		resolved = true;
		forceRejected = sourceForced;

		// Safety cleanup if textarea is still open (e.g. Reject while editing).
		if (textarea) {
			textarea.remove();
			textarea = null;
			bodyHandle.contentView.show();
			bodyHandle.body.removeClass("sidecar-tool-call__body--editing");
		}

		actions.remove();
		appendStatusBadge(el, chosen.status);
		if (chosen.status === "rejected" && chosen.reason) {
			appendReason(el, chosen.reason);
		}

		resolveDecision(chosen);
	};

	editBtn.addEventListener("click", () => {
		if (editing) exitEditMode();
		else enterEditMode();
	});

	rejectBtn.addEventListener("click", () => {
		finalize({ status: "rejected", reason: null });
	});

	approveBtn.addEventListener("click", () => {
		if (editing) exitEditMode();
		if (hasBeenEdited) {
			finalize({ status: "modified", final_content: currentContent });
		} else {
			finalize({ status: "approved" });
		}
	});

	return {
		el,
		decision,
		wasForceRejected: () => forceRejected,
		forceReject: (reason: string | null) => {
			finalize({ status: "rejected", reason }, true);
		},
		appendResult: (result: string) => {
			appendToolResult(el, result);
		},
	};
}

export function createPastToolBubble(
	parent: HTMLElement,
	msg: ToolMessage,
	plugin: MyPlugin,
): HTMLElement {
	const el = parent.createDiv({ cls: "sidecar-bubble sidecar-bubble--tool-call" });

	renderToolHeader(el, msg.tool_action, msg.tool_path);
	el.createDiv({ cls: "sidecar-tool-call__path", text: msg.tool_path });

	if (msg.tool_action === "edit_note") {
		// content = original, tool_final_content = what was applied (null if rejected)
		renderToolBody(el, msg.content, "edit_note", plugin, msg.tool_final_content);
	} else {
		const display = msg.tool_status === "modified" && !!msg.tool_final_content
			? msg.tool_final_content
			: msg.content;
		renderToolBody(el, display, msg.tool_action, plugin);
	}

	appendStatusBadge(el, msg.tool_status);

	if (msg.tool_status === "rejected" && msg.tool_reason) {
		appendReason(el, msg.tool_reason);
	}

	if (msg.result) {
		appendToolResult(el, msg.result);
	}

	return el;
}

export function createCommandBubble(parent: HTMLElement, name: string): CommandBubbleHandle {
	const el = parent.createDiv({ cls: "sidecar-bubble sidecar-bubble--command" });
	const iconEl = el.createSpan({ cls: "sidecar-bubble__cmd-icon sidecar-spin" });
	setIcon(iconEl, "loader-2");
	const textEl = el.createSpan({ text: `olw ${name} — Running…` });

	return {
		el,
		setStatus(status: "done" | "failed") {
			iconEl.removeClass("sidecar-spin");
			iconEl.empty();
			if (status === "done") {
				setIcon(iconEl, "check");
				textEl.setText(`olw ${name} — Done`);
				el.addClass("sidecar-bubble--command-done");
			} else {
				setIcon(iconEl, "x");
				textEl.setText(`olw ${name} — Failed`);
				el.addClass("sidecar-bubble--command-failed");
			}
		},
	};
}

function baseName(path: string): string {
	return path.split("/").pop() ?? path;
}

function formatTime(ms: number): string {
	return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}
