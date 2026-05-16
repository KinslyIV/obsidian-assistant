import { useEffect } from "react";
import type React from "react";

export function useOutsideClick(
	ref: React.RefObject<HTMLElement>,
	onOutside: () => void,
	when = true,
) {
	useEffect(() => {
		if (!when) return;
		const handler = (e: MouseEvent) => {
			if (ref.current && !ref.current.contains(e.target as Node)) onOutside();
		};
		document.addEventListener("click", handler);
		return () => document.removeEventListener("click", handler);
	}, [ref, onOutside, when]);
}
