import { useEffect, useState } from "react";
import { usePlugin } from "../PluginContext";
import type { PluginSettings } from "../../types";

export function usePluginSettings(): PluginSettings {
	const plugin = usePlugin();
	const [, force] = useState(0);
	useEffect(() => plugin.subscribeToSettings(() => force(n => n + 1)), [plugin]);
	return plugin.settings;
}
