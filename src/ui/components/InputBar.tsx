import { useEffect, useRef, useState } from "react";
import type React from "react";
import { ObsidianIcon } from "../primitives/ObsidianIcon";
import { usePluginSettings } from "../hooks/usePluginSettings";
import { CommandMenu, type CommandMenuHandle } from "./CommandMenu";
import { ModelDropdown } from "./ModelDropdown";

interface Props {
	connected: boolean;
	isStreaming: boolean;
	awaitingToolDecision: boolean;
	isCommandRunning: boolean;
	onSend: (text: string) => void;
	onStop: () => void;
	onOpenPicker: () => void;
	onCommand: (name: string) => void;
}

export function InputBar({
	connected, isStreaming, awaitingToolDecision, isCommandRunning,
	onSend, onStop, onOpenPicker, onCommand,
}: Props) {
	const settings = usePluginSettings();
	const [text, setText] = useState("");
	const [menuClosedByUser, setMenuClosedByUser] = useState(false);
	const [modelDropdownOpen, setModelDropdownOpen] = useState(false);
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const menuRef = useRef<CommandMenuHandle>(null);

	const trimmed = text.trim();
	const stopMode = isStreaming && !awaitingToolDecision;
	const canSend = trimmed.length > 0 && connected && (!isStreaming || awaitingToolDecision);
	const commandMenuOpen =
		text.startsWith("/") && !isCommandRunning && !menuClosedByUser;
	const commandQuery = commandMenuOpen ? text.slice(1) : "";

	// Auto-resize on text change
	useEffect(() => {
		const t = textareaRef.current;
		if (!t) return;
		t.style.height = "auto";
		const lineHeight = parseInt(getComputedStyle(t).lineHeight, 10) || 20;
		t.style.height = `${Math.min(t.scrollHeight, lineHeight * 8)}px`;
	}, [text]);

	// Reset menu-closed flag when text changes (menu reopens on next keystroke)
	useEffect(() => {
		setMenuClosedByUser(false);
	}, [text]);

	// Global Cmd/Ctrl+Shift+A → open picker
	useEffect(() => {
		const handler = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "A") {
				e.preventDefault();
				onOpenPicker();
			}
		};
		document.addEventListener("keydown", handler);
		return () => document.removeEventListener("keydown", handler);
	}, [onOpenPicker]);

	const trySend = () => {
		if (stopMode) {
			onStop();
			return;
		}
		if (!canSend) return;
		const t = trimmed;
		setText("");
		onSend(t);
	};

	const onTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
		if (menuRef.current?.handleKeyDown(e)) return;
		if (e.key === "Enter" && !e.shiftKey) {
			e.preventDefault();
			trySend();
		}
	};

	const handleMenuSelect = (name: string) => {
		setText("");
		onCommand(name.replace(/^\//, ""));
	};

	const sendDisabled = !stopMode && !canSend;
	const sendBtnClass =
		"sidecar-btn sidecar-btn--primary sidecar-inputbar__send" +
		(sendDisabled ? " sidecar-btn--disabled" : "");

	return (
		<div className="sidecar-inputbar">
			<CommandMenu
				ref={menuRef}
				query={commandQuery}
				isOpen={commandMenuOpen}
				disabled={isCommandRunning}
				onSelect={handleMenuSelect}
				onClose={() => {
					setMenuClosedByUser(true);
					textareaRef.current?.focus();
				}}
			/>
			<div className="sidecar-inputbar__row">
				<textarea
					ref={textareaRef}
					className="sidecar-inputbar__textarea"
					placeholder="Message or /command…"
					rows={2}
					value={text}
					disabled={!connected}
					onChange={(e) => setText(e.target.value)}
					onKeyDown={onTextareaKeyDown}
				/>
			</div>
			<div className="sidecar-inputbar__model-row">
				<button
					className="sidecar-btn sidecar-inputbar__model-btn"
					onClick={(e) => {
						e.stopPropagation();
						setModelDropdownOpen(o => !o);
					}}
				>
					<span>
						{settings.activeModel === "default" ? "Default" : settings.activeModel}
					</span>
					<ObsidianIcon name="chevron-down" />
				</button>
				<button
					className={sendBtnClass}
					disabled={sendDisabled}
					onClick={trySend}
				>
					{stopMode ? (
						<>
							<ObsidianIcon name="square" />
							<span>Stop</span>
						</>
					) : (
						<>
							<ObsidianIcon name="send" />
							<span>Send</span>
						</>
					)}
				</button>
			</div>
			<ModelDropdown
				isOpen={modelDropdownOpen}
				onClose={() => setModelDropdownOpen(false)}
			/>
		</div>
	);
}
