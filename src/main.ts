import { Plugin, WorkspaceLeaf } from "obsidian";
import type { ChildProcess } from "child_process";
import { spawn } from "child_process";
import { PluginSettings } from "./types";
import { DEFAULT_SETTINGS, SettingsTab } from "./settings/SettingsTab";
import { SidecarClient } from "./sidecar/SidecarClient";
import { ChatPanel, VIEW_TYPE_CHAT } from "./panel";

export default class MyPlugin extends Plugin {
	settings: PluginSettings = DEFAULT_SETTINGS;
	sidecarClient!: SidecarClient;
	private sidecarProcess: ChildProcess | null = null;

	private settingsListeners = new Set<() => void>();

	subscribeToSettings(listener: () => void): () => void {
		this.settingsListeners.add(listener);
		return () => { this.settingsListeners.delete(listener); };
	}

	private notifySettingsChanged() {
		for (const l of this.settingsListeners) l();
	}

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

		void this.startSidecarIfNeeded("onload");
	}

	onunload() {
		this.app.workspace.detachLeavesOfType(VIEW_TYPE_CHAT);
		this.stopSidecar("unload");
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData() as Partial<PluginSettings>);
	}

	async saveSettings() {
		await this.saveData(this.settings);
		this.notifySettingsChanged();
	}

	onPortChanged(port: number) {
		this.sidecarClient = new SidecarClient(port);
		this.notifySettingsChanged();
		void this.restartSidecar("port-change");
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

	private getVaultPath(): string | null {
		const adapter = this.app.vault.adapter as { getBasePath?: () => string; basePath?: string };
		if (typeof adapter.getBasePath === "function") return adapter.getBasePath();
		if (typeof adapter.basePath === "string") return adapter.basePath;
		return null;
	}

	async startSidecarIfNeeded(reason: string) {
		if (this.sidecarProcess) return;
		const alreadyUp = await this.sidecarClient.health();
		if (alreadyUp) return;

		const vaultPath = this.getVaultPath();
		if (!vaultPath) {
			console.warn("[sidecar] no vault path available; cannot start sidecar", { reason });
			return;
		}

		const args = [
			"--port",
			String(this.settings.port),
			"--vault",
			vaultPath,
		];

		const home = process.env.HOME ?? "";
		const extraPaths = [
			`${home}/.local/bin`,
			`${home}/.cargo/bin`,
			"/usr/local/bin",
		].join(":");
		const spawnEnv = {
			...process.env,
			OLW_VAULT: vaultPath,
			PATH: `${extraPaths}:${process.env.PATH ?? ""}`,
		};

		try {
			const child = spawn("obsidian-assistant", args, {
				env: spawnEnv,
				stdio: ["ignore", "pipe", "pipe"],
			});
			this.sidecarProcess = child;
			const log = (data: Buffer) => console.log("[sidecar]", data.toString().trimEnd());
			child.stdout?.on("data", log);
			child.stderr?.on("data", log);
			child.on("exit", (code) => {
				console.warn("[sidecar] process exited with code", code);
				if (this.sidecarProcess === child) this.sidecarProcess = null;
			});
			child.on("error", (err) => {
				console.warn("[sidecar] failed to spawn obsidian-assistant", err);
				if (this.sidecarProcess === child) this.sidecarProcess = null;
			});
		} catch (err) {
			console.warn("[sidecar] failed to start sidecar", err);
		}
	}

	stopSidecar(reason: string) {
		if (!this.sidecarProcess) return;
		console.log("[sidecar] stopping sidecar", { reason });
		this.sidecarProcess.kill("SIGKILL");
		this.sidecarProcess = null;
	}

	private async restartSidecar(reason: string) {
		this.stopSidecar(reason);
		await this.startSidecarIfNeeded(reason);
	}
}
