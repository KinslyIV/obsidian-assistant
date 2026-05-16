import { forwardRef, useEffect, useImperativeHandle, useState } from "react";
import type React from "react";

interface Command {
	name: string;
	description: string;
}

const COMMANDS: Command[] = [];

interface Props {
	query: string;
	isOpen: boolean;
	disabled: boolean;
	onSelect: (name: string) => void;
	onClose: () => void;
}

export interface CommandMenuHandle {
	handleKeyDown(e: React.KeyboardEvent): boolean;
}

export const CommandMenu = forwardRef<CommandMenuHandle, Props>(function CommandMenu(
	{ query, isOpen, disabled, onSelect, onClose },
	ref,
) {
	const [focusedIndex, setFocusedIndex] = useState(0);

	const q = query.toLowerCase();
	const filtered = q
		? COMMANDS.filter(c => c.name.includes(q) || c.description.toLowerCase().includes(q))
		: [...COMMANDS];

	useEffect(() => { setFocusedIndex(0); }, [query]);

	useImperativeHandle(ref, () => ({
		handleKeyDown(e: React.KeyboardEvent): boolean {
			if (!isOpen || disabled) return false;
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setFocusedIndex(i => Math.min(i + 1, filtered.length - 1));
				return true;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				setFocusedIndex(i => Math.max(i - 1, 0));
				return true;
			}
			if (e.key === "Enter") {
				e.preventDefault();
				const cmd = filtered[focusedIndex];
				if (cmd) {
					onSelect(cmd.name);
					onClose();
				}
				return true;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				onClose();
				return true;
			}
			return false;
		},
	}), [isOpen, disabled, filtered, focusedIndex, onSelect, onClose]);

	const hidden = !isOpen || disabled || filtered.length === 0;
	const rootClass =
		"sidecar-command-menu" +
		(hidden ? " sidecar-hidden" : "") +
		(disabled ? " sidecar-command-menu--disabled" : "");

	return (
		<div className={rootClass}>
			{!hidden && filtered.map((cmd, i) => (
				<div
					key={cmd.name}
					className={
						"sidecar-command-menu__item" +
						(i === focusedIndex ? " sidecar-command-menu__item--focused" : "")
					}
					onClick={() => { onSelect(cmd.name); onClose(); }}
				>
					<span className="sidecar-command-menu__name">{cmd.name}</span>
					<span className="sidecar-command-menu__desc">{cmd.description}</span>
				</div>
			))}
		</div>
	);
});
