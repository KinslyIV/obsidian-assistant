import { TFolder, setIcon } from "obsidian";
import { AttachedItem } from "../types";
import type MyPlugin from "../main";

interface FilePickerOptions {
	onAttachChange: (items: AttachedItem[]) => void;
}

interface Entry {
	path: string;
	type: "file" | "folder";
	el: HTMLElement;
}

export class FilePicker {
	private el: HTMLElement;
	private listEl: HTMLElement;
	private searchEl: HTMLInputElement;
	private plugin: MyPlugin;
	private options: FilePickerOptions;

	private attached = new Set<string>();
	private allFiles: string[] = [];
	private allFolders: string[] = [];
	private isOpen = false;

	private visibleEntries: Entry[] = [];
	private focusedIndex = -1;

	constructor(parent: HTMLElement, plugin: MyPlugin, options: FilePickerOptions) {
		this.plugin = plugin;
		this.options = options;

		this.el = parent.createDiv({ cls: "sidecar-filepicker sidecar-hidden" });

		const header = this.el.createDiv({ cls: "sidecar-filepicker__header" });

		const searchIcon = header.createSpan({ cls: "sidecar-filepicker__search-icon" });
		setIcon(searchIcon, "search");

		this.searchEl = header.createEl("input", {
			cls: "sidecar-filepicker__search",
			attr: { type: "text", placeholder: "Search files and folders…" },
		}) as HTMLInputElement;

		const refreshBtn = header.createEl("button", {
			cls: "sidecar-btn sidecar-btn--icon sidecar-filepicker__refresh",
			attr: { "aria-label": "Refresh file list" },
		});
		setIcon(refreshBtn, "refresh-cw");
		refreshBtn.addEventListener("click", (e) => { e.stopPropagation(); this.loadVaultData(); });

		this.listEl = this.el.createDiv({ cls: "sidecar-filepicker__list" });

		this.searchEl.addEventListener("input", () => {
			this.focusedIndex = -1;
			this.renderList();
		});

		this.searchEl.addEventListener("keydown", (e) => this.onSearchKeyDown(e));

		document.addEventListener("click", this.handleOutsideClick);
		document.addEventListener("keydown", this.handleEscape);
	}

	open() {
		this.isOpen = true;
		this.focusedIndex = -1;
		this.el.removeClass("sidecar-hidden");
		this.loadVaultData();
		setTimeout(() => this.searchEl.focus(), 0);
	}

	close() {
		this.isOpen = false;
		this.el.addClass("sidecar-hidden");
		this.searchEl.value = "";
		this.focusedIndex = -1;
	}

	getAttached(): AttachedItem[] {
		const items: AttachedItem[] = [];
		for (const path of this.attached) {
			const isFolder = this.allFolders.includes(path);
			items.push({ path, type: isFolder ? "folder" : "file" });
		}
		return items;
	}

	setAttached(paths: Set<string>) {
		this.attached = new Set(paths);
		this.renderList();
	}

	destroy() {
		document.removeEventListener("click", this.handleOutsideClick);
		document.removeEventListener("keydown", this.handleEscape);
		this.el.remove();
	}

	// ── Private ────────────────────────────────────────────────────────────────

	private loadVaultData() {
		this.allFiles = this.plugin.app.vault
			.getMarkdownFiles()
			.map(f => f.path)
			.sort();

		this.allFolders = this.plugin.app.vault
			.getAllFolders()
			.filter((f): f is TFolder => f instanceof TFolder && f.path !== "/")
			.map(f => f.path)
			.sort();

		this.renderList();
	}

	private renderList() {
		this.listEl.empty();
		this.visibleEntries = [];

		const query = this.searchEl.value.toLowerCase();

		const matchedFiles = this.allFiles.filter(p =>
			this.baseName(p).toLowerCase().includes(query)
		);
		const matchedFolders = this.allFolders.filter(p =>
			(p.split("/").pop() ?? "").toLowerCase().includes(query)
		);

		if (matchedFiles.length > 0) {
			this.listEl.createDiv({ cls: "sidecar-filepicker__section", text: "FILES" });
			for (const path of matchedFiles) {
				this.visibleEntries.push(this.renderEntry(path, "file"));
			}
		}

		if (matchedFolders.length > 0) {
			this.listEl.createDiv({ cls: "sidecar-filepicker__section", text: "FOLDERS" });
			for (const path of matchedFolders) {
				this.visibleEntries.push(this.renderEntry(path, "folder"));
			}
		}

		if (matchedFiles.length === 0 && matchedFolders.length === 0) {
			this.listEl.createDiv({ cls: "sidecar-filepicker__empty", text: "No results" });
		}

		// Re-apply focused highlight if index is still valid
		this.applyFocus();
	}

	private renderEntry(path: string, type: "file" | "folder"): Entry {
		const label = type === "file" ? this.baseName(path) : path;
		const isAttached = this.attached.has(path);

		const row = this.listEl.createDiv({ cls: "sidecar-filepicker__entry" });
		if (isAttached) row.addClass("sidecar-filepicker__entry--attached");

		const iconEl = row.createSpan({ cls: "sidecar-filepicker__entry-icon" });
		setIcon(iconEl, type === "file" ? "file-text" : "folder");

		row.createSpan({ cls: "sidecar-filepicker__entry-name", text: label });
		if (isAttached) {
			const check = row.createSpan({ cls: "sidecar-filepicker__checkmark" });
			setIcon(check, "check");
		}

		row.addEventListener("click", () => this.toggleEntry(path));

		return { path, type, el: row };
	}

	private toggleEntry(path: string) {
		if (this.attached.has(path)) {
			this.attached.delete(path);
		} else {
			this.attached.add(path);
		}
		this.options.onAttachChange(this.getAttached());
		this.renderList();
	}

	private onSearchKeyDown(e: KeyboardEvent) {
		if (e.key === "ArrowDown") {
			e.preventDefault();
			this.focusedIndex = Math.min(this.focusedIndex + 1, this.visibleEntries.length - 1);
			this.applyFocus();
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			this.focusedIndex = Math.max(this.focusedIndex - 1, 0);
			this.applyFocus();
		} else if (e.key === "Enter") {
			e.preventDefault();
			const entry = this.visibleEntries[this.focusedIndex];
			if (entry) this.toggleEntry(entry.path);
		}
	}

	private applyFocus() {
		for (let i = 0; i < this.visibleEntries.length; i++) {
			const entry = this.visibleEntries[i];
			if (!entry) continue;
			if (i === this.focusedIndex) {
				entry.el.addClass("sidecar-filepicker__entry--focused");
				entry.el.scrollIntoView({ block: "nearest" });
			} else {
				entry.el.removeClass("sidecar-filepicker__entry--focused");
			}
		}
	}

	private baseName(path: string): string {
		return path.split("/").pop() ?? path;
	}

	private handleOutsideClick = (e: MouseEvent) => {
		if (this.isOpen && !this.el.contains(e.target as Node)) {
			this.close();
		}
	};

	private handleEscape = (e: KeyboardEvent) => {
		if (this.isOpen && e.key === "Escape") {
			e.preventDefault();
			this.close();
		}
	};
}
