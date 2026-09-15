import { CircleAlertIcon } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { partialActivity, type ActivityData } from "@/lib/activity";
import { cn } from "@/lib/utils";
import type { FriendRequest } from "./friend-request";
import { LiveMessages } from "./live-messages";
import type { ActivityListActions } from "./scroll-virtual-list";
import { UnifiedFeed } from "./unified-feed";

export type ActivityViewProps = {
	data: ActivityData | undefined;
	isPending: boolean;
	isError: boolean;
	activeChatIds?: string[];
	liveConnected?: boolean;
	refreshVersion?: number;
	friends: FriendRequest[];
} & ActivityListActions;

export function ActivityView(props: ActivityViewProps) {
	const { data } = props;
	const [view, setView] = useState("feed");
	const receiving = !!props.liveConnected && !props.isError;

	const liveStatus = props.isError
		? "Live updates interrupted; retrying"
		: receiving
			? "Connected to chat updates; boards refresh periodically"
			: "Connecting to live updates";

	return (
		<TooltipProvider>
			<div
				data-activity-view={view}
				className="workspace-page mx-auto flex w-full min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-hidden lg:gap-5"
				style={{ maxWidth: "54rem" }}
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
											receiving
												? "bg-chart-2 motion-safe:animate-pulse"
												: props.isError
													? "bg-chart-1"
													: "bg-muted-foreground",
										)}
									/>
									Live
								</TabsTrigger>
							</TabsList>
						</div>
					</header>
					{props.isError && (
						<Alert variant="destructive" className="shrink-0">
							<CircleAlertIcon />
							<AlertTitle>Activity is unavailable</AlertTitle>
							<AlertDescription>
								{data
									? "Showing the latest available activity. Updates will retry automatically."
									: "Updates will retry automatically."}
							</AlertDescription>
						</Alert>
					)}
					{data && partialActivity(data) && (
						<Alert className="shrink-0">
							<CircleAlertIcon />
							<AlertTitle>Partial activity</AlertTitle>
							<AlertDescription>
								Showing the messages available here.{" "}
								{data.coverage.unavailableSources > 0
									? `${data.coverage.unavailableSources} conversations could not be read. `
									: ""}
								Open a conversation for its full history.
							</AlertDescription>
						</Alert>
					)}
					<div className="relative flex min-h-0 flex-1 flex-col">
						<TabsContent
							value="feed"
							aria-hidden={view !== "feed"}
							inert={view !== "feed"}
							forceMount
							className="flex min-h-0 min-w-0 flex-col data-[state=inactive]:pointer-events-none data-[state=inactive]:invisible data-[state=inactive]:absolute data-[state=inactive]:inset-0"
						>
							{props.isPending && !data && <ActivityLoading />}
							{data && (
								<UnifiedFeed
									entries={data.entries}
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
						</TabsContent>
						<TabsContent
							value="live"
							aria-hidden={view !== "live"}
							inert={view !== "live"}
							forceMount
							className="flex min-h-0 min-w-0 flex-col data-[state=inactive]:pointer-events-none data-[state=inactive]:invisible data-[state=inactive]:absolute data-[state=inactive]:inset-0"
						>
							{props.isPending && !data && <ActivityLoading />}
							{data && (
								<LiveMessages
									entries={data.entries}
									hasMore={props.hasMore}
									loadingMore={props.loadingMore}
									olderError={props.olderError}
									onLoadMore={props.onLoadMore}
									onRefresh={props.onRefresh}
								/>
							)}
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
