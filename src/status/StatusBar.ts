import { setIcon } from "obsidian";
import { SidecarClient } from "../sidecar/SidecarClient";

type CommandRunStatus = "running" | "done" | "failed";

interface StatusBarOptions {
	onHistoryClick: () => void;
	onNewConversation: () => void;
}

export class StatusBar {
	private el: HTMLElement;
	private client: SidecarClient;
	private options: StatusBarOptions;

	private connected = false;
	private pollInterval: number | null = null;

	onConnectionChange: ((connected: boolean) => void) | null = null;

	constructor(parent: HTMLElement, client: SidecarClient, options: StatusBarOptions) {
		this.client = client;
		this.options = options;

		this.el = parent.createDiv({ cls: "sidecar-statusbar" });
		this.render();
		this.startPolling();
	}

	setClient(client: SidecarClient) {
		this.client = client;
	}

	setCommandStatus(status: CommandRunStatus, name: string) {
		const cmdEl = this.el.querySelector<HTMLElement>(".sidecar-statusbar__command");
		if (!cmdEl) return;

		cmdEl.removeClass("sidecar-statusbar__command--running");
		cmdEl.removeClass("sidecar-statusbar__command--done");
		cmdEl.removeClass("sidecar-statusbar__command--failed");

		if (status === "running") {
			cmdEl.setText(`Running: olw ${name}…`);
			cmdEl.addClass("sidecar-statusbar__command--running");
		} else if (status === "done") {
			cmdEl.setText("Done");
			cmdEl.addClass("sidecar-statusbar__command--done");
		} else {
			cmdEl.setText("Failed");
			cmdEl.addClass("sidecar-statusbar__command--failed");
		}
	}

	destroy() {
		this.stopPolling();
		this.el.remove();
	}

	// ── Private ────────────────────────────────────────────────────────────────

	private render() {
		this.el.empty();

		this.el.toggleClass("sidecar-statusbar--connected", this.connected);
		this.el.toggleClass("sidecar-statusbar--disconnected", !this.connected);

		const left = this.el.createDiv({ cls: "sidecar-statusbar__left" });
		left.createSpan({ cls: "sidecar-statusbar__dot" });
		left.createSpan({
			cls: "sidecar-statusbar__label",
			text: this.connected ? "Connected" : "Sidecar not running",
		});

		this.el.createDiv({ cls: "sidecar-statusbar__command" });

		const right = this.el.createDiv({ cls: "sidecar-statusbar__right" });

		const historyBtn = right.createEl("button", {
			cls: "sidecar-btn sidecar-btn--icon",
			attr: { "aria-label": "History" },
		});
		setIcon(historyBtn, "history");
		historyBtn.addEventListener("click", this.options.onHistoryClick);

		const newBtn = right.createEl("button", {
			cls: "sidecar-btn sidecar-btn--icon",
			attr: { "aria-label": "New conversation" },
		});
		setIcon(newBtn, "square-pen");
		newBtn.addEventListener("click", this.options.onNewConversation);
	}

	private setConnected(connected: boolean) {
		if (this.connected === connected) return;
		this.connected = connected;
		this.render();
		this.onConnectionChange?.(connected);
	}

	private startPolling() {
		const poll = async () => {
			const ok = await this.client.health();
			this.setConnected(ok);
		};
		void poll();
		this.pollInterval = window.setInterval(poll, 30_000);
	}

	private stopPolling() {
		if (this.pollInterval !== null) {
			clearInterval(this.pollInterval);
			this.pollInterval = null;
		}
	}
}
