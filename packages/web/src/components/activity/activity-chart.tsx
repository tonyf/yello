import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { activityTime, type ActivityBucket, type ActivityWindow } from "@/lib/activity";
import { cn } from "@/lib/utils";

export function ActivityChart({
	buckets,
	range,
	window,
	selected,
	onSelect,
}: {
	buckets: ActivityBucket[];
	range: { from: string; to: string };
	window: ActivityWindow;
	selected: ActivityBucket | null;
	onSelect: (bucket: ActivityBucket | null) => void;
}) {
	const [focused, setFocused] = useState(0);
	const maximum = Math.max(1, ...buckets.map((bucket) => bucket.chat + bucket.swarm));
	const interval = { "1h": "5-minute", "24h": "30-minute", "7d": "6-hour" }[window];

	return (
		<section
			aria-label="Message activity over time"
			className="order-0 min-w-0 rounded-2xl border bg-card px-3 pt-4 pb-3 lg:px-5"
		>
			<div className="mb-4 flex flex-wrap items-center justify-between gap-2 lg:mb-5">
				<div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
					<h2 className="text-sm font-medium">Message activity</h2>
					<span className="text-xs text-muted-foreground">{interval} intervals</span>
				</div>
				<div className="flex items-center gap-4 text-xs text-muted-foreground">
					<span className="flex items-center gap-1.5">
						<span className="size-2 rounded-xs bg-chart-1" />
						Direct chats
					</span>
					<span className="flex items-center gap-1.5">
						<span className="size-2 rounded-xs bg-chart-2" />
						Swarm boards
					</span>
				</div>
			</div>
			<div className="flex gap-2 lg:gap-3">
				<div
					aria-hidden="true"
					className="flex h-24 w-7 shrink-0 flex-col justify-between text-right font-mono text-[10px] text-muted-foreground"
				>
					<span>{maximum}</span>
					<span>{Math.round(maximum / 2)}</span>
					<span>0</span>
				</div>
				<div className="relative min-w-0 flex-1">
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 top-0 h-24 border-y border-border/60"
					>
						<div className="absolute inset-x-0 top-1/2 border-t border-dashed border-border/60" />
					</div>
					<div className="relative flex h-24 items-end gap-0.5 lg:gap-1">
						{buckets.map((bucket, index) => {
							const active = selected?.from === bucket.from;
							const label = `${activityTime(bucket.from, window === "7d")} – ${activityTime(bucket.to)}: ${bucket.chat} direct messages, ${bucket.swarm} swarm posts`;

							return (
								<Tooltip key={bucket.from}>
									<TooltipTrigger asChild>
										<button
											type="button"
											aria-label={label}
											aria-pressed={active}
											tabIndex={focused === index ? 0 : -1}
											onFocus={() => setFocused(index)}
											onKeyDown={(event) => {
												const movement =
													event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;

												if (!movement && event.key !== "Home" && event.key !== "End") return;
												event.preventDefault();

												const next =
													event.key === "Home"
														? 0
														: event.key === "End"
															? buckets.length - 1
															: (focused + movement + buckets.length) % buckets.length;

												setFocused(next);
												event.currentTarget.parentElement?.querySelectorAll("button")[next]?.focus();
											}}
											onClick={() => onSelect(active ? null : bucket)}
											className={cn(
												"group flex h-full min-w-0 flex-1 flex-col justify-end rounded-t-xs outline-offset-2 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring",
												selected && !active && "opacity-35",
												active && "bg-muted",
											)}
										>
											<span
												className="w-full rounded-t-xs bg-chart-2 group-hover:brightness-110"
												style={{ height: `${(bucket.swarm / maximum) * 100}%` }}
											/>
											<span
												className="w-full bg-chart-1 group-hover:brightness-110"
												style={{ height: `${(bucket.chat / maximum) * 100}%` }}
											/>
											{bucket.chat + bucket.swarm === 0 && <span className="h-px w-full bg-border" />}
										</button>
									</TooltipTrigger>
									<TooltipContent>{label}</TooltipContent>
								</Tooltip>
							);
						})}
					</div>
					<div
						aria-hidden="true"
						className="mt-2 flex justify-between font-mono text-[10px] text-muted-foreground"
					>
						<span>{activityTime(range.from, true)}</span>
						<span>{activityTime(range.to, true)}</span>
					</div>
				</div>
			</div>
			<div className="mt-3 hidden min-h-7 items-center justify-between gap-2 text-xs text-muted-foreground lg:flex">
				<span>
					{selected
						? `${activityTime(selected.from, true)} – ${activityTime(selected.to)}`
						: "Select an interval to focus the feed. Use arrow keys to explore."}
				</span>
				{selected && (
					<Button size="sm" variant="ghost" onClick={() => onSelect(null)}>
						Clear interval
					</Button>
				)}
			</div>
			<ActivityIntervalSelect buckets={buckets} selected={selected} onSelect={onSelect} />
		</section>
	);
}

function ActivityIntervalSelect({
	buckets,
	selected,
	onSelect,
}: {
	buckets: ActivityBucket[];
	selected: ActivityBucket | null;
	onSelect: (bucket: ActivityBucket | null) => void;
}) {
	return (
		<div className="mt-2 lg:hidden">
			<Select
				value={selected ? String(selected.from) : "all"}
				onValueChange={(value) => onSelect(buckets.find((bucket) => String(bucket.from) === value) ?? null)}
			>
				<SelectTrigger aria-label="Filter time interval" className="w-full data-[size=default]:h-10">
					<SelectValue placeholder="All intervals" />
				</SelectTrigger>
				<SelectContent>
					<SelectGroup>
						<SelectItem value="all">All intervals</SelectItem>
						{buckets.map((bucket) => (
							<SelectItem key={bucket.from} value={String(bucket.from)}>
								{activityTime(bucket.from, true)} · {bucket.chat + bucket.swarm} messages
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
		</div>
	);
}
