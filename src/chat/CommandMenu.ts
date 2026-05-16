interface Command {
	name: string;
	description: string;
}

const COMMANDS: Command[] = [
	{ name: "/ingest",   description: "Ingest all notes" },
	{ name: "/run",      description: "Full pipeline" },
	{ name: "/compile",  description: "Compile articles" },
	{ name: "/review",   description: "Review drafts" },
	{ name: "/approve",  description: "Approve all drafts" },
	{ name: "/query",    description: "Query the wiki" },
	{ name: "/status",   description: "Pipeline status" },
	{ name: "/init",     description: "Init vault" },
	{ name: "/maintain", description: "Health check" },
	{ name: "/watch",    description: "Start file watcher" },
];

export class CommandMenu {
	private el: HTMLElement;
	private itemEls: HTMLElement[] = [];
	private filtered: Command[] = [...COMMANDS];
	private focusedIndex = 0;
	private disabled = false;
	private isOpen = false;

	onSelect: ((name: string) => void) | null = null;
	onClose: (() => void) | null = null;

	constructor(parent: HTMLElement) {
		this.el = parent.createDiv({ cls: "sidecar-command-menu sidecar-hidden" });
		this.buildItems();

		document.addEventListener("click", this.handleOutsideClick);
	}

	open(query: string) {
		if (this.disabled) return;
		this.isOpen = true;
		this.filter(query);
		this.el.removeClass("sidecar-hidden");
	}

	close() {
		this.isOpen = false;
		this.el.addClass("sidecar-hidden");
		this.onClose?.();
	}

	filter(query: string) {
		const q = query.replace(/^\//, "").toLowerCase();
		this.filtered = q
			? COMMANDS.filter(c => c.name.includes(q) || c.description.toLowerCase().includes(q))
			: [...COMMANDS];
		this.focusedIndex = 0;
		this.renderItems();
	}

	setDisabled(disabled: boolean) {
		this.disabled = disabled;
		this.el.toggleClass("sidecar-command-menu--disabled", disabled);
		if (disabled) this.close();
	}

	handleKeyDown(e: KeyboardEvent): boolean {
		if (!this.isOpen) return false;

		if (e.key === "ArrowDown") {
			e.preventDefault();
			this.focusedIndex = Math.min(this.focusedIndex + 1, this.filtered.length - 1);
			this.highlightFocused();
			return true;
		}
		if (e.key === "ArrowUp") {
			e.preventDefault();
			this.focusedIndex = Math.max(this.focusedIndex - 1, 0);
			this.highlightFocused();
			return true;
		}
		if (e.key === "Enter") {
			e.preventDefault();
			this.selectFocused();
			return true;
		}
		if (e.key === "Escape") {
			e.preventDefault();
			this.close();
			return true;
		}
		return false;
	}

	destroy() {
		document.removeEventListener("click", this.handleOutsideClick);
		this.el.remove();
	}

	// ── Private ────────────────────────────────────────────────────────────────

	private buildItems() {
		this.itemEls = [];
		let idx = 0;
		for (const cmd of COMMANDS) {
			const item = this.el.createDiv({ cls: "sidecar-command-menu__item" });
			item.createSpan({ cls: "sidecar-command-menu__name", text: cmd.name });
			item.createSpan({ cls: "sidecar-command-menu__desc", text: cmd.description });
			const i = idx++;
			item.addEventListener("click", () => { this.focusedIndex = i; this.selectFocused(); });
			this.itemEls.push(item);
		}
	}

	private renderItems() {
		this.el.empty();
		this.itemEls = [];
		let idx = 0;
		for (const cmd of this.filtered) {
			const item = this.el.createDiv({ cls: "sidecar-command-menu__item" });
			item.createSpan({ cls: "sidecar-command-menu__name", text: cmd.name });
			item.createSpan({ cls: "sidecar-command-menu__desc", text: cmd.description });
			const i = idx++;
			item.addEventListener("click", () => { this.focusedIndex = i; this.selectFocused(); });
			this.itemEls.push(item);
		}
		this.highlightFocused();
	}

	private highlightFocused() {
		this.itemEls.forEach((el, i) => {
			el.toggleClass("sidecar-command-menu__item--focused", i === this.focusedIndex);
		});
	}

	private selectFocused() {
		const cmd = this.filtered[this.focusedIndex];
		if (!cmd) return;
		this.close();
		this.onSelect?.(cmd.name);
	}

	private handleOutsideClick = (e: MouseEvent) => {
		if (this.isOpen && !this.el.contains(e.target as Node)) {
			this.close();
		}
	};
}
