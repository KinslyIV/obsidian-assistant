import { useRef } from "react";
import { usePlugin } from "../PluginContext";
import { usePluginSettings } from "../hooks/usePluginSettings";
import { useOutsideClick } from "../hooks/useOutsideClick";

interface Props {
	isOpen: boolean;
	onClose: () => void;
}

export function ModelDropdown({ isOpen, onClose }: Props) {
	const plugin = usePlugin();
	const settings = usePluginSettings();
	const ref = useRef<HTMLDivElement>(null);

	useOutsideClick(ref, onClose, isOpen);

	if (!isOpen) return null;

	const models = ["default", ...settings.enabledModels];

	return (
		<div ref={ref} className="sidecar-model-dropdown" style={{ position: "absolute" }}>
			{models.map(model => {
				const label = model === "default" ? "Default" : model;
				const active = model === settings.activeModel;
				return (
					<div
						key={model}
						className={
							"sidecar-model-dropdown__item" +
							(active ? " sidecar-model-dropdown__item--active" : "")
						}
						onClick={async (e) => {
							e.stopPropagation();
							onClose();
							if (model === plugin.settings.activeModel) return;
							plugin.settings.activeModel = model;
							await plugin.saveSettings();
							await plugin.setModelOnServer(model);
						}}
					>
						{label}
					</div>
				);
			})}
		</div>
	);
}
