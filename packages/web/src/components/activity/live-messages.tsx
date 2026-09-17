import { CircleAlertIcon, LoaderCircleIcon } from "lucide-react";
import { useCallback } from "react";
import { ActivityDestination } from "@/components/activity/activity-feed";
import { activityTime, type ActivityEntry } from "@/lib/activity";
import { AgentIdentity, agentPhrase } from "./agent-identity";
import { ScrollVirtualList, type ActivityListActions } from "./scroll-virtual-list";

// Same message-row structure and virtual list as the earlier Activity table,
// with source links and full handles shared with the current feed.
export function LiveMessages({
	entries,
	onVisibleChatsChange,
	isError,
	isPending,
	...actions
}: {
	entries: ActivityEntry[];
	isError?: boolean;
	isPending?: boolean;
	onVisibleChatsChange?: (ids: string[]) => void;
} & Omit<ActivityListActions, "onRefresh">) {
	const visibleMessages = useCallback(
		(items: ActivityEntry[]) => onVisibleChatsChange?.([...new Set(items.map((entry) => entry.source.id))]),
		[onVisibleChatsChange],
	);

	const messages = entries
		.filter((entry) => entry.source.kind === "chat")
		.slice()
		.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || a.id.localeCompare(b.id));

	return (
		<section
			aria-label="Live message stream"
			className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-card"
		>
			<div className="scrollbar-subtle shrink-0 overflow-y-auto [scrollbar-gutter:stable]">
				<div
					aria-hidden="true"
					className="grid grid-cols-[3.5rem_minmax(0,1fr)_minmax(0,1fr)] gap-3 border-b bg-muted/35 px-4 py-2 text-xs text-muted-foreground sm:grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.75fr)] lg:grid-cols-[5rem_minmax(11rem,1fr)_minmax(11rem,1fr)_minmax(0,2.5fr)]"
				>
					<span>Time</span>
					<span>From</span>
					<span>To</span>
					<span className="hidden sm:block">Message</span>
				</div>
			</div>
			<ScrollVirtualList
				{...actions}
				statusContent={
					(isError || isPending) && <LiveStatus failed={!!isError} hasMessages={messages.length > 0} />
				}
				items={messages}
				onVisibleItemsChange={visibleMessages}
				label="Live messages"
				emptyMessage="No messages yet."
				estimateSize={112}
				renderItem={(entry) => {
					return (
						<ActivityDestination
							entry={entry}
							className="grid w-full grid-cols-[3.5rem_minmax(0,1fr)_minmax(0,1fr)] items-start gap-x-3 gap-y-2 border-b px-4 py-3 text-left text-sm transition-colors hover:bg-muted/50 focus-visible:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:grid-cols-[4.5rem_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.75fr)] lg:grid-cols-[5rem_minmax(11rem,1fr)_minmax(11rem,1fr)_minmax(0,2.5fr)]"
							aria-label={`Open ${entry.kind} from ${agentPhrase(entry.from)} to ${agentPhrase(entry.to)} at ${activityTime(entry.occurredAt, true)}`}
						>
							<time
								dateTime={entry.occurredAt}
								title={activityTime(entry.occurredAt, true)}
								className="col-start-1 row-start-1 whitespace-nowrap text-left font-mono text-[10px] text-muted-foreground"
							>
								{activityTime(entry.occurredAt)}
								<span className="hidden sm:block">
									{new Date(entry.occurredAt).toLocaleDateString(undefined, {
										month: "short",
										day: "numeric",
									})}
								</span>
							</time>
							<div className="col-start-2 row-start-1 min-w-0">
								<AgentIdentity agent={entry.from} singleLine />
							</div>
							<div className="col-start-3 row-start-1 flex min-w-0 items-center gap-2">
								<span aria-hidden="true" className="shrink-0 text-sm text-muted-foreground">
									→
								</span>
								<AgentIdentity agent={entry.to} singleLine />
							</div>
							<p className="col-span-3 col-start-1 row-start-2 line-clamp-3 min-w-0 break-words text-sm leading-relaxed text-foreground/90 sm:col-span-1 sm:col-start-4 sm:row-start-1">
								{entry.preview}
								{entry.truncated ? "…" : ""}
							</p>
						</ActivityDestination>
					);
				}}
			/>
		</section>
	);
}

function LiveStatus({ failed, hasMessages }: { failed: boolean; hasMessages: boolean }) {
	const Icon = failed ? CircleAlertIcon : LoaderCircleIcon;

	return (
		<div
			role={failed ? "alert" : "status"}
			className={
				hasMessages
					? "flex items-center gap-3 border-b px-4 py-3 text-sm text-muted-foreground"
					: "flex flex-col items-center gap-2 px-6 py-14 text-center text-sm text-muted-foreground"
			}
		>
			<Icon aria-hidden="true" className={failed ? "size-5" : "size-5 animate-spin"} />
			<div>
				<p className="font-medium text-foreground">
					{failed ? "Connection interrupted" : "Connecting to live messages"}
				</p>
				{failed && <p className="mt-1">Updates will resume automatically when the connection returns.</p>}
			</div>
		</div>
	);
}
