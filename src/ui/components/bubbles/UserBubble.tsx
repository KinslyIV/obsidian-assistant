import type { ChatContext } from "../../../types";
import { ObsidianIcon } from "../../primitives/ObsidianIcon";

interface Props {
	content: string;
	context: ChatContext | null;
	timestamp: number;
}

function baseName(path: string): string {
	return path.split("/").pop() ?? path;
}

function formatTime(ms: number): string {
	return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function UserBubble({ content, context, timestamp }: Props) {
	const pills: Array<{ path: string; type: "file" | "folder" }> = context
		? [
			...context.attached_files.map(p => ({ path: p, type: "file" as const })),
			...context.attached_folders.map(p => ({ path: p, type: "folder" as const })),
			...(context.current_file
				? [{ path: context.current_file, type: "file" as const }]
				: []),
		]
		: [];

	return (
		<div className="sidecar-bubble sidecar-bubble--user">
			<div className="sidecar-bubble__text sidecar-selectable">{content}</div>
			{pills.length > 0 && (
				<div className="sidecar-bubble__context-pills">
					{pills.map((item, i) => {
						const label = item.type === "file" ? baseName(item.path) : item.path;
						return (
							<span key={`${item.type}:${item.path}:${i}`} className="sidecar-pill">
								<ObsidianIcon
									className="sidecar-pill__icon"
									name={item.type === "file" ? "file-text" : "folder"}
								/>
								<span className="sidecar-pill__label">{label}</span>
							</span>
						);
					})}
				</div>
			)}
			<div className="sidecar-bubble__timestamp">{formatTime(timestamp)}</div>
		</div>
	);
}
