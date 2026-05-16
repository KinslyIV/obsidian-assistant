import { Plugin, WorkspaceLeaf } from "obsidian";
import { PluginSettings } from "./types";
import { DEFAULT_SETTINGS, SettingsTab } from "./settings/SettingsTab";
import { SidecarClient } from "./sidecar/SidecarClient";
import { ChatPanel, VIEW_TYPE_CHAT } from "./panel";

export default class MyPlugin extends Plugin {
	settings: PluginSettings;
	sidecarClient!: SidecarClient;

	async onload() {
		await this.loadSettings();
		this.sidecarClient = new SidecarClient(this.settings.port);

		this.registerView(VIEW_TYPE_CHAT, (leaf: WorkspaceLeaf) =>
			new ChatPanel(leaf, this)
		);

		this.addRibbonIcon("message-square", "Open sidecar chat", () => {
			this.activatePanel();
		});

		this.addCommand({
			id: "open-sidecar-chat",
			name: "Open sidecar chat panel",
			callback: () => this.activatePanel(),
			hotkeys: [{ modifiers: ["Mod", "Shift"], key: "l" }],
		});

		this.addSettingTab(new SettingsTab(this.app, this));
	}

	onunload() {
		this.app.workspace.detachLeavesOfType(VIEW_TYPE_CHAT);
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData() as Partial<PluginSettings>);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	onPortChanged(port: number) {
		this.sidecarClient = new SidecarClient(port);
		this.app.workspace.getLeavesOfType(VIEW_TYPE_CHAT).forEach(leaf => {
			const view = leaf.view;
			if (view instanceof ChatPanel) {
				view.onClientChanged(this.sidecarClient);
			}
		});
	}

	async setModelOnServer(model: string) {
		const key = model === "default" ? undefined : this.settings.apiKey;
		const url = model === "default" ? undefined : this.settings.apiUrl;
		try {
			await this.sidecarClient.setModel(model, key, url);
		} catch {
			// Sidecar may not be running yet — panel health check will surface disconnect
		}
	}

	notifyModelListChanged() {
		this.app.workspace.getLeavesOfType(VIEW_TYPE_CHAT).forEach(leaf => {
			const view = leaf.view;
			if (view instanceof ChatPanel) {
				view.onModelListChanged();
			}
		});
	}

	private async activatePanel() {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE_CHAT);
		const existingLeaf = existing[0];
		if (existingLeaf) {
			this.app.workspace.revealLeaf(existingLeaf);
			return;
		}
		const leaf = this.app.workspace.getRightLeaf(false);
		if (leaf) {
			await leaf.setViewState({ type: VIEW_TYPE_CHAT, active: true });
			this.app.workspace.revealLeaf(leaf);
		}
	}
}
