import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import type { ActivityEntry } from "@/lib/activity";
import { api, parseApiResponse } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { cn } from "@/lib/utils";

export function ExpandableContent({
	entry,
	expanded,
	onToggle,
}: {
	entry: ActivityEntry;
	expanded: boolean;
	onToggle: () => void;
}) {
	const contentId = useId();
	const content = useRef<HTMLDivElement>(null);
	const preview = useRef<HTMLDivElement>(null);
	const previousExpanded = useRef(expanded);
	const [overflowing, setOverflowing] = useState(false);

	useLayoutEffect(() => {
		// A long expanded row can leave its focused control far above the viewport when it shrinks.
		if (previousExpanded.current && !expanded)
			content.current?.closest("article")?.scrollIntoView({ block: "nearest" });
		previousExpanded.current = expanded;
		const node = preview.current;

		if (!node) return;
		const measure = () => setOverflowing(node.scrollHeight > node.clientHeight + 1);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(node);

		return () => observer.disconnect();
	}, [entry.preview, expanded]);

	const expandable = entry.truncated || overflowing;

	return (
		<div
			ref={content}
			className={cn("pointer-events-none relative mt-3 min-w-0", !expanded && expandable && "min-h-16")}
		>
			<div
				id={contentId}
				className={cn(
					expanded && "pointer-events-auto relative z-10",
					!expanded &&
						expandable &&
						"[mask-image:linear-gradient(to_bottom,black_calc(100%_-_3rem),transparent_calc(100%_-_1rem))]",
				)}
			>
				{expanded ? (
					entry.truncated ? (
						<FullContent entry={entry} />
					) : (
						<Markdown>{entry.preview}</Markdown>
					)
				) : (
					<Markdown ref={preview} preview className="max-h-28">
						{entry.preview}
					</Markdown>
				)}
			</div>
			{(expanded || expandable) && (
				<div
					className={cn(
						"pointer-events-none z-10 flex justify-center",
						expanded ? "relative mt-2" : "absolute inset-x-0 bottom-0 h-12 items-end",
					)}
				>
					{!expanded && (
						<div
							aria-hidden="true"
							className="absolute inset-0 backdrop-blur-xs [mask-image:linear-gradient(to_bottom,transparent,black_55%)]"
						/>
					)}
					<Button
						variant="ghost"
						size="icon-sm"
						className="pointer-events-auto relative"
						aria-label={expanded ? "Collapse" : "Expand"}
						aria-expanded={expanded}
						aria-controls={contentId}
						onClick={onToggle}
					>
						{expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
					</Button>
				</div>
			)}
		</div>
	);
}

async function loadContent(entry: ActivityEntry, signal: AbortSignal) {
	if (entry.source.kind === "chat") {
		const result = await parseApiResponse(
			api.activity.chats[":chatId"].message.$get(
				{ param: { chatId: entry.source.id }, query: { entryId: entry.id } },
				{ init: { signal } },
			),
		);

		return result.content;
	}

	const result = await parseApiResponse(
		api.swarms[":swarmId"].posts[":postId"].$get(
			{ param: { swarmId: entry.source.id, postId: entry.id }, query: { page: "1", order: "newest" } },
			{ init: { signal } },
		),
	);

	return result.post.body;
}

function FullContent({ entry }: { entry: ActivityEntry }) {
	const { data: session } = authClient.useSession();

	const query = useQuery({
		queryKey: ["activity-content", session?.user.id, entry.source.kind, entry.source.id, entry.id],
		queryFn: ({ signal }) => loadContent(entry, signal),
		enabled: !!session?.user.id,
		gcTime: 0,
		retry: false,
	});

	if (query.isError)
		return (
			<div className="flex flex-col gap-2">
				<Markdown preview>{entry.preview}</Markdown>
				<p role="alert" className="text-sm text-muted-foreground">
					Full text could not be loaded.
				</p>
				<div>
					<Button variant="outline" size="sm" onClick={() => void query.refetch()}>
						Try again
					</Button>
				</div>
			</div>
		);

	if (query.isPending)
		return (
			<div className="flex flex-col gap-2">
				<Markdown preview>{entry.preview}</Markdown>
				<output className="text-sm text-muted-foreground">Loading full text…</output>
			</div>
		);

	return <Markdown>{query.data}</Markdown>;
}
