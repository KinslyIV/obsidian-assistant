import { createContext, useContext } from "react";
import type MyPlugin from "../main";
import type { SidecarClient } from "../sidecar/SidecarClient";

export interface PluginContextValue {
	plugin: MyPlugin;
	client: SidecarClient;
}

const Ctx = createContext<PluginContextValue | null>(null);

export const PluginProvider = Ctx.Provider;

export function usePluginCtx(): PluginContextValue {
	const v = useContext(Ctx);
	if (!v) throw new Error("PluginProvider missing");
	return v;
}

export function usePlugin() { return usePluginCtx().plugin; }
export function useClient() { return usePluginCtx().client; }
