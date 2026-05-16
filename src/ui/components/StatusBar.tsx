import { ObsidianIcon } from "../primitives/ObsidianIcon";

export type CommandStatusUI =
	| { state: "idle" }
	| { state: "running"; name: string }
	| { state: "done" }
	| { state: "failed" };

interface Props {
	connected: boolean;
	commandStatus: CommandStatusUI;
	onHistoryClick: () => void;
	onNewConversation: () => void;
}

export function StatusBar({ connected, commandStatus, onHistoryClick, onNewConversation }: Props) {
	const rootClass =
		"sidecar-statusbar " +
		(connected ? "sidecar-statusbar--connected" : "sidecar-statusbar--disconnected");

	const cmdClass =
		"sidecar-statusbar__command" +
		(commandStatus.state === "running"
			? " sidecar-statusbar__command--running"
			: commandStatus.state === "done"
			? " sidecar-statusbar__command--done"
			: commandStatus.state === "failed"
			? " sidecar-statusbar__command--failed"
			: "");

	const cmdText =
		commandStatus.state === "running"
			? `Running: olw ${commandStatus.name}…`
			: commandStatus.state === "done"
			? "Done"
			: commandStatus.state === "failed"
			? "Failed"
			: "";

	return (
		<div className={rootClass}>
			<div className="sidecar-statusbar__left">
				<span className="sidecar-statusbar__dot" />
				<span className="sidecar-statusbar__label">
					{connected ? "Connected" : "Sidecar not running"}
				</span>
			</div>
			<div className={cmdClass}>{cmdText}</div>
			<div className="sidecar-statusbar__right">
				<button
					className="sidecar-btn sidecar-btn--icon"
					aria-label="History"
					onClick={onHistoryClick}
				>
					<ObsidianIcon name="history" />
				</button>
				<button
					className="sidecar-btn sidecar-btn--icon"
					aria-label="New conversation"
					onClick={onNewConversation}
				>
					<ObsidianIcon name="square-pen" />
				</button>
			</div>
		</div>
	);
}
