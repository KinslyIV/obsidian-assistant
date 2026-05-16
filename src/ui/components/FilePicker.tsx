import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { TFolder } from "obsidian";
import { usePlugin } from "../PluginContext";
import { useOutsideClick } from "../hooks/useOutsideClick";
import { ObsidianIcon } from "../primitives/ObsidianIcon";

interface Props {
	isOpen: boolean;
	attached: Set<string>;
	onToggle: (path: string, type: "file" | "folder") => void;
	onClose: () => void;
}

function baseName(path: string): string {
	return path.split("/").pop() ?? path;
}

export function FilePicker({ isOpen, attached, onToggle, onClose }: Props) {
	const plugin = usePlugin();
	const rootRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	const [query, setQuery] = useState("");
	const [focusedIndex, setFocusedIndex] = useState(-1);
	const [snapshot, setSnapshot] = useState<{ files: string[]; folders: string[] }>({ files: [], folders: [] });

	const loadVault = useCallback(() => {
		const files = plugin.app.vault.getMarkdownFiles().map(f => f.path).sort();
		const folders = plugin.app.vault.getAllFolders()
			.filter((f): f is TFolder => f instanceof TFolder && f.path !== "/")
			.map(f => f.path)
			.sort();
		setSnapshot({ files, folders });
	}, [plugin]);

	useEffect(() => {
		if (!isOpen) return;
		setFocusedIndex(-1);
		setQuery("");
		loadVault();
		const t = window.setTimeout(() => inputRef.current?.focus(), 0);
		return () => window.clearTimeout(t);
	}, [isOpen, loadVault]);

	useOutsideClick(rootRef, onClose, isOpen);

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

	const q = query.toLowerCase();
	const matchedFiles = snapshot.files.filter(p => baseName(p).toLowerCase().includes(q));
	const matchedFolders = snapshot.folders.filter(p => (p.split("/").pop() ?? "").toLowerCase().includes(q));
	const totalVisible = matchedFiles.length + matchedFolders.length;

	const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "ArrowDown") {
			e.preventDefault();
			setFocusedIndex(i => Math.min(i + 1, totalVisible - 1));
		} else if (e.key === "ArrowUp") {
			e.preventDefault();
			setFocusedIndex(i => Math.max(i - 1, 0));
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (focusedIndex < 0) return;
			if (focusedIndex < matchedFiles.length) {
				const path = matchedFiles[focusedIndex];
				if (path) onToggle(path, "file");
			} else {
				const folderIdx = focusedIndex - matchedFiles.length;
				const path = matchedFolders[folderIdx];
				if (path) onToggle(path, "folder");
			}
		}
	};

	const rootClass = "sidecar-filepicker" + (isOpen ? "" : " sidecar-hidden");

	const renderEntry = (path: string, type: "file" | "folder", entryIndex: number) => {
		const isAttached = attached.has(path);
		const focused = entryIndex === focusedIndex;
		const label = type === "file" ? baseName(path) : path;
		return (
			<div
				key={`${type}:${path}`}
				className={
					"sidecar-filepicker__entry" +
					(isAttached ? " sidecar-filepicker__entry--attached" : "") +
					(focused ? " sidecar-filepicker__entry--focused" : "")
				}
				onClick={() => onToggle(path, type)}
			>
				<span className="sidecar-filepicker__entry-icon">
					<ObsidianIcon name={type === "file" ? "file-text" : "folder"} />
				</span>
				<span className="sidecar-filepicker__entry-name">{label}</span>
				{isAttached && (
					<span className="sidecar-filepicker__checkmark">
						<ObsidianIcon name="check" />
					</span>
				)}
			</div>
		);
	};

	return (
		<div ref={rootRef} className={rootClass}>
			<div className="sidecar-filepicker__header">
				<span className="sidecar-filepicker__search-icon">
					<ObsidianIcon name="search" />
				</span>
				<input
					ref={inputRef}
					className="sidecar-filepicker__search"
					type="text"
					placeholder="Search files and folders…"
					value={query}
					onChange={(e) => { setQuery(e.target.value); setFocusedIndex(-1); }}
					onKeyDown={onSearchKeyDown}
				/>
				<button
					className="sidecar-btn sidecar-btn--icon sidecar-filepicker__refresh"
					aria-label="Refresh file list"
					onClick={(e) => { e.stopPropagation(); loadVault(); }}
				>
					<ObsidianIcon name="refresh-cw" />
				</button>
			</div>
			<div className="sidecar-filepicker__list">
				{totalVisible === 0 ? (
					<div className="sidecar-filepicker__empty">No results</div>
				) : (
					<>
						{matchedFiles.length > 0 && (
							<>
								<div className="sidecar-filepicker__section">FILES</div>
								{matchedFiles.map((p, i) => renderEntry(p, "file", i))}
							</>
						)}
						{matchedFolders.length > 0 && (
							<>
								<div className="sidecar-filepicker__section">FOLDERS</div>
								{matchedFolders.map((p, j) => renderEntry(p, "folder", matchedFiles.length + j))}
							</>
						)}
					</>
				)}
			</div>
		</div>
	);
}
