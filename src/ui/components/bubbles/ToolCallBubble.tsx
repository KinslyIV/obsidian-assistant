import { useRef, useState } from "react";
import type { ToolAction, ToolCall } from "../../../types";
import { ObsidianIcon } from "../../primitives/ObsidianIcon";
import { ObsidianMarkdown } from "../../primitives/ObsidianMarkdown";
import { DiffView } from "../../primitives/DiffView";
import type { ToolDecision } from "../../hooks/useStream";

interface Props {
	toolCall: ToolCall;
	result: string | null;
	isInteractive: boolean;
	onDecision?: (d: ToolDecision) => void;
}

const TOOL_LABELS: Record<ToolAction, string> = {
	write_note: "Write note",
	edit_note: "Edit note",
	python_repl: "Python REPL",
};

const TOOL_ICONS: Record<ToolAction, string> = {
	write_note: "file-plus",
	edit_note: "file-pen",
	python_repl: "terminal",
};

function baseName(path: string): string {
	return path.split("/").pop() ?? path;
}

export function ToolCallBubble({ toolCall, result, isInteractive, onDecision }: Props) {
	const [expanded, setExpanded] = useState(false);
	const [editing, setEditing] = useState(false);
	const [hasBeenEdited, setHasBeenEdited] = useState(false);
	const [draftContent, setDraftContent] = useState<string>(() =>
		toolCall.action === "edit_note"
			? (toolCall.final_content ?? "")
			: toolCall.content
	);
	const bodyRef = useRef<HTMLDivElement>(null);

	const status = toolCall.status;
	const statusClass =
		status === "approved" ? " sidecar-bubble--tool-call-approved"
		: status === "rejected" ? " sidecar-bubble--tool-call-rejected"
		: status === "modified" ? " sidecar-bubble--tool-call-modified"
		: "";

	const bodyExpanded = expanded || editing;
	const bodyClass =
		"sidecar-tool-call__body " +
		(bodyExpanded ? "sidecar-tool-call__body--expanded" : "sidecar-tool-call__body--collapsed") +
		(editing ? " sidecar-tool-call__body--editing" : "");

	const onBodyClick = (e: React.MouseEvent<HTMLDivElement>) => {
		if (editing) return;
		const target = e.target as HTMLElement;
		if (target.closest("a")) return;
		const sel = window.getSelection();
		if (sel && sel.toString().length > 0 && bodyRef.current && bodyRef.current.contains(sel.anchorNode)) return;
		setExpanded(v => !v);
	};

	const onBodyKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		if (editing) return;
		if (e.key === "Enter" || e.key === " ") {
			e.preventDefault();
			setExpanded(v => !v);
		}
	};

	const enterEdit = () => {
		setEditing(true);
		setHasBeenEdited(true);
	};
	const exitEdit = () => {
		setEditing(false);
	};
	const onEditClick = () => {
		if (editing) exitEdit();
		else enterEdit();
	};
	const onReject = () => {
		onDecision?.({ status: "rejected", reason: null });
	};
	const onApprove = () => {
		if (editing) exitEdit();
		if (hasBeenEdited) {
			onDecision?.({ status: "modified", final_content: draftContent });
		} else {
			onDecision?.({ status: "approved" });
		}
	};

	const renderBodyContent = () => {
		if (editing) {
			return (
				<textarea
					className="sidecar-tool-call__editor sidecar-selectable"
					value={draftContent}
					rows={Math.min(20, Math.max(6, draftContent.split("\n").length))}
					autoFocus
					onChange={(e) => setDraftContent(e.target.value)}
					onClick={(e) => e.stopPropagation()}
					onKeyDown={(e) => e.stopPropagation()}
				/>
			);
		}
		if (toolCall.action === "edit_note") {
			const modified = hasBeenEdited ? draftContent : (toolCall.final_content ?? "");
			return (
				<DiffView
					original={toolCall.content}
					modified={modified}
					className="sidecar-tool-call__diff sidecar-selectable"
				/>
			);
		}
		const displayed = hasBeenEdited
			? draftContent
			: (toolCall.status === "modified" && toolCall.final_content !== null
				? toolCall.final_content
				: toolCall.content);
		const wrapped =
			toolCall.action === "python_repl"
				? "```python\n" + displayed + "\n```"
				: displayed;
		return (
			<ObsidianMarkdown
				content={wrapped}
				className="sidecar-tool-call__md-content sidecar-selectable"
			/>
		);
	};

	return (
		<div className={"sidecar-bubble sidecar-bubble--tool-call" + statusClass}>
			<div className="sidecar-tool-call__header">
				<span className="sidecar-tool-call__action">
					<ObsidianIcon name={TOOL_ICONS[toolCall.action]} />
				</span>
				<span className="sidecar-tool-call__title">
					{TOOL_LABELS[toolCall.action]} — {baseName(toolCall.path)}
				</span>
			</div>

			{toolCall.prompt && (
				<div className="sidecar-tool-call__prompt">{toolCall.prompt}</div>
			)}

			<div className="sidecar-tool-call__path">{toolCall.path}</div>

			<div
				ref={bodyRef}
				className={bodyClass}
				role="button"
				tabIndex={0}
				aria-expanded={bodyExpanded ? "true" : "false"}
				aria-label="Toggle content"
				onClick={onBodyClick}
				onKeyDown={onBodyKeyDown}
			>
				<span className="sidecar-tool-call__chevron">
					<ObsidianIcon name="chevron-down" />
				</span>
				{renderBodyContent()}
			</div>

			{isInteractive ? (
				<div className="sidecar-tool-call__actions">
					<button
						className="sidecar-btn sidecar-tool-call__btn sidecar-tool-call__btn--edit"
						onClick={onEditClick}
					>
						{editing ? "Done" : "Edit"}
					</button>
					<button
						className="sidecar-btn sidecar-tool-call__btn sidecar-tool-call__btn--reject"
						onClick={onReject}
					>
						Reject
					</button>
					<button
						className="sidecar-btn sidecar-tool-call__btn sidecar-tool-call__btn--approve"
						onClick={onApprove}
					>
						Approve
					</button>
				</div>
			) : (
				status !== "pending" && (
					<>
						<div className="sidecar-tool-call__status">
							<span>
								<ObsidianIcon
									name={
										status === "approved" ? "check"
										: status === "rejected" ? "x"
										: "pencil"
									}
								/>
							</span>
							<span>
								{status === "approved" ? "Approved"
									: status === "rejected" ? "Rejected"
									: "Modified"}
							</span>
						</div>
						{status === "rejected" && toolCall.reason && (
							<div className="sidecar-tool-call__reason sidecar-selectable">
								<div className="sidecar-tool-call__reason-label">Reason</div>
								<div className="sidecar-tool-call__reason-text">{toolCall.reason}</div>
							</div>
						)}
					</>
				)
			)}

			{result !== null && (
				<div className="sidecar-tool-call__result sidecar-selectable">
					<div className="sidecar-tool-call__result-label">Result</div>
					<pre className="sidecar-tool-call__result-content">{result}</pre>
				</div>
			)}
		</div>
	);
}
