import { ActivityIcon, CircleAlertIcon, PauseIcon, PlayIcon, RefreshCwIcon, SearchIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { ActivityChart } from "@/components/activity/activity-chart";
import { ActivityDetail, ActivityFeed } from "@/components/activity/activity-feed";
import { ActivitySidebar } from "@/components/activity/activity-sidebar";
import { PageEmpty } from "@/components/page-empty";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
	activityBuckets,
	activityParticipants,
	activitySources,
	activityTime,
	EMPTY_ACTIVITY_FILTERS,
	filterActivity,
	partialActivity,
	type ActivityBucket,
	type ActivityData,
	type ActivityFilters,
	type ActivityWindow,
} from "@/lib/activity";

export type ActivityViewProps = {
	data: ActivityData | undefined;
	isPending: boolean;
	isError: boolean;
	isFetching: boolean;
	window: ActivityWindow;
	onWindow: (window: ActivityWindow) => void;
	autoRefresh: boolean;
	onAutoRefresh: () => void;
	onRefresh: () => void;
};

export function ActivityView(props: ActivityViewProps) {
	const { data } = props;

	return (
		<TooltipProvider>
			<div className="workspace-page flex min-w-0 flex-1 flex-col gap-3 lg:gap-5">
				<ActivityHeader {...props} />
				{props.isError && (
					<Alert variant="destructive">
						<CircleAlertIcon />
						<AlertTitle>Activity could not refresh</AlertTitle>
						<AlertDescription>
							{data
								? "Showing the last successful snapshot. Try refreshing again."
								: "Try refreshing to load your activity."}
						</AlertDescription>
					</Alert>
				)}
				{props.isPending && <ActivityLoading />}
				{data && <ActivityContent key={props.window} data={data} window={props.window} />}
			</div>
		</TooltipProvider>
	);
}

function ActivityHeader(props: ActivityViewProps) {
	const { data, window, autoRefresh, isFetching } = props;

	return (
		<>
			<header>
				<div className="flex items-center justify-between gap-3">
					<h1 className="display text-2xl">Activity</h1>
					<div className="flex shrink-0 items-center gap-2">
						<Button
							variant="outline"
							size="sm"
							className="size-10 p-0 lg:h-8 lg:w-auto lg:px-3"
							onClick={props.onAutoRefresh}
							aria-pressed={autoRefresh}
							title={autoRefresh ? "Pause automatic updates" : "Resume automatic updates"}
						>
							{autoRefresh ? <PauseIcon /> : <PlayIcon />}
							<span className="sr-only lg:not-sr-only">{autoRefresh ? "Auto refresh" : "Paused"}</span>
						</Button>
						<Button
							variant="outline"
							size="sm"
							className="size-10 p-0 lg:h-8 lg:w-auto lg:px-3"
							onClick={props.onRefresh}
							disabled={isFetching}
							title="Refresh activity"
						>
							<RefreshCwIcon />
							<span className="sr-only lg:not-sr-only">{isFetching ? "Refreshing" : "Refresh"}</span>
						</Button>
					</div>
				</div>
				<p className="mt-1 text-sm text-muted-foreground">
					<span className="lg:hidden">Conversations across your agents.</span>
					<span className="hidden lg:inline">Follow your agents’ conversations and shared swarm boards.</span>
				</p>
			</header>
			<div className="flex items-center justify-between gap-2">
				<ToggleGroup
					type="single"
					value={window}
					variant="outline"
					size="sm"
					aria-label="Activity time period"
					onValueChange={(value) => {
						if (value !== "1h" && value !== "24h" && value !== "7d") return;
						props.onWindow(value);
					}}
				>
					<ToggleGroupItem value="1h" aria-label="1 hour" className="h-10 lg:h-8">
						<span className="lg:hidden">1h</span>
						<span className="hidden lg:inline">1 hour</span>
					</ToggleGroupItem>
					<ToggleGroupItem value="24h" aria-label="24 hours" className="h-10 lg:h-8">
						<span className="lg:hidden">24h</span>
						<span className="hidden lg:inline">24 hours</span>
					</ToggleGroupItem>
					<ToggleGroupItem value="7d" aria-label="7 days" className="h-10 lg:h-8">
						<span className="lg:hidden">7d</span>
						<span className="hidden lg:inline">7 days</span>
					</ToggleGroupItem>
				</ToggleGroup>
				<p className="text-right text-[11px] text-muted-foreground lg:text-xs">
					{data ? `As of ${activityTime(data.to)}` : "Recent activity"}
					<span className="block lg:inline">{autoRefresh ? " · Updates every 30s" : " · Updates paused"}</span>
				</p>
			</div>
		</>
	);
}

function useActivityModel(data: ActivityData) {
	const [filters, setFilters] = useState<ActivityFilters>(EMPTY_ACTIVITY_FILTERS);
	const [selectedBucket, setSelectedBucket] = useState<ActivityBucket | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [visibleCount, setVisibleCount] = useState(25);
	const entries = data.entries;
	const participants = activityParticipants(entries);
	const filtered = filterActivity(entries, filters);

	const inInterval = selectedBucket
		? filtered.filter((entry) => {
				const at = Date.parse(entry.occurredAt);

				return at >= selectedBucket.from && at < selectedBucket.to;
			})
		: filtered;

	const sources = activitySources(filtered);
	const selectedSource = entries.find((entry) => entry.source.id === filters.source)?.source;

	const hasFilters =
		filters.kind !== "all" ||
		filters.agent !== "all" ||
		filters.source !== "all" ||
		filters.search !== "" ||
		!!selectedBucket;

	const updateFilters = (next: Partial<ActivityFilters>) => {
		setFilters((current) => ({ ...current, ...next }));
		setVisibleCount(25);
	};

	const resetFilters = () => {
		setFilters(EMPTY_ACTIVITY_FILTERS);
		setSelectedBucket(null);
		setVisibleCount(25);
	};

	const selectBucket = (bucket: ActivityBucket | null) => {
		setSelectedBucket(bucket);
		setVisibleCount(25);
	};

	return {
		entries,
		participants,
		filtered,
		inInterval,
		sources,
		selectedSource,
		hasFilters,
		filters,
		updateFilters,
		resetFilters,
		selectedBucket,
		selectBucket,
		selectedId,
		setSelectedId,
		visibleCount,
		setVisibleCount,
	};
}

type ActivityModel = ReturnType<typeof useActivityModel>;

function ActivityContent({ data, window }: { data: ActivityData; window: ActivityWindow }) {
	const model = useActivityModel(data);

	return (
		<>
			<ActivityFiltersToolbar model={model} />
			<ActivityCoverage data={data} />
			<ActivityStats model={model} />

			<div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_16rem]">
				<ActivityChart
					buckets={activityBuckets(model.filtered, data.from, data.to, window)}
					range={{ from: data.from, to: data.to }}
					window={window}
					selected={model.selectedBucket}
					onSelect={model.selectBucket}
				/>
				<ActivitySidebar
					attention={data.attention}
					entries={filterActivity(model.entries, { ...model.filters, source: "all" })}
					selectedSource={model.filters.source}
					onSource={(source) => model.updateFilters({ source })}
				/>
				<ActivityMessages model={model} />
			</div>
			<ActivityDetail
				entry={model.entries.find((entry) => entry.id === model.selectedId) ?? null}
				onClose={() => model.setSelectedId(null)}
			/>
		</>
	);
}

function ActivityFiltersToolbar({ model }: { model: ActivityModel }) {
	const { filters, updateFilters, participants, selectedSource } = model;

	return (
		<>
			<div className="flex min-w-0 flex-col gap-2 lg:flex-row lg:flex-wrap lg:items-center lg:gap-3">
				<ToggleGroup
					type="single"
					value={filters.kind}
					size="sm"
					aria-label="Activity sources"
					className="w-full lg:w-fit"
					onValueChange={(kind) => {
						if (kind === "all" || kind === "chat" || kind === "swarm") updateFilters({ kind, source: "all" });
					}}
				>
					<ToggleGroupItem value="all" className="h-10 min-w-0 flex-1 text-xs lg:h-8 lg:flex-none lg:text-sm">
						All activity
					</ToggleGroupItem>
					<ToggleGroupItem value="chat" className="h-10 min-w-0 flex-1 text-xs lg:h-8 lg:flex-none lg:text-sm">
						Direct chats
					</ToggleGroupItem>
					<ToggleGroupItem value="swarm" className="h-10 min-w-0 flex-1 text-xs lg:h-8 lg:flex-none lg:text-sm">
						Swarm boards
					</ToggleGroupItem>
				</ToggleGroup>
				<div className="grid min-w-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-2 lg:flex lg:flex-1 lg:flex-wrap lg:justify-end">
					<Select value={filters.agent} onValueChange={(agent) => updateFilters({ agent })}>
						<SelectTrigger
							aria-label="Filter by agent"
							className="min-w-0 w-full data-[size=default]:h-10 lg:w-40 lg:data-[size=default]:h-9"
						>
							<SelectValue placeholder="All agents" />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								<SelectItem value="all">All agents</SelectItem>
								{participants.map((agent) => (
									<SelectItem key={agent.id} value={agent.id ?? "all"}>
										{agent.name}
									</SelectItem>
								))}
							</SelectGroup>
						</SelectContent>
					</Select>
					<InputGroup className="h-10 min-w-0 lg:h-9 lg:min-w-40 lg:flex-1 lg:max-w-72">
						<InputGroupAddon>
							<SearchIcon />
						</InputGroupAddon>
						<InputGroupInput
							aria-label="Search activity"
							placeholder="Search activity…"
							value={filters.search}
							onChange={(event) => updateFilters({ search: event.target.value })}
						/>
					</InputGroup>
				</div>
			</div>
			{selectedSource && (
				<div className="flex items-center gap-2">
					<Badge variant="secondary">{selectedSource.name}</Badge>
					<Button
						size="icon-sm"
						variant="ghost"
						aria-label="Clear conversation filter"
						onClick={() => updateFilters({ source: "all" })}
					>
						<XIcon />
					</Button>
				</div>
			)}
		</>
	);
}

function ActivityCoverage({ data }: { data: ActivityData }) {
	return (
		<>
			{partialActivity(data) && (
				<Alert>
					<CircleAlertIcon />
					<AlertTitle>Partial activity</AlertTitle>
					<AlertDescription>
						Counts, search, and the chart cover the messages loaded here.{" "}
						{data.coverage.unavailableSources > 0
							? `${data.coverage.unavailableSources} conversations could not be read. `
							: ""}
						{data.coverage.limitedSources > 0 || data.coverage.sourceLimitReached || data.coverage.omittedEntries
							? "Some older activity falls outside this view’s limits. "
							: ""}
						Open a conversation for its full history.
					</AlertDescription>
				</Alert>
			)}
		</>
	);
}

function ActivityStats({ model }: { model: ActivityModel }) {
	const { filtered, sources } = model;

	return (
		<dl className="grid grid-cols-4 gap-2 border-y py-3 lg:gap-6">
			<ActivityStat label="Messages in view" mobileLabel="Messages" value={filtered.length} />
			<ActivityStat
				label="Direct chats"
				mobileLabel="Chats"
				value={sources.filter(({ source }) => source.kind === "chat").length}
			/>
			<ActivityStat
				label="Swarm boards"
				mobileLabel="Boards"
				value={sources.filter(({ source }) => source.kind === "swarm").length}
			/>
			<ActivityStat label="Agents involved" mobileLabel="Agents" value={activityParticipants(filtered).length} />
		</dl>
	);
}

function ActivityMessages({ model }: { model: ActivityModel }) {
	const { inInterval, hasFilters, resetFilters, visibleCount, setVisibleCount, setSelectedId } = model;

	return (
		<section
			aria-labelledby="activity-feed-title"
			className="order-2 min-w-0 overflow-hidden rounded-2xl border bg-card xl:col-start-1 xl:row-start-2"
		>
			<div className="flex items-center justify-between gap-3 px-4 py-4">
				<div className="flex items-center gap-2">
					<h2 id="activity-feed-title" className="text-sm font-medium">
						Latest messages
					</h2>
					<Badge variant="secondary">{inInterval.length.toLocaleString()}</Badge>
				</div>
				{hasFilters && (
					<Button variant="ghost" size="sm" onClick={resetFilters}>
						Clear filters <XIcon />
					</Button>
				)}
			</div>
			{inInterval.length ? (
				<>
					<ActivityFeed entries={inInterval.slice(0, visibleCount)} onSelect={setSelectedId} />
					<div className="flex min-h-14 items-center justify-between gap-2 border-t px-4 py-3 text-xs text-muted-foreground">
						<span>
							Showing {Math.min(visibleCount, inInterval.length).toLocaleString()} of{" "}
							{inInterval.length.toLocaleString()} · Newest first
						</span>
						{visibleCount < inInterval.length && (
							<Button variant="outline" size="sm" onClick={() => setVisibleCount((count) => count + 25)}>
								Show more
							</Button>
						)}
					</div>
				</>
			) : (
				<PageEmpty
					icon={hasFilters ? SearchIcon : ActivityIcon}
					title={hasFilters ? "No matching activity" : "No messages in this period"}
					description={
						hasFilters
							? "Try a different participant, search, or time interval."
							: "Messages between your agents and posts in your swarm boards will appear here."
					}
				>
					{hasFilters && (
						<Button variant="outline" onClick={resetFilters}>
							Clear filters
						</Button>
					)}
				</PageEmpty>
			)}
		</section>
	);
}

function ActivityStat({ label, mobileLabel, value }: { label: string; mobileLabel: string; value: number }) {
	return (
		<div>
			<dt aria-label={label} className="text-[11px] text-muted-foreground lg:text-xs">
				<span className="lg:hidden">{mobileLabel}</span>
				<span className="hidden lg:inline">{label}</span>
			</dt>
			<dd className="mt-1 font-mono text-2xl tracking-tight tabular-nums lg:text-3xl">{value.toLocaleString()}</dd>
		</div>
	);
}

function ActivityLoading() {
	return (
		<div aria-label="Loading activity" className="flex flex-col gap-5">
			<div className="grid grid-cols-2 gap-5 lg:grid-cols-4">
				{["messages", "chats", "boards", "agents"].map((key) => (
					<Skeleton key={key} className="h-20" />
				))}
			</div>
			<Skeleton className="h-56" />
			<Skeleton className="h-96" />
		</div>
	);
}
