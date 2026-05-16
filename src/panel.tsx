import { ItemView, WorkspaceLeaf } from "obsidian";
import { createRoot, type Root } from "react-dom/client";
import { createElement, StrictMode } from "react";
import type MyPlugin from "./main";
import { App } from "./ui/App";
import { PluginProvider } from "./ui/PluginContext";

export const VIEW_TYPE_CHAT = "sidecar-chat";

export class ChatPanel extends ItemView {
	plugin: MyPlugin;
	private root: Root | null = null;
	private settingsUnsub: (() => void) | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: MyPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType() { return VIEW_TYPE_CHAT; }
	getDisplayText() { return "Sidecar chat"; }
	getIcon() { return "message-square"; }

	async onOpen() {
		const container = this.containerEl.children[1] as HTMLElement;
		container.empty();
		this.root = createRoot(container);
		this.renderApp();
		this.settingsUnsub = this.plugin.subscribeToSettings(() => this.renderApp());
		void this.plugin.startSidecarIfNeeded("panel-open");
	}

	async onClose() {
		this.settingsUnsub?.();
		this.settingsUnsub = null;
		this.root?.unmount();
		this.root = null;
		this.plugin.stopSidecar("panel-close");
	}

	private renderApp() {
		if (!this.root) return;
		this.root.render(
			createElement(StrictMode, null,
				createElement(PluginProvider, {
					value: { plugin: this.plugin, client: this.plugin.sidecarClient },
				}, createElement(App))
			)
		);
	}
}
