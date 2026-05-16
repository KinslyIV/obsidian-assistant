import { useEffect, useState } from "react";
import { ObsidianIcon } from "../../primitives/ObsidianIcon";
import { ObsidianMarkdown } from "../../primitives/ObsidianMarkdown";

interface Props {
	content: string;
	thinking: string | null;
	toolStatus: string | null;
	timestamp: number | null;
	finalized: boolean;
	error?: { message: string; onRetry?: () => void };
	timeout?: { onRetry: () => void };
}

function formatTime(ms: number): string {
	return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function AssistantBubble({
	content, thinking, toolStatus, timestamp, finalized, error, timeout,
}: Props) {
	const [thinkingOpen, setThinkingOpen] = useState(!finalized);
	useEffect(() => {
		if (finalized) setThinkingOpen(false);
	}, [finalized]);

	const hasError = !!error;
	const hasTimeout = !!timeout;
	const showDots = !finalized && !hasError && !hasTimeout && content === "";

	const lastNl = content.lastIndexOf("\n");
	const committed = lastNl >= 0 ? content.slice(0, lastNl + 1) : "";
	const tail = lastNl >= 0 ? content.slice(lastNl + 1) : content;

	return (
		<div className="sidecar-bubble sidecar-bubble--assistant">
			{thinking !== null && thinking.length > 0 && (
				<details
					className="sidecar-thinking"
					open={thinkingOpen}
					onToggle={(e) => setThinkingOpen((e.target as HTMLDetailsElement).open)}
				>
					<summary className="sidecar-thinking__summary">
						{thinkingOpen ? "Thinking…" : "Reasoning"}
					</summary>
					<div className="sidecar-thinking__content">{thinking}</div>
				</details>
			)}

			{toolStatus && (
				<div className="sidecar-bubble__tool-status">{toolStatus}</div>
			)}

			{showDots && (
				<div
					className={
						"sidecar-bubble__dots" + (toolStatus ? " sidecar-bubble__dots--compact" : "")
					}
				>
					<span className="sidecar-dots">···</span>
				</div>
			)}

			{finalized ? (
				content.length > 0 && (
					<ObsidianMarkdown
						content={content}
						className="sidecar-bubble__segment sidecar-selectable"
					/>
				)
			) : (
				<>
					{committed.length > 0 && (
						<ObsidianMarkdown
							content={committed}
							className="sidecar-bubble__segment sidecar-selectable"
						/>
					)}
					{tail.length > 0 && (
						<div className="sidecar-bubble__tail sidecar-selectable">{tail}</div>
					)}
				</>
			)}

			{error && (
				<div className="sidecar-bubble__error">
					<ObsidianIcon name="alert-circle" />
					<span className="sidecar-selectable">{error.message}</span>
					{error.onRetry && (
						<button className="sidecar-btn" onClick={error.onRetry}>Retry</button>
					)}
				</div>
			)}

			{timeout && (
				<div className="sidecar-bubble__timeout">
					<ObsidianIcon name="alert-triangle" />
					<span>Response timed out.</span>
					<button className="sidecar-btn" onClick={timeout.onRetry}>Retry</button>
				</div>
			)}

			{finalized && !hasError && !hasTimeout && timestamp !== null && (
				<div className="sidecar-bubble__footer">
					<span className="sidecar-bubble__timestamp">{formatTime(timestamp)}</span>
					<button
						className="sidecar-btn sidecar-bubble__copy"
						aria-label="Copy response"
						onClick={() => { void navigator.clipboard.writeText(content); }}
					>
						<ObsidianIcon name="copy" />
					</button>
				</div>
			)}
		</div>
	);
}
