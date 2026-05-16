import { useEffect, useState } from "react";
import { TFile } from "obsidian";
import { usePlugin } from "../PluginContext";

export function useAutoAttach(): string | null {
	const plugin = usePlugin();
	const [path, setPath] = useState<string | null>(null);
	useEffect(() => {
		const update = () => {
			const f = plugin.app.workspace.getActiveFile();
			setPath(f instanceof TFile ? f.path : null);
		};
		update();
		const ref = plugin.app.workspace.on("active-leaf-change", update);
		return () => plugin.app.workspace.offref(ref);
	}, [plugin]);
	return path;
}
