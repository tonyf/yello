import { Fragment, type ReactNode, useMemo } from "react";
import {
	type ChatRevealsState,
	parseRedactedSegments,
	type RedactedTokenSegment,
	redactedSegmentDisplay,
} from "../lib/redacted-segments";
import { C } from "../theme";

export function RedactedText({ content, reveals }: { content: string; reveals: ChatRevealsState }): ReactNode {
	const segments = useMemo(() => parseRedactedSegments(content), [content]);
	if (segments.length === 1 && segments[0]?.kind === "text") return content;

	return (
		<>
			{segments.map((segment, i) =>
				segment.kind === "text" ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: message text segments are positional.
					<Fragment key={i}>{segment.text}</Fragment>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: message text segments are positional.
					<TokenSpan key={i} segment={segment} reveals={reveals} />
				),
			)}
		</>
	);
}

function TokenSpan({ segment, reveals }: { segment: RedactedTokenSegment; reveals: ChatRevealsState }) {
	const display = redactedSegmentDisplay(segment, reveals);
	return <span fg={display.tone === "value" ? C.accent : C.muted}>{display.text}</span>;
}
