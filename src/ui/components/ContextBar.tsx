import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { AttachedItem, ChatContext } from "../../types";
import { useAutoAttach } from "../hooks/useAutoAttach";
import { usePluginSettings } from "../hooks/usePluginSettings";
import { ObsidianIcon } from "../primitives/ObsidianIcon";
import { FilePicker } from "./FilePicker";

export interface ContextBarHandle {
	getContext(): ChatContext;
	clearAfterSend(): void;
	openPicker(): void;
}

function baseName(path: string): string {
	return path.split("/").pop() ?? path;
}

export const ContextBar = forwardRef<ContextBarHandle>(function ContextBar(_, ref) {
	const settings = usePluginSettings();
	const autoFilePath = useAutoAttach();
	const [autoFileRemovedByUser, setAutoFileRemovedByUser] = useState(false);
	const [manualItems, setManualItems] = useState<Map<string, AttachedItem>>(new Map());
	const [pickerOpen, setPickerOpen] = useState(false);

	useEffect(() => {
		if (autoFilePath !== null) {
			setAutoFileRemovedByUser(false);
		}
	}, [autoFilePath]);

	const autoFileShown = settings.autoAttach && !autoFileRemovedByUser ? autoFilePath : null;

	const attachedForPicker = useMemo(
		() => new Set(manualItems.keys()),
		[manualItems]
	);

	const stateRef = useRef({ settings, autoFilePath, autoFileRemovedByUser, manualItems });
	stateRef.current = { settings, autoFilePath, autoFileRemovedByUser, manualItems };

	useImperativeHandle(ref, () => ({
		getContext(): ChatContext {
			const s = stateRef.current;
			const autoFile =
				s.settings.autoAttach && !s.autoFileRemovedByUser ? s.autoFilePath : null;
			const items = [...s.manualItems.values()];
			return {
				current_file: autoFile,
				attached_files: items.filter(i => i.type === "file").map(i => i.path),
				attached_folders: items.filter(i => i.type === "folder").map(i => i.path),
			};
		},
		clearAfterSend() {
			setManualItems(new Map());
			setAutoFileRemovedByUser(false);
		},
		openPicker() {
			setPickerOpen(true);
		},
	}), []);

	const onPickerToggle = (path: string, type: "file" | "folder") => {
		setManualItems(prev => {
			const next = new Map(prev);
			if (next.has(path)) {
				next.delete(path);
			} else if (path !== autoFileShown) {
				next.set(path, { path, type });
			}
			return next;
		});
	};

	return (
		<>
			<div className="sidecar-contextbar">
				<button
					className="sidecar-btn sidecar-btn--icon sidecar-contextbar__attach"
					aria-label="Attach file or folder"
					onClick={(e) => { e.stopPropagation(); setPickerOpen(true); }}
				>
					<ObsidianIcon name="paperclip" />
				</button>
				<div className="sidecar-contextbar__pills">
					{autoFileShown && (
						<span className="sidecar-pill sidecar-contextbar__pill">
							<ObsidianIcon className="sidecar-pill__icon" name="file-text" />
							<span className="sidecar-pill__label">{baseName(autoFileShown)}</span>
							<button
								className="sidecar-btn sidecar-pill__remove"
								aria-label="Remove"
								onClick={() => setAutoFileRemovedByUser(true)}
							>
								<ObsidianIcon name="x" />
							</button>
						</span>
					)}
					{[...manualItems.values()].map(item => {
						const label = item.type === "file" ? baseName(item.path) : item.path;
						return (
							<span key={item.path} className="sidecar-pill sidecar-contextbar__pill">
								<ObsidianIcon
									className="sidecar-pill__icon"
									name={item.type === "file" ? "file-text" : "folder"}
								/>
								<span className="sidecar-pill__label">{label}</span>
								<button
									className="sidecar-btn sidecar-pill__remove"
									aria-label="Remove"
									onClick={() => setManualItems(prev => {
										const next = new Map(prev);
										next.delete(item.path);
										return next;
									})}
								>
									<ObsidianIcon name="x" />
								</button>
							</span>
						);
					})}
				</div>
			</div>
			<FilePicker
				isOpen={pickerOpen}
				attached={attachedForPicker}
				onToggle={onPickerToggle}
				onClose={() => setPickerOpen(false)}
			/>
		</>
	);
});
