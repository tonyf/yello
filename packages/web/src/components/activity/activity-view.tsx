import { CircleAlertIcon } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { partialActivity, type ActivityData, type ActivityEntry } from "@/lib/activity";
import { cn } from "@/lib/utils";
import { ActivityHighlights } from "./activity-highlights";
import type { FriendRequest } from "./friend-request";
import { LiveMessages } from "./live-messages";
import type { ActivityListActions } from "./scroll-virtual-list";
import { UnifiedFeed } from "./unified-feed";

export type ActivityViewProps = {
	data: ActivityData | undefined;
	view?: string;
	onViewChange?: (view: string) => void;
	chatUpdates?: ActivityEntry[];
	deniedChatIds?: string[];
	onFeedVisibleChatsChange?: (ids: string[]) => void;
	onLiveVisibleChatsChange?: (ids: string[]) => void;
	live?: { data: ActivityData | undefined; isPending: boolean; isError: boolean } & Omit<
		ActivityListActions,
		"onRefresh"
	>;
	isPending: boolean;
	isError: boolean;
	activeChatIds?: string[];
	liveConnected?: boolean;
	refreshVersion?: number;
	friends: FriendRequest[];
} & ActivityListActions;

export function ActivityView(props: ActivityViewProps) {
	const { data } = props;
	const [localView, setLocalView] = useState("feed");
	const view = props.view ?? localView;
	const setView = props.onViewChange ?? setLocalView;
	const live = props.live ?? props;

	const shown = view === "live" ? live : props;
	const liveEntries = combineLiveEntries(live.data, props.chatUpdates, props.deniedChatIds);
	const receiving = !!props.liveConnected && !live.isError;

	const liveStatus = describeLiveStatus(live.isError, receiving);

	return (
		<TooltipProvider>
			<div
				data-activity-view={view}
				className="workspace-page mx-auto flex w-full min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-hidden lg:gap-5"
				style={{ maxWidth: "96rem" }}
			>
				<Tabs value={view} onValueChange={setView} className="min-h-0 min-w-0 flex-1 gap-4 lg:gap-5">
					<header className="shrink-0">
						<div className="flex items-center justify-between gap-3">
							<h1 className="display text-2xl">Activity</h1>
							<TabsList aria-label="Activity views" className="shrink-0">
								<TabsTrigger value="feed">Feed</TabsTrigger>
								<TabsTrigger value="live" title={liveStatus} aria-description={liveStatus}>
									<span
										aria-hidden="true"
										className={cn(
											"size-1.5 shrink-0 rounded-full",
											liveIndicatorClass(receiving, live.isError),
										)}
									/>
									Live
								</TabsTrigger>
							</TabsList>
						</div>
					</header>
					{view === "feed" && shown.isError && (
						<Alert variant="destructive" className="shrink-0">
							<CircleAlertIcon />
							<AlertTitle>Activity is unavailable</AlertTitle>
							<AlertDescription>
								{shown.data
									? "Showing the latest available activity. Pull to refresh to retry."
									: "Pull to refresh to retry."}
							</AlertDescription>
						</Alert>
					)}
					{shown.data && partialActivity(shown.data) && (
						<Alert className="shrink-0">
							<CircleAlertIcon />
							<AlertTitle>Partial activity</AlertTitle>
							<AlertDescription>
								Showing the messages available here.{" "}
								{shown.data.coverage.unavailableSources > 0
									? `${shown.data.coverage.unavailableSources} conversations could not be read. `
									: ""}
								Open a conversation for its full history.
							</AlertDescription>
						</Alert>
					)}
					{/* Keep panels measurable for virtualization; opacity also hides composited, clamped text. */}
					<div className="relative flex min-h-0 flex-1 flex-col">
						<TabsContent
							value="feed"
							aria-hidden={view !== "feed"}
							inert={view !== "feed"}
							forceMount
							style={{ opacity: view === "feed" ? 1 : 0 }}
							className="grid min-h-0 min-w-0 grid-cols-1 gap-6 data-[state=inactive]:pointer-events-none data-[state=inactive]:invisible data-[state=inactive]:absolute data-[state=inactive]:inset-0 xl:grid-cols-[minmax(0,1fr)_19rem] 2xl:grid-cols-[minmax(0,1fr)_22rem]"
						>
							{props.isPending && !data && <ActivityLoading />}
							{data && (
								<UnifiedFeed
									entries={data.entries}
									chatUpdates={props.chatUpdates}
									deniedChatIds={props.deniedChatIds}
									onVisibleChatsChange={props.onFeedVisibleChatsChange}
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
								<ActivityHighlights data={data} friends={props.friends} deniedChatIds={props.deniedChatIds} />
							)}
						</TabsContent>
						<TabsContent
							value="live"
							aria-hidden={view !== "live"}
							inert={view !== "live"}
							forceMount
							style={{ opacity: view === "live" ? 1 : 0 }}
							className="flex min-h-0 min-w-0 flex-col data-[state=inactive]:pointer-events-none data-[state=inactive]:invisible data-[state=inactive]:absolute data-[state=inactive]:inset-0"
						>
							<LiveMessages
								isError={live.isError}
								isPending={live.isPending}
								entries={liveEntries}
								onVisibleChatsChange={props.onLiveVisibleChatsChange}
								hasMore={live.hasMore}
								loadingMore={live.loadingMore}
								olderError={live.olderError}
								onLoadMore={live.onLoadMore}
							/>
						</TabsContent>
					</div>
				</Tabs>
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

function combineLiveEntries(data: ActivityData | undefined, updates: ActivityEntry[] = [], denied: string[] = []) {
	return [...new Map([...(data?.entries ?? []), ...updates].map((entry) => [entry.id, entry])).values()].filter(
		(entry) => !denied.includes(entry.source.id),
	);
}

function describeLiveStatus(failed: boolean, receiving: boolean) {
	if (failed) return "Live updates interrupted";

	return receiving ? "Streaming visible active chats" : "Waiting for active chats";
}

function liveIndicatorClass(receiving: boolean, failed: boolean) {
	if (receiving) return "bg-chart-2 motion-safe:animate-pulse";

	return failed ? "bg-chart-1" : "bg-muted-foreground";
}
