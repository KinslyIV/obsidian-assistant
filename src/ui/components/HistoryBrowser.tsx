import { useEffect, useState } from "react";
import type { Conversation, Message } from "../../types";
import { useClient } from "../PluginContext";
import { ObsidianIcon } from "../primitives/ObsidianIcon";

interface Props {
	isOpen: boolean;
	onClose: () => void;
	onLoad: (messages: Message[], sessionId: string) => void;
}

function formatDate(ts: number): string {
	const d = new Date(ts * 1000);
	return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function HistoryBrowser({ isOpen, onClose, onLoad }: Props) {
	const client = useClient();
	const [conversations, setConversations] = useState<Conversation[]>([]);

	useEffect(() => {
		if (!isOpen) return;
		let cancelled = false;
		(async () => {
			try {
				const list = await client.getConversationList();
				if (cancelled) return;
				setConversations(list.slice().sort((a, b) => b.updated_at - a.updated_at));
			} catch {
				// Leave stale list on fetch failure
			}
		})();
		return () => { cancelled = true; };
	}, [isOpen, client]);

	useEffect(() => {
		if (!isOpen) return;
		const handler = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.preventDefault();
				onClose();
			}
		};
		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, [isOpen, onClose]);

	const onDeleteRow = async (sessionId: string) => {
		try {
			await client.deleteSession(sessionId);
			setConversations(prev => prev.filter(c => c.session_id !== sessionId));
		} catch {
			// Keep list unchanged on failure
		}
	};

	const onClickRow = async (conv: Conversation) => {
		onClose();
		try {
			const messages = await client.getConversation(conv.session_id);
			onLoad(messages, conv.session_id);
		} catch {
			// Panel stays in current state
		}
	};

	return (
		<div className={"sidecar-history" + (isOpen ? "" : " sidecar-hidden")}>
			<div className="sidecar-history__header">
				<span className="sidecar-history__title">Past conversations</span>
				<button
					className="sidecar-btn sidecar-btn--icon"
					aria-label="Close history"
					onClick={onClose}
				>
					<ObsidianIcon name="x" />
				</button>
			</div>
			<div className="sidecar-history__list">
				{conversations.length === 0 ? (
					<div className="sidecar-history__empty">
						<div>
							<ObsidianIcon name="messages-square" />
						</div>
						<div>No past conversations yet</div>
					</div>
				) : (
					conversations.map(conv => {
						const topic = (conv.topic ?? "").slice(0, 30) || "Untitled";
						return (
							<div
								key={conv.session_id}
								className="sidecar-history__row"
								onClick={() => { void onClickRow(conv); }}
							>
								<div className="sidecar-history__row-content">
									<div className="sidecar-history__topic">{topic}</div>
									<div className="sidecar-history__meta">
										<span>{formatDate(conv.updated_at)}</span>
										{conv.message_count !== undefined && (
											<span>{` · ${conv.message_count} messages`}</span>
										)}
									</div>
								</div>
								<button
									className="sidecar-btn sidecar-history__delete"
									aria-label="Delete conversation"
									onClick={(e) => {
										e.stopPropagation();
										void onDeleteRow(conv.session_id);
									}}
								>
									<ObsidianIcon name="x" />
								</button>
							</div>
						);
					})
				)}
			</div>
		</div>
	);
}
