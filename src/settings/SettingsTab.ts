import { App, PluginSettingTab, Setting } from "obsidian";
import { PluginSettings } from "../types";
import type MyPlugin from "../main";

export const DEFAULT_SETTINGS: PluginSettings = {
	port: 8000,
	autoAttach: true,
	apiKey: "",
	apiUrl: "",
	enabledModels: [],
	activeModel: "default",
};

export class SettingsTab extends PluginSettingTab {
	plugin: MyPlugin;

	constructor(app: App, plugin: MyPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		// ── Sidecar port ──────────────────────────────────────────────────────────
		new Setting(containerEl)
			.setName("Sidecar port")
			.setDesc("Port the local sidecar server runs on.")
			.addText(text =>
				text
					.setPlaceholder("8000")
					.setValue(String(this.plugin.settings.port))
					.onChange(async (value) => {
						const port = parseInt(value, 10);
						if (!isNaN(port) && port > 0 && port < 65536) {
							this.plugin.settings.port = port;
							await this.plugin.saveSettings();
							this.plugin.onPortChanged(port);
						}
					})
			);

		// ── Auto-attach ───────────────────────────────────────────────────────────
		new Setting(containerEl)
			.setName("Auto-attach current file")
			.setDesc("Automatically attach the currently open file as context when sending a message.")
			.addToggle(toggle =>
				toggle
					.setValue(this.plugin.settings.autoAttach)
					.onChange(async (value) => {
						this.plugin.settings.autoAttach = value;
						await this.plugin.saveSettings();
					})
			);

		// ── Model section heading ─────────────────────────────────────────────────
		containerEl.createEl("h3", { text: "Model selection" });

		// ── API key ───────────────────────────────────────────────────────────────
		new Setting(containerEl)
			.setName("API key")
			.setDesc("OpenAI-compatible API key used to fetch and use external models.")
			.addText(text => {
				text
					.setPlaceholder("sk-...")
					.setValue(this.plugin.settings.apiKey)
					.onChange(async (value) => {
						this.plugin.settings.apiKey = value.trim();
						await this.plugin.saveSettings();
					});
				text.inputEl.type = "password";
			});

		// ── API URL ───────────────────────────────────────────────────────────────
		new Setting(containerEl)
			.setName("API URL")
			.setDesc("Base URL of the OpenAI-compatible API (e.g. https://api.openai.com/v1).")
			.addText(text =>
				text
					.setPlaceholder("https://api.openai.com/v1")
					.setValue(this.plugin.settings.apiUrl)
					.onChange(async (value) => {
						this.plugin.settings.apiUrl = value.trim();
						await this.plugin.saveSettings();
					})
			);

		// ── Fetch models ──────────────────────────────────────────────────────────
		const fetchSection = containerEl.createDiv({ cls: "sidecar-settings-fetch" });
		this.renderFetchSection(fetchSection);

		// ── Saved models ──────────────────────────────────────────────────────────
		containerEl.createEl("h4", { text: "Enabled models" });
		const savedSection = containerEl.createDiv({ cls: "sidecar-settings-saved" });
		this.renderSavedModels(savedSection);
	}

	private renderFetchSection(container: HTMLElement) {
		container.empty();

		const fetchSetting = new Setting(container)
			.setName("Available models")
			.setDesc("Fetch the model list from your API key, then check the ones you want to enable.");

		let fetchedModels: string[] = [];
		let checkboxContainer: HTMLElement | null = null;

		fetchSetting.addButton(btn => {
			btn.setButtonText("Fetch models").onClick(async () => {
				const key = this.plugin.settings.apiKey;
				if (!key) {
					btn.setButtonText("Enter an API key first");
					setTimeout(() => btn.setButtonText("Fetch models"), 2000);
					return;
				}

				btn.setButtonText("Fetching…");
				btn.setDisabled(true);

				try {
					fetchedModels = await this.plugin.sidecarClient.getModels(key, this.plugin.settings.apiUrl);
				} catch {
					btn.setButtonText("Failed — retry");
					btn.setDisabled(false);
					return;
				}

				btn.setButtonText("Fetch models");
				btn.setDisabled(false);

				if (checkboxContainer) checkboxContainer.remove();
				checkboxContainer = container.createDiv({ cls: "sidecar-settings-checkboxes" });
				this.renderCheckboxList(checkboxContainer, fetchedModels);
			});
		});
	}

	private renderCheckboxList(container: HTMLElement, models: string[]) {
		container.empty();

		if (models.length === 0) {
			container.createEl("p", { text: "No models returned.", cls: "sidecar-settings-empty" });
			return;
		}

		const checked = new Set<string>();

		for (const model of models) {
			const row = container.createDiv({ cls: "sidecar-settings-checkbox-row" });
			const cb = row.createEl("input", { attr: { type: "checkbox", id: `model-cb-${model}` } }) as HTMLInputElement;
			row.createEl("label", { text: model, attr: { for: `model-cb-${model}` } });

			if (this.plugin.settings.enabledModels.includes(model)) cb.checked = true;

			cb.addEventListener("change", () => {
				if (cb.checked) checked.add(model);
				else checked.delete(model);
			});
		}

		const addBtn = container.createEl("button", {
			text: "Add selected",
			cls: "sidecar-btn mod-cta sidecar-settings-addbtn",
		});

		addBtn.addEventListener("click", async () => {
			const current = new Set(this.plugin.settings.enabledModels);
			for (const m of checked) current.add(m);
			this.plugin.settings.enabledModels = Array.from(current);
			await this.plugin.saveSettings();
			this.plugin.notifyModelListChanged();

			// Re-render saved models section
			const savedSection = this.containerEl.querySelector(".sidecar-settings-saved") as HTMLElement | null;
			if (savedSection) this.renderSavedModels(savedSection);

			// Clear the checkbox list
			container.remove();
		});
	}

	private renderSavedModels(container: HTMLElement) {
		container.empty();

		const models = this.plugin.settings.enabledModels;

		if (models.length === 0) {
			container.createEl("p", {
				text: "No models enabled — only Default will be available.",
				cls: "sidecar-settings-empty",
			});
			return;
		}

		for (const model of models) {
			const row = container.createDiv({ cls: "sidecar-settings-model-row" });
			row.createEl("span", { text: model, cls: "sidecar-settings-model-name" });

			const removeBtn = row.createEl("button", {
				text: "Remove",
				cls: "sidecar-btn sidecar-btn--small",
			});

			removeBtn.addEventListener("click", async () => {
				this.plugin.settings.enabledModels = this.plugin.settings.enabledModels.filter(m => m !== model);

				// If the removed model was active, fall back to default
				if (this.plugin.settings.activeModel === model) {
					this.plugin.settings.activeModel = "default";
					await this.plugin.setModelOnServer("default");
				}

				await this.plugin.saveSettings();
				this.plugin.notifyModelListChanged();
				this.renderSavedModels(container);
			});
		}
	}
}
