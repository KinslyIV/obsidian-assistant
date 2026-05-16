import { setIcon } from "obsidian";
import { CommandMenu } from "./CommandMenu";
import type { ChatPanel } from "../panel";
import type MyPlugin from "../main";

interface InputBarOptions {
	onSend: (text: string) => void;
	onStop: () => void;
	onOpenPicker: () => void;
	plugin: MyPlugin;
}

export class InputBar {
	private el: HTMLElement;
	private textarea: HTMLTextAreaElement;
	private sendBtn: HTMLButtonElement;
	private commandMenu: CommandMenu;

	private modelLabel: HTMLElement;
	private modelDropdown: HTMLElement | null = null;

	private isConnected = true;
	private isStreaming = false;
	private isCommandRunning = false;
	private awaitingToolDecision = false;
	private panel: ChatPanel | null = null;
	private plugin: MyPlugin;

	private readonly onSend: (text: string) => void;
	private readonly onStop: () => void;

	constructor(parent: HTMLElement, options: InputBarOptions) {
		this.onSend = options.onSend;
		this.onStop = options.onStop;
		this.plugin = options.plugin;

		this.el = parent.createDiv({ cls: "sidecar-inputbar" });

		this.commandMenu = new CommandMenu(this.el);
		this.commandMenu.onSelect = (name: string) => {
			this.clear();
			this.panel?.runCommand(name.replace(/^\//, ""));
		};
		this.commandMenu.onClose = () => this.textarea.focus();

		const inputRow = this.el.createDiv({ cls: "sidecar-inputbar__row" });

		this.textarea = inputRow.createEl("textarea", {
			cls: "sidecar-inputbar__textarea",
			attr: { placeholder: "Message or /command…", rows: "2" },
		}) as HTMLTextAreaElement;

		this.textarea.addEventListener("input", () => this.onInput());
		this.textarea.addEventListener("keydown", (e) => this.onKeyDown(e));

		document.addEventListener("keydown", (e) => {
			if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "A") {
				e.preventDefault();
				options.onOpenPicker();
			}
		});

		// ── Model selector row ────────────────────────────────────────────────────
		const modelRow = this.el.createDiv({ cls: "sidecar-inputbar__model-row" });
		this.modelLabel = modelRow.createEl("button", {
			cls: "sidecar-btn sidecar-inputbar__model-btn",
		});

		this.sendBtn = modelRow.createEl("button", {
			cls: "sidecar-btn sidecar-btn--primary sidecar-inputbar__send",
		}) as HTMLButtonElement;
		const sendIcon = this.sendBtn.createSpan();
		setIcon(sendIcon, "send");
		this.sendBtn.createSpan({ text: "Send" });
		this.sendBtn.addEventListener("click", () => this.trySend());
		this.refreshModelLabel();

		this.modelLabel.addEventListener("click", (e) => {
			e.stopPropagation();
			if (this.modelDropdown) {
				this.closeModelDropdown();
			} else {
				this.openModelDropdown();
			}
		});

		document.addEventListener("click", () => this.closeModelDropdown());

		this.updateSendState();
	}

	setPanel(panel: ChatPanel) {
		this.panel = panel;
	}

	setConnected(connected: boolean) {
		this.isConnected = connected;
		this.textarea.disabled = !connected;
		this.updateSendState();
	}

	setStreaming(streaming: boolean) {
		this.isStreaming = streaming;
		this.updateSendState();
	}

	setAwaitingToolDecision(awaiting: boolean) {
		this.awaitingToolDecision = awaiting;
		this.updateSendState();
	}

	setCommandRunning(running: boolean) {
		this.isCommandRunning = running;
		this.commandMenu.setDisabled(running);
	}

	clear() {
		this.textarea.value = "";
		this.resizeTextarea();
		this.updateSendState();
	}

	/** Called by SettingsTab after the enabled model list changes. */
	refreshModels() {
		this.refreshModelLabel();
	}

	destroy() {
		this.commandMenu.destroy();
		this.el.remove();
	}

	// ── Model dropdown ─────────────────────────────────────────────────────────

	private refreshModelLabel() {
		const active = this.plugin.settings.activeModel;
		this.modelLabel.empty();
		this.modelLabel.createSpan({ text: active === "default" ? "Default" : active });
		const chevron = this.modelLabel.createSpan();
		setIcon(chevron, "chevron-down");
	}

	private openModelDropdown() {
		this.closeModelDropdown();

		const dropdown = this.el.createDiv({ cls: "sidecar-model-dropdown" });
		this.modelDropdown = dropdown;

		const models = ["default", ...this.plugin.settings.enabledModels];
		for (const model of models) {
			const item = dropdown.createDiv({ cls: "sidecar-model-dropdown__item" });
			item.textContent = model === "default" ? "Default" : model;
			if (model === this.plugin.settings.activeModel) {
				item.addClass("sidecar-model-dropdown__item--active");
			}

			item.addEventListener("click", async (e) => {
				e.stopPropagation();
				this.closeModelDropdown();
				if (model === this.plugin.settings.activeModel) return;
				this.plugin.settings.activeModel = model;
				await this.plugin.saveSettings();
				this.refreshModelLabel();
				await this.plugin.setModelOnServer(model);
			});
		}

		// Position above the model row
		dropdown.style.position = "absolute";
	}

	private closeModelDropdown() {
		if (this.modelDropdown) {
			this.modelDropdown.remove();
			this.modelDropdown = null;
		}
	}

	// ── Private ────────────────────────────────────────────────────────────────

	private onInput() {
		this.resizeTextarea();
		this.updateSendState();

		const val = this.textarea.value;
		if (val.startsWith("/")) {
			const query = val.slice(1);
			this.commandMenu.open(query);
			this.commandMenu.filter(query);
		} else {
			this.commandMenu.close();
		}
	}

	private onKeyDown(e: KeyboardEvent) {
		if (this.commandMenu.handleKeyDown(e)) return;

		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			this.trySend();
		}
	}

	private trySend() {
		if (this.isStreaming && !this.awaitingToolDecision) {
			this.onStop();
			return;
		}
		if (!this.canSend()) return;
		const text = this.textarea.value.trim();
		this.clear();
		this.onSend(text);
	}

	private canSend(): boolean {
		return (
			this.textarea.value.trim().length > 0 &&
			this.isConnected &&
			(!this.isStreaming || this.awaitingToolDecision)
		);
	}

	private resizeTextarea() {
		this.textarea.style.height = "auto";
		const lineHeight = parseInt(getComputedStyle(this.textarea).lineHeight, 10) || 20;
		this.textarea.style.height = `${Math.min(this.textarea.scrollHeight, lineHeight * 8)}px`;
	}

	private updateSendState() {
		const stopMode = this.isStreaming && !this.awaitingToolDecision;
		if (stopMode) {
			this.sendBtn.disabled = false;
			this.sendBtn.toggleClass("sidecar-btn--disabled", false);
			this.sendBtn.empty();
			const icon = this.sendBtn.createSpan();
			setIcon(icon, "square");
			this.sendBtn.createSpan({ text: "Stop" });
		} else {
			const can = this.canSend();
			this.sendBtn.disabled = !can;
			this.sendBtn.toggleClass("sidecar-btn--disabled", !can);
			this.sendBtn.empty();
			const icon = this.sendBtn.createSpan();
			setIcon(icon, "send");
			this.sendBtn.createSpan({ text: "Send" });
		}
	}
}
