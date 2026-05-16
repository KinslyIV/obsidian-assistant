import { useEffect, useRef } from "react";
import { setIcon } from "obsidian";

interface Props {
	name: string;
	className?: string;
	"aria-label"?: string;
}

export function ObsidianIcon({ name, className, ...rest }: Props) {
	const ref = useRef<HTMLSpanElement>(null);
	useEffect(() => {
		if (ref.current) setIcon(ref.current, name);
	}, [name]);
	return <span ref={ref} className={className} {...rest} />;
}
