import { ObsidianIcon } from "../../primitives/ObsidianIcon";

interface Props {
	name: string;
	status: "running" | "done" | "failed";
}

export function CommandBubble({ name, status }: Props) {
	const rootClass =
		"sidecar-bubble sidecar-bubble--command" +
		(status === "done"
			? " sidecar-bubble--command-done"
			: status === "failed"
			? " sidecar-bubble--command-failed"
			: "");

	const iconClass =
		"sidecar-bubble__cmd-icon" + (status === "running" ? " sidecar-spin" : "");

	const iconName = status === "running" ? "loader-2" : status === "done" ? "check" : "x";

	const text =
		status === "running"
			? `olw ${name} — Running…`
			: status === "done"
			? `olw ${name} — Done`
			: `olw ${name} — Failed`;

	return (
		<div className={rootClass}>
			<ObsidianIcon className={iconClass} name={iconName} />
			<span>{text}</span>
		</div>
	);
}
