import { MessageSquareIcon, WorkflowIcon } from "lucide-react";
import { ActivityAttention } from "@/components/activity/activity-attention";
import { activitySources, type ActivityData, type ActivityEntry } from "@/lib/activity";
import { cn } from "@/lib/utils";

export function ActivitySidebar({
	attention,
	entries,
	selectedSource,
	onSource,
}: {
	attention: ActivityData["attention"];
	entries: ActivityEntry[];
	selectedSource: string;
	onSource: (id: string) => void;
}) {
	const sources = activitySources(entries).slice(0, 5);
	const maximum = Math.max(1, ...sources.map((source) => source.count));

	return (
		<aside className="order-1 grid min-w-0 items-start gap-3 xl:col-start-2 xl:row-start-1 xl:row-span-2 xl:flex xl:flex-col xl:items-stretch xl:gap-4">
			<ActivityAttention attention={attention} />
			<section aria-labelledby="activity-conversations" className="min-w-0 rounded-2xl border bg-card p-4">
				<h2 id="activity-conversations" className="text-sm font-medium">
					Busiest conversations
				</h2>
				{sources.length ? (
					<ul className="mt-2 flex flex-col xl:mt-4 xl:gap-4">
						{sources.map(({ source, count }) => (
							<li key={source.id}>
								<button
									type="button"
									onClick={() => onSource(selectedSource === source.id ? "all" : source.id)}
									aria-label={`Filter conversation: ${source.name}`}
									aria-pressed={selectedSource === source.id}
									className={cn(
										"block min-h-11 w-full rounded-md py-2 text-left outline-offset-4 hover:text-highlight focus-visible:outline-2 focus-visible:outline-ring xl:min-h-0 xl:py-0",
										selectedSource === source.id && "text-highlight",
									)}
								>
									<span className="flex items-center justify-between gap-2 text-xs">
										<span className="flex min-w-0 items-center gap-2">
											{source.kind === "chat" ? (
												<MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
											) : (
												<WorkflowIcon className="size-3.5 shrink-0 text-chart-2" />
											)}
											<span className="truncate" title={source.name}>
												{source.name}
											</span>
										</span>
										<span className="font-mono text-muted-foreground">{count.toLocaleString()}</span>
									</span>
									<span className="mt-2 block h-1 w-full overflow-hidden rounded-full bg-muted">
										<span
											className={cn(
												"block h-full rounded-full",
												source.kind === "chat" ? "bg-chart-1" : "bg-chart-2",
											)}
											style={{ width: `${(count / maximum) * 100}%` }}
										/>
									</span>
								</button>
							</li>
						))}
					</ul>
				) : (
					<p className="mt-4 text-xs text-muted-foreground">Conversations appear when messages arrive.</p>
				)}
			</section>
		</aside>
	);
}
