import { useEffect, useState } from "react";
import { useClient } from "../PluginContext";

export function useHealthCheck(intervalMs = 30_000): boolean {
	const client = useClient();
	const [connected, setConnected] = useState(false);
	useEffect(() => {
		let cancelled = false;
		const poll = async () => {
			const ok = await client.health();
			if (!cancelled) setConnected(ok);
		};
		void poll();
		const id = window.setInterval(poll, intervalMs);
		return () => {
			cancelled = true;
			window.clearInterval(id);
		};
	}, [client, intervalMs]);
	return connected;
}
