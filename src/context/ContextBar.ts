import { TFile, setIcon } from "obsidian";
import { AttachedItem, ChatContext } from "../types";
import { FilePicker } from "./FilePicker";
import type MyPlugin from "../main";

export class ContextBar {
	private el: HTMLElement;
	private pillsEl: HTMLElement;
	private picker: FilePicker;
	private plugin: MyPlugin;

	private autoFile: string | null = null;
	private autoFileRemovedByUser = false;
	private manualItems = new Map<string, AttachedItem>();

	constructor(parent: HTMLElement, plugin: MyPlugin) {
		this.plugin = plugin;

		this.el = parent.createDiv({ cls: "sidecar-contextbar" });

		const attachBtn = this.el.createEl("button", {
			cls: "sidecar-btn sidecar-btn--icon sidecar-contextbar__attach",
			attr: { "aria-label": "Attach file or folder" },
		});
		setIcon(attachBtn, "paperclip");
		// stopPropagation prevents the document outside-click handler from
		// immediately closing the picker on the same click that opens it.
		attachBtn.addEventListener("click", (e) => {
			e.stopPropagation();
			this.openPicker();
		});

		this.pillsEl = this.el.createDiv({ cls: "sidecar-contextbar__pills" });

		// FilePicker is appended to `parent` (the inputArea wrapper), not to the
		// ContextBar element — the ContextBar has overflow-x:auto which clips
		// absolutely-positioned children.
		this.picker = new FilePicker(parent, plugin, {
			onAttachChange: (items) => this.onPickerChange(items),
		});

		this.plugin.registerEvent(
			this.plugin.app.workspace.on("active-leaf-change", () => {
				this.updateAutoAttach();
			})
		);

		this.updateAutoAttach();
	}

	openPicker() {
		this.picker.open();
	}

	getContext(): ChatContext {
		// current_file carries the auto-attached file; attached_files/folders
		// are only manually added items, never duplicating current_file.
		const autoFile = (!this.autoFileRemovedByUser && this.plugin.settings.autoAttach)
			? this.autoFile
			: null;
		return {
			current_file: autoFile,
			attached_files: [...this.manualItems.values()]
				.filter(i => i.type === "file")
				.map(i => i.path),
			attached_folders: [...this.manualItems.values()]
				.filter(i => i.type === "folder")
				.map(i => i.path),
		};
	}

	clearAfterSend() {
		this.manualItems.clear();
		this.autoFileRemovedByUser = false;
		this.picker.setAttached(new Set());
		this.updateAutoAttach();
		this.renderPills();
	}

	destroy() {
		this.picker.destroy();
		this.el.remove();
	}

	// ── Private ────────────────────────────────────────────────────────────────

	private updateAutoAttach() {
		if (!this.plugin.settings.autoAttach) {
			this.autoFile = null;
			this.renderPills();
			return;
		}

		const activeFile = this.plugin.app.workspace.getActiveFile();
		if (activeFile instanceof TFile) {
			if (activeFile.path !== this.autoFile) {
				this.autoFileRemovedByUser = false;
			}
			this.autoFile = activeFile.path;
		} else {
			this.autoFile = null;
		}

		this.renderPills();
	}

	private onPickerChange(items: AttachedItem[]) {
		this.manualItems.clear();
		for (const item of items) {
			if (item.path !== this.autoFile) {
				this.manualItems.set(item.path, item);
			}
		}
		this.renderPills();
	}

	private renderPills() {
		this.pillsEl.empty();

		if (this.autoFile && !this.autoFileRemovedByUser && this.plugin.settings.autoAttach) {
			const pill = this.createPill("file", baseName(this.autoFile));
			pill.querySelector("button")?.addEventListener("click", () => {
				this.autoFileRemovedByUser = true;
				this.renderPills();
			});
			this.pillsEl.appendChild(pill);
		}

		for (const item of this.manualItems.values()) {
			const label = item.type === "file" ? baseName(item.path) : item.path;
			const pill = this.createPill(item.type, label);
			pill.querySelector("button")?.addEventListener("click", () => {
				this.manualItems.delete(item.path);
				this.picker.setAttached(new Set(this.manualItems.keys()));
				this.renderPills();
			});
			this.pillsEl.appendChild(pill);
		}
	}

	private createPill(type: "file" | "folder", label: string): HTMLElement {
		const pill = document.createElement("span");
		pill.className = "sidecar-pill sidecar-contextbar__pill";

		const iconEl = document.createElement("span");
		iconEl.className = "sidecar-pill__icon";
		setIcon(iconEl, type === "file" ? "file-text" : "folder");
		pill.appendChild(iconEl);

		const text = document.createElement("span");
		text.className = "sidecar-pill__label";
		text.textContent = label;
		pill.appendChild(text);

		const xBtn = document.createElement("button");
		xBtn.className = "sidecar-btn sidecar-pill__remove";
		xBtn.setAttribute("aria-label", "Remove");
		setIcon(xBtn, "x");
		pill.appendChild(xBtn);

		return pill;
	}
}

function baseName(path: string): string {
	return path.split("/").pop() ?? path;
}
