import { CircleAlertIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipProvider } from "@/components/ui/tooltip";
import { partialActivity, type ActivityData, type ActivityEntry } from "@/lib/activity";
import { cn } from "@/lib/utils";
import { ActivityHighlights } from "./activity-highlights";
import type { FriendRequest } from "./friend-request";
import type { ActivityListActions } from "./scroll-virtual-list";
import { UnifiedFeed } from "./unified-feed";

export type ActivityViewProps = {
	data: ActivityData | undefined;
	chatUpdates?: ActivityEntry[];
	deniedChatIds?: string[];
	onVisibleChatsChange?: (ids: string[]) => void;
	isPending: boolean;
	isError: boolean;
	activeChatIds?: string[];
	liveConnected?: boolean;
	liveError?: boolean;
	refreshVersion?: number;
	friends: FriendRequest[];
} & ActivityListActions;

export function ActivityView(props: ActivityViewProps) {
	const { data } = props;
	const status = props.liveError ? "Reconnecting" : props.liveConnected ? "Live" : "Connecting";

	return (
		<TooltipProvider>
			<div
				data-activity-view="feed"
				className="workspace-page mx-auto flex w-full min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-hidden lg:gap-5"
				style={{ maxWidth: "96rem" }}
			>
				<header className="flex shrink-0 items-center justify-between gap-3">
					<h1 className="display text-2xl">Activity</h1>
					<output
						aria-label="Live updates"
						className="inline-flex items-center gap-2 text-xs text-muted-foreground"
						title={
							props.liveError
								? "Live updates interrupted. Reconnecting automatically."
								: "New messages appear at the top of your feed."
						}
					>
						<span
							aria-hidden="true"
							className={cn(
								"size-1.5 rounded-full",
								props.liveConnected && !props.liveError
									? "bg-chart-2 motion-safe:animate-pulse"
									: "bg-muted-foreground",
							)}
						/>
						{status}
					</output>
				</header>
				{props.isError && (
					<Alert variant="destructive" className="shrink-0">
						<CircleAlertIcon />
						<AlertTitle>Activity is unavailable</AlertTitle>
						<AlertDescription>
							{data
								? "Showing the latest available activity. Pull to refresh to retry."
								: "Pull to refresh to retry."}
						</AlertDescription>
					</Alert>
				)}
				{data && partialActivity(data) && (
					<Alert className="shrink-0">
						<CircleAlertIcon />
						<AlertTitle>Partial activity</AlertTitle>
						<AlertDescription>
							Showing the messages available here. {data.coverage.unavailableSources} conversations could not be
							read. Open a conversation for its full history.
						</AlertDescription>
					</Alert>
				)}
				<div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_19rem] 2xl:grid-cols-[minmax(0,1fr)_22rem]">
					{props.isPending && !data && <ActivityLoading />}
					{data && (
						<UnifiedFeed
							entries={data.entries}
							chatUpdates={props.chatUpdates}
							deniedChatIds={props.deniedChatIds}
							onVisibleChatsChange={props.onVisibleChatsChange}
							roots={data.threadRoots}
							requests={data.attention.requests}
							activeChatIds={props.activeChatIds}
							friends={props.friends}
							hasMore={props.hasMore}
							onLoadMore={props.onLoadMore}
							loadingMore={props.loadingMore}
							olderError={props.olderError}
							onRefresh={props.onRefresh}
							refreshVersion={props.refreshVersion}
						/>
					)}
					{data && (
						<ActivityHighlights
							data={data}
							chatUpdates={props.chatUpdates}
							friends={props.friends}
							deniedChatIds={props.deniedChatIds}
						/>
					)}
				</div>
			</div>
		</TooltipProvider>
	);
}

function ActivityLoading() {
	return (
		<div aria-label="Loading activity" className="space-y-3">
			<Skeleton className="h-32" />
			<Skeleton className="h-48" />
			<Skeleton className="h-32" />
		</div>
	);
}
