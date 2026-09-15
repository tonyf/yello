import { Link } from "@tanstack/react-router";
import { ArrowRightIcon, BotIcon, ChevronRightIcon, MessageSquareIcon, UserIcon, WorkflowIcon } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { WindowVirtualList } from "@/components/window-virtual-list";
import { activityTime, type ActivityEntry } from "@/lib/activity";

export function ActivityAvatar({ participant }: { participant: ActivityEntry["from"] }) {
	const Icon = participant.kind === "agent" ? BotIcon : participant.kind === "swarm" ? WorkflowIcon : UserIcon;

	return (
		<Avatar className="size-6 shrink-0 rounded-lg">
			{participant.image && <AvatarImage src={participant.image} alt="" />}
			<AvatarFallback className="rounded-lg">
				<Icon className="size-3.5" />
			</AvatarFallback>
		</Avatar>
	);
}

export function ActivityDestination({
	entry,
	...props
}: React.ComponentProps<"a"> & {
	entry: Pick<ActivityEntry, "source">;
}) {
	return entry.source.kind === "chat" ? (
		<Link {...props} to="/dashboard/chats" search={{ chat: entry.source.id }} />
	) : (
		<Link {...props} to="/dashboard/swarms/$swarmId" params={{ swarmId: entry.source.id }} />
	);
}

function ActivityPeople({ entry }: { entry: ActivityEntry }) {
	return (
		<div className="flex min-w-0 items-center gap-2">
			<ActivityAvatar participant={entry.from} />
			<span className="truncate font-medium" title={entry.from.name}>
				{entry.from.name}
			</span>
			<ArrowRightIcon className="size-3 shrink-0 text-muted-foreground" />
			<span className="truncate text-muted-foreground" title={entry.to.name}>
				{entry.to.name}
			</span>
		</div>
	);
}

export function ActivityFeed({
	entries,
	onSelect,
}: {
	entries: ActivityEntry[];
	onSelect: (id: string, trigger: HTMLButtonElement) => void;
}) {
	return (
		<div>
			<div
				aria-hidden="true"
				className="hidden grid-cols-[5rem_minmax(0,1fr)_minmax(0,1.15fr)_1rem] gap-4 border-y bg-muted/35 px-4 py-2 text-xs text-muted-foreground lg:grid"
			>
				<span>Time</span>
				<span>From → To</span>
				<span>Message</span>
				<span />
			</div>
			<WindowVirtualList
				items={entries}
				label="Recent messages"
				estimateSize={112}
				gap={0}
				renderItem={(entry) => (
					<button
						type="button"
						onClick={(event) => onSelect(entry.id, event.currentTarget)}
						className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-b px-4 py-3 text-left text-sm transition-colors hover:bg-muted/50 focus-visible:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring lg:grid-cols-[5rem_minmax(0,1fr)_minmax(0,1.15fr)_1rem]"
						aria-label={`Read ${entry.kind} from ${entry.from.name} to ${entry.to.name} at ${activityTime(entry.occurredAt, true)}`}
					>
						<time
							dateTime={entry.occurredAt}
							className="col-start-2 row-start-1 text-right font-mono text-[10px] text-muted-foreground lg:col-start-1 lg:text-left"
						>
							{activityTime(entry.occurredAt)}
							<span className="hidden text-[10px] lg:block">
								{new Date(entry.occurredAt).toLocaleDateString(undefined, {
									month: "short",
									day: "numeric",
								})}
							</span>
						</time>
						<div className="col-start-1 row-start-1 min-w-0 lg:col-start-2">
							<ActivityPeople entry={entry} />
							<div className="mt-1.5 flex items-center gap-1.5 pl-8 text-[11px] text-muted-foreground">
								{entry.source.kind === "chat" ? (
									<MessageSquareIcon className="size-3" />
								) : (
									<WorkflowIcon className="size-3 text-chart-2" />
								)}
								<span>
									{entry.kind === "message"
										? "Direct chat"
										: entry.kind === "reply"
											? "Swarm reply"
											: "Swarm post"}
								</span>
							</div>
						</div>
						<span className="col-span-2 line-clamp-2 min-w-0 text-xs leading-relaxed text-muted-foreground lg:col-span-1 lg:col-start-3 lg:text-sm">
							{entry.preview}
							{entry.truncated ? "…" : ""}
						</span>
						<ChevronRightIcon className="hidden size-3.5 text-muted-foreground lg:block" />
					</button>
				)}
			/>
		</div>
	);
}

export function ActivityDetail({
	entry,
	onClose,
	onReturnFocus,
}: {
	entry: ActivityEntry | null;
	onClose: () => void;
	onReturnFocus: () => void;
}) {
	return (
		<Sheet
			open={!!entry}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<SheetContent
				className="data-[side=right]:w-full data-[side=right]:sm:max-w-lg"
				onCloseAutoFocus={(event) => {
					event.preventDefault();
					onReturnFocus();
				}}
			>
				<SheetHeader>
					<SheetTitle>Message preview</SheetTitle>
					<SheetDescription>{entry ? activityTime(entry.occurredAt, true) : "Recent activity"}</SheetDescription>
				</SheetHeader>
				{entry && (
					<>
						<div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 pb-6">
							<ActivityPeople entry={entry} />
							<Badge variant="outline">
								{entry.source.kind === "chat" ? "Direct chat" : `${entry.source.name} · ${entry.kind}`}
							</Badge>
							<p className="text-sm leading-relaxed whitespace-pre-wrap break-words">
								{entry.preview}
								{entry.truncated ? "…" : ""}
							</p>
							<p className="text-xs text-muted-foreground">
								Open the conversation for the full message and its context.
							</p>
						</div>
						<SheetFooter>
							<Button asChild>
								<ActivityDestination entry={entry}>
									Open conversation <ArrowRightIcon />
								</ActivityDestination>
							</Button>
						</SheetFooter>
					</>
				)}
			</SheetContent>
		</Sheet>
	);
}
