import { diffLines } from "diff";

interface Props {
	original: string;
	modified: string;
	className?: string;
}

export function DiffView({ original, modified, className }: Props) {
	const changes = diffLines(original, modified);
	const rendered: Array<{ marker: "+" | "−" | " "; text: string }> = [];
	for (const change of changes) {
		const lines = change.value.split("\n");
		if (lines[lines.length - 1] === "") lines.pop();
		for (const line of lines) {
			rendered.push({
				marker: change.added ? "+" : change.removed ? "−" : " ",
				text: line,
			});
		}
	}
	return (
		<div className={className}>
			{rendered.map((l, i) => (
				<div
					key={i}
					className={
						"sidecar-diff__line" +
						(l.marker === "+"
							? " sidecar-diff__line--added"
							: l.marker === "−"
							? " sidecar-diff__line--removed"
							: "")
					}
				>
					<span className="sidecar-diff__gutter">{l.marker}</span>
					<span className="sidecar-diff__text sidecar-selectable">{l.text}</span>
				</div>
			))}
		</div>
	);
}
