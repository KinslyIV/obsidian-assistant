import { useCallback, useRef } from "react";
import { useClient } from "../PluginContext";

interface Options {
	onStart: (id: string, name: string) => void;
	onFinish: (id: string, status: "done" | "failed") => void;
}

export function useCommandRunner(opts: Options) {
	const client = useClient();
	const pollRef = useRef<number | null>(null);
	const activeIdRef = useRef<string | null>(null);

	const optsRef = useRef(opts);
	optsRef.current = opts;

	const run = useCallback(async (name: string, paths: string[]) => {
		if (activeIdRef.current) return;
		let commandId: string;
		try {
			const r = await client.startCommand(name, paths);
			commandId = r.command_id;
		} catch {
			optsRef.current.onFinish(crypto.randomUUID(), "failed");
			return;
		}
		activeIdRef.current = commandId;
		optsRef.current.onStart(commandId, name);
		pollRef.current = window.setInterval(async () => {
			try {
				const { status } = await client.getCommandStatus(commandId);
				if (status === "completed" || status === "failed") {
					if (pollRef.current !== null) window.clearInterval(pollRef.current);
					pollRef.current = null;
					activeIdRef.current = null;
					optsRef.current.onFinish(commandId, status === "completed" ? "done" : "failed");
				}
			} catch {
				// retry on next tick
			}
		}, 30_000);
	}, [client]);

	const isRunning = () => activeIdRef.current !== null;

	return { run, isRunning };
}
