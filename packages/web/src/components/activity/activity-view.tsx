import {
	ActivityIcon,
	CircleAlertIcon,
	PauseIcon,
	PlayIcon,
	RefreshCwIcon,
	SearchIcon,
	SlidersHorizontalIcon,
	XIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { ActivityChart } from "@/components/activity/activity-chart";
import { ActivityDetail, ActivityFeed } from "@/components/activity/activity-feed";
import { ActivitySidebar } from "@/components/activity/activity-sidebar";
import { PageEmpty } from "@/components/page-empty";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
	activityBuckets,
	activityParticipants,
	activitySources,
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
				{!data && <ActivityPeriod window={props.window} onWindow={props.onWindow} />}
				{props.isPending && <ActivityLoading />}
				{data && <ActivityContent key={props.window} data={data} window={props.window} onWindow={props.onWindow} />}
			</div>
		</TooltipProvider>
	);
}

function ActivityHeader(props: ActivityViewProps) {
	const { autoRefresh, isFetching } = props;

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

function ActivityContent({
	data,
	window,
	onWindow,
}: {
	data: ActivityData;
	window: ActivityWindow;
	onWindow: (window: ActivityWindow) => void;
}) {
	const model = useActivityModel(data);

	return (
		<>
			<ActivityFiltersToolbar model={model} window={window} onWindow={onWindow} />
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

function ActivityPeriod({ window, onWindow }: { window: ActivityWindow; onWindow: (window: ActivityWindow) => void }) {
	const changeWindow = (value: string) => {
		if (value === "1h" || value === "24h" || value === "7d") onWindow(value);
	};

	return (
		<>
			<div className="lg:hidden">
				<Select value={window} onValueChange={changeWindow}>
					<SelectTrigger aria-label="Activity time period" className="w-18 data-[size=default]:h-10">
						<SelectValue>{window}</SelectValue>
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							<SelectItem value="1h">1 hour</SelectItem>
							<SelectItem value="24h">24 hours</SelectItem>
							<SelectItem value="7d">7 days</SelectItem>
						</SelectGroup>
					</SelectContent>
				</Select>
			</div>
			<ToggleGroup
				type="single"
				value={window}
				onValueChange={changeWindow}
				variant="outline"
				size="sm"
				aria-label="Activity time period"
				className="hidden shrink-0 lg:flex"
			>
				<ToggleGroupItem value="1h">1 hour</ToggleGroupItem>
				<ToggleGroupItem value="24h">24 hours</ToggleGroupItem>
				<ToggleGroupItem value="7d">7 days</ToggleGroupItem>
			</ToggleGroup>
		</>
	);
}

function ActivityFiltersToolbar({
	model,
	window,
	onWindow,
}: {
	model: ActivityModel;
	window: ActivityWindow;
	onWindow: (window: ActivityWindow) => void;
}) {
	const { filters, updateFilters, selectedSource } = model;

	return (
		<>
			<div className="flex min-w-0 items-center gap-2">
				<ActivityPeriod window={window} onWindow={onWindow} />
				<InputGroup className="h-10 min-w-0 flex-1 lg:ml-auto lg:h-9 lg:max-w-80">
					<InputGroupAddon className="hidden sm:flex">
						<SearchIcon />
					</InputGroupAddon>
					<InputGroupInput
						aria-label="Search activity"
						placeholder="Search"
						value={filters.search}
						onChange={(event) => updateFilters({ search: event.target.value })}
					/>
				</InputGroup>
				<ActivityFilterPopover model={model} />
			</div>
			{selectedSource && (
				<div className="flex min-w-0 items-center gap-2">
					<Badge variant="secondary" className="min-w-0">
						<span className="truncate">{selectedSource.name}</span>
					</Badge>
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

function ActivityFilterPopover({ model }: { model: ActivityModel }) {
	const { filters, updateFilters, participants } = model;
	const id = useId();
	const count = Number(filters.kind !== "all") + Number(filters.agent !== "all");

	return (
		<Popover>
			<PopoverTrigger asChild>
				<Button
					variant={count ? "secondary" : "outline"}
					size="sm"
					className="h-10 gap-1.5 lg:h-9"
					aria-label={count ? `Filters, ${count} active` : "Filters"}
				>
					<SlidersHorizontalIcon className="hidden sm:block" />
					Filters
					{count > 0 && <Badge className="size-4 p-0 text-[10px]">{count}</Badge>}
				</Button>
			</PopoverTrigger>
			<PopoverContent align="end" aria-labelledby={`${id}-title`} className="w-72 max-w-[calc(100vw-2rem)]">
				<h2 id={`${id}-title`} className="text-sm font-medium">
					Filter activity
				</h2>
				<div className="grid gap-2">
					<Label htmlFor={`${id}-source`}>Source</Label>
					<Select
						value={filters.kind}
						onValueChange={(kind) => {
							if (kind === "all" || kind === "chat" || kind === "swarm") updateFilters({ kind, source: "all" });
						}}
					>
						<SelectTrigger id={`${id}-source`} className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectGroup>
								<SelectItem value="all">All activity</SelectItem>
								<SelectItem value="chat">Direct chats</SelectItem>
								<SelectItem value="swarm">Swarm boards</SelectItem>
							</SelectGroup>
						</SelectContent>
					</Select>
				</div>
				<div className="grid gap-2">
					<Label htmlFor={`${id}-agent`}>Agent</Label>
					<Select value={filters.agent} onValueChange={(agent) => updateFilters({ agent })}>
						<SelectTrigger id={`${id}-agent`} className="w-full">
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
				</div>
				<Button
					variant="ghost"
					size="sm"
					disabled={!count}
					onClick={() => updateFilters({ kind: "all", agent: "all", source: "all" })}
				>
					Reset filters
				</Button>
			</PopoverContent>
		</Popover>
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
