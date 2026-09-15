import { ActivityIcon, CircleAlertIcon, SearchIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { ActivityNotifications } from "@/components/activity/activity-attention";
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
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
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
	window: ActivityWindow;
	onWindow: (window: ActivityWindow) => void;
};

const ACTIVITY_PAGE_SIZE = 25;

export function ActivityView(props: ActivityViewProps) {
	const [filtersOpen, setFiltersOpen] = useState(false);

	return <ActivityViewState key={props.window} {...props} filtersOpen={filtersOpen} onFiltersOpen={setFiltersOpen} />;
}

function ActivityViewState(
	props: ActivityViewProps & { filtersOpen: boolean; onFiltersOpen: (open: boolean) => void },
) {
	const { data } = props;
	const model = useActivityModel(data);

	return (
		<TooltipProvider>
			<div className="workspace-page flex min-w-0 flex-1 flex-col gap-3 lg:gap-5">
				<ActivityHeader attention={data?.attention}>
					<ActivityMobileFilters
						model={data ? model : undefined}
						window={props.window}
						onWindow={props.onWindow}
						open={props.filtersOpen}
						onOpenChange={props.onFiltersOpen}
					/>
				</ActivityHeader>
				{props.isError && (
					<Alert variant="destructive">
						<CircleAlertIcon />
						<AlertTitle>Activity is unavailable</AlertTitle>
						<AlertDescription>
							{data
								? "Showing the latest available activity. Updates will retry automatically."
								: "Updates will retry automatically."}
						</AlertDescription>
					</Alert>
				)}
				{!data && <ActivityPeriod window={props.window} onWindow={props.onWindow} />}
				{props.isPending && <ActivityLoading />}
				{data && <ActivityContent model={model} data={data} window={props.window} onWindow={props.onWindow} />}
			</div>
		</TooltipProvider>
	);
}

function ActivityHeader({
	attention,
	children,
}: {
	attention: ActivityData["attention"] | undefined;
	children: ReactNode;
}) {
	return (
		<header>
			<div className="flex items-center justify-between gap-3">
				<h1 className="display text-2xl">Activity</h1>
				<div className="flex items-center gap-2">
					{children}
					{attention && <ActivityNotifications attention={attention} />}
				</div>
			</div>
			<p className="mt-1 text-sm text-muted-foreground">
				<span className="lg:hidden">Conversations across your agents.</span>
				<span className="hidden lg:inline">Follow your agents’ conversations and shared swarm boards.</span>
			</p>
		</header>
	);
}

function useActivityModel(data: ActivityData | undefined) {
	const [filters, setFilters] = useState<ActivityFilters>(EMPTY_ACTIVITY_FILTERS);
	const [messageLimit, setMessageLimit] = useState(ACTIVITY_PAGE_SIZE);
	const [selectedBucket, setSelectedBucket] = useState<ActivityBucket | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const previewTrigger = useRef<HTMLButtonElement | null>(null);
	const entries = data?.entries ?? [];
	const participants = activityParticipants(entries);
	const filtered = filterActivity(entries, filters);

	const inInterval = selectedBucket
		? filtered.filter((entry) => {
				const at = Date.parse(entry.occurredAt);

				return at >= selectedBucket.from && at < selectedBucket.to;
			})
		: filtered;

	const visibleEntries = inInterval.slice(0, messageLimit);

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
		setMessageLimit(ACTIVITY_PAGE_SIZE);
	};

	const resetFilters = () => {
		setFilters(EMPTY_ACTIVITY_FILTERS);
		setSelectedBucket(null);
		setMessageLimit(ACTIVITY_PAGE_SIZE);
	};

	const selectBucket = (bucket: ActivityBucket | null) => {
		setSelectedBucket(bucket);
		setMessageLimit(ACTIVITY_PAGE_SIZE);
	};

	const loadMore = () => setMessageLimit((current) => Math.min(current + ACTIVITY_PAGE_SIZE, inInterval.length));

	const selectMessage = (id: string, trigger: HTMLButtonElement) => {
		previewTrigger.current = trigger;
		setSelectedId(id);
	};

	const restoreMessageFocus = () => previewTrigger.current?.focus();

	return {
		entries,
		participants,
		filtered,
		inInterval,
		visibleEntries,
		loadMore,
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
		selectMessage,
		restoreMessageFocus,
	};
}

type ActivityModel = ReturnType<typeof useActivityModel>;

function ActivityContent({
	model,
	data,
	window,
	onWindow,
}: {
	model: ActivityModel;
	data: ActivityData;
	window: ActivityWindow;
	onWindow: (window: ActivityWindow) => void;
}) {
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
				onReturnFocus={model.restoreMessageFocus}
			/>
		</>
	);
}

function ActivityPeriod({ window, onWindow }: { window: ActivityWindow; onWindow: (window: ActivityWindow) => void }) {
	const changeWindow = (value: string) => {
		if (value === "1h" || value === "24h" || value === "7d") onWindow(value);
	};

	return (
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
	);
}

function ActivityMobileFilters({
	model,
	window,
	onWindow,
	open,
	onOpenChange,
}: {
	model: ActivityModel | undefined;
	window: ActivityWindow;
	onWindow: (window: ActivityWindow) => void;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const id = useId();

	const count = model
		? Number(model.filters.kind !== "all") +
			Number(model.filters.agent !== "all") +
			Number(model.filters.source !== "all") +
			Number(model.filters.search !== "") +
			Number(!!model.selectedBucket)
		: 0;

	return (
		<div className="lg:hidden">
			<Sheet open={open} onOpenChange={onOpenChange}>
				<SheetTrigger asChild>
					<Button
						variant="outline"
						size="icon"
						className="relative size-10"
						aria-label={count ? `Activity filters, ${count} active` : "Activity filters"}
					>
						<SlidersHorizontalIcon />
						{count > 0 && (
							<Badge className="absolute -top-1 -right-1 h-4 min-w-4 px-1 text-[10px]">{count}</Badge>
						)}
					</Button>
				</SheetTrigger>
				<SheetContent side="bottom" className="max-h-[85dvh] rounded-t-3xl">
					<SheetHeader>
						<SheetTitle>Filters</SheetTitle>
						<SheetDescription className="sr-only">
							Filter activity by time, text, source, and agent
						</SheetDescription>
					</SheetHeader>
					<div className="grid min-h-0 gap-4 overflow-y-auto px-6 pb-6">
						<div className="grid gap-2">
							<Label htmlFor={`${id}-period`}>Time period</Label>
							<Select
								value={window}
								onValueChange={(value) => {
									if (value === "1h" || value === "24h" || value === "7d") onWindow(value);
								}}
							>
								<SelectTrigger id={`${id}-period`} className="w-full data-[size=default]:h-10">
									<SelectValue />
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
						{model && (
							<>
								<div className="grid gap-2">
									<Label htmlFor={`${id}-search`}>Search</Label>
									<InputGroup className="h-10">
										<InputGroupAddon>
											<SearchIcon />
										</InputGroupAddon>
										<InputGroupInput
											id={`${id}-search`}
											type="search"
											placeholder="Search activity"
											value={model.filters.search}
											onChange={(event) => model.updateFilters({ search: event.target.value })}
										/>
									</InputGroup>
								</div>
								<ActivityFilterFields model={model} />
								<Button variant="ghost" disabled={!model.hasFilters} onClick={model.resetFilters}>
									Reset filters
								</Button>
							</>
						)}
					</div>
				</SheetContent>
			</Sheet>
		</div>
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
			<div className="hidden min-w-0 items-center gap-2 lg:flex">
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
	const { filters, updateFilters } = model;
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
				<ActivityFilterFields model={model} />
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

function ActivityFilterFields({ model }: { model: ActivityModel }) {
	const { filters, updateFilters, participants } = model;
	const id = useId();

	return (
		<>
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
	const { inInterval, visibleEntries, loadMore, hasFilters, resetFilters, selectMessage } = model;
	const hasMore = visibleEntries.length < inInterval.length;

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
					<Badge variant="secondary">
						{visibleEntries.length.toLocaleString()}
						{hasMore && ` / ${inInterval.length.toLocaleString()}`}
					</Badge>
				</div>
				{hasFilters && (
					<Button variant="ghost" size="sm" onClick={resetFilters}>
						Clear filters <XIcon />
					</Button>
				)}
			</div>
			{inInterval.length ? (
				<>
					<ActivityFeed entries={visibleEntries} onSelect={selectMessage} />
					{hasMore && (
						<div className="flex justify-center p-3">
							<Button variant="outline" size="sm" onClick={loadMore}>
								Load more
							</Button>
						</div>
					)}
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
