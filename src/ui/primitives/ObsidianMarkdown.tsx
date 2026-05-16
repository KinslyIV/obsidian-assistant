import { useEffect, useRef } from "react";
import { Component, MarkdownRenderer } from "obsidian";
import { usePlugin } from "../PluginContext";

interface Props {
	content: string;
	className?: string;
}

export function ObsidianMarkdown({ content, className }: Props) {
	const plugin = usePlugin();
	const ref = useRef<HTMLDivElement>(null);
	const componentRef = useRef<Component | null>(null);

	useEffect(() => {
		const host = ref.current;
		if (!host) return;
		componentRef.current?.unload();
		const comp = new Component();
		componentRef.current = comp;
		while (host.firstChild) host.removeChild(host.firstChild);
		void MarkdownRenderer.render(plugin.app, content, host, "", comp);
		return () => { comp.unload(); };
	}, [content, plugin]);

	return <div ref={ref} className={className} />;
}
