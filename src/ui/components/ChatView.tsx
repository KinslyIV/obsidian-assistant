import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ObsidianIcon } from "../primitives/ObsidianIcon";
import type { DisplayedMessage, LiveSegment, ToolDecision } from "../hooks/useStream";
import { UserBubble } from "./bubbles/UserBubble";
import { AssistantBubble } from "./bubbles/AssistantBubble";
import { ToolCallBubble } from "./bubbles/ToolCallBubble";
import { CommandBubble } from "./bubbles/CommandBubble";

interface Props {
	messages: DisplayedMessage[];
	live: LiveSegment | null;
	awaitingToolId: string | null;
	onDecideToolCall: (id: string, d: ToolDecision) => void;
	onRetry: () => void;
}

export function ChatView({ messages, live, awaitingToolId, onDecideToolCall, onRetry }: Props) {
	const listRef = useRef<HTMLDivElement>(null);
	const anchorRef = useRef<HTMLDivElement>(null);
	const [autoScrollOn, setAutoScrollOn] = useState(true);

	const isEmpty = messages.length === 0 && live === null;

	useEffect(() => {
		const anchor = anchorRef.current;
		const list = listRef.current;
		if (!anchor || !list) return;
		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries[0];
				if (!entry) return;
				setAutoScrollOn(entry.isIntersecting);
			},
			{ root: list, threshold: 0 }
		);
		observer.observe(anchor);
		return () => observer.disconnect();
	}, []);

	// Auto-scroll on new content if user is at bottom.
	const liveSignature =
		live === null
			? "null"
			: live.kind === "streaming"
			? `s:${live.content.length}:${live.thinking.length}:${live.toolStatus ?? ""}`
			: live.kind;

	useLayoutEffect(() => {
		if (!autoScrollOn) return;
		const list = listRef.current;
		if (!list) return;
		list.scrollTop = list.scrollHeight;
	}, [messages.length, liveSignature, autoScrollOn]);

	const scrollToBottom = () => {
		const list = listRef.current;
		if (!list) return;
		list.scrollTop = list.scrollHeight;
	};

	return (
		<div className="sidecar-chatview">
			<div ref={listRef} className="sidecar-chatview__list">
				{isEmpty ? (
					<div className="sidecar-chatview__empty">
						<div>
							<ObsidianIcon name="message-square" />
						</div>
						<div className="sidecar-chatview__empty-title">Start a conversation</div>
						<div className="sidecar-chatview__empty-hint">
							Type a message or / for commands
						</div>
					</div>
				) : (
					<>
						{messages.map(msg => {
							if (msg.kind === "user") {
								return (
									<UserBubble
										key={msg.id}
										content={msg.content}
										context={msg.context}
										timestamp={msg.timestamp}
									/>
								);
							}
							if (msg.kind === "assistant") {
								return (
									<AssistantBubble
										key={msg.id}
										content={msg.content}
										thinking={msg.thinking}
										toolStatus={null}
										timestamp={msg.timestamp}
										finalized={true}
									/>
								);
							}
							if (msg.kind === "tool") {
								return (
									<ToolCallBubble
										key={msg.id}
										toolCall={msg.toolCall}
										result={msg.result}
										isInteractive={msg.id === awaitingToolId}
										onDecision={(d) => onDecideToolCall(msg.id, d)}
									/>
								);
							}
							if (msg.kind === "command") {
								return (
									<CommandBubble
										key={msg.id}
										name={msg.name}
										status={msg.status}
									/>
								);
							}
							return null;
						})}
						{live && live.kind === "streaming" && (
							<AssistantBubble
								content={live.content}
								thinking={live.thinking.length > 0 ? live.thinking : null}
								toolStatus={live.toolStatus}
								timestamp={null}
								finalized={false}
							/>
						)}
						{live && live.kind === "error" && (
							<AssistantBubble
								content=""
								thinking={null}
								toolStatus={null}
								timestamp={null}
								finalized={false}
								error={{ message: live.message, onRetry }}
							/>
						)}
						{live && live.kind === "timeout" && (
							<AssistantBubble
								content=""
								thinking={null}
								toolStatus={null}
								timestamp={null}
								finalized={false}
								timeout={{ onRetry }}
							/>
						)}
					</>
				)}
				<div ref={anchorRef} style={{ height: 1 }} />
			</div>
			<button
				className={
					"sidecar-chatview__scroll-btn" + (autoScrollOn ? " sidecar-hidden" : "")
				}
				aria-label="Scroll to bottom"
				onClick={scrollToBottom}
			>
				<ObsidianIcon name="chevron-down" />
			</button>
		</div>
	);
}
