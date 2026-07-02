import { Fragment, type ReactNode, useEffect, useMemo } from "react";
import type { ChatRevealsHookResult } from "../hooks/use-chat-reveals";
import { parseRedactedSegments, type RedactedTokenSegment, redactedSegmentDisplay } from "../lib/redacted-segments";
import { C } from "../theme";

export function RedactedText({ content, reveals }: { content: string; reveals: ChatRevealsHookResult }): ReactNode {
	const segments = useMemo(() => parseRedactedSegments(content), [content]);

	useEffect(() => {
		if (reveals.status !== "ready") return;

		for (const segment of segments) {
			if (segment.kind !== "token" || segment.origin !== "grant") continue;
			const reveal = reveals.byId.get(segment.grantId);
			if (reveals.missingIds.has(segment.grantId)) continue;
			if (reveal && (reveal.value !== null || reveal.revoked)) continue;
			reveals.reportUnknownGrantId(segment.grantId);
		}
	}, [segments, reveals.status, reveals.byId, reveals.missingIds, reveals.reportUnknownGrantId]);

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

function TokenSpan({ segment, reveals }: { segment: RedactedTokenSegment; reveals: ChatRevealsHookResult }) {
	const display = redactedSegmentDisplay(segment, reveals);
	return <span fg={display.tone === "value" ? C.accent : C.muted}>{display.text}</span>;
}
