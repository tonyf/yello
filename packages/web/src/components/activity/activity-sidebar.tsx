import { Link } from "@tanstack/react-router";
import {
	ArrowUpRightIcon,
	CheckIcon,
	ChevronDownIcon,
	MessageSquareIcon,
	ShieldCheckIcon,
	WorkflowIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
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
		<aside className="order-1 grid min-w-0 items-start gap-3 lg:grid-cols-2 xl:col-start-2 xl:row-start-1 xl:row-span-2 xl:flex xl:flex-col xl:items-stretch xl:gap-4">
			<section aria-labelledby="activity-attention" className="min-w-0 rounded-2xl border bg-card p-4">
				<div className="flex items-center gap-2">
					<ShieldCheckIcon className="size-4 text-muted-foreground" />
					<h2 id="activity-attention" className="text-sm font-medium">
						Needs your attention
					</h2>
					{attention.requests.length > 0 && (
						<Badge className="ml-auto">
							{attention.requests.length}
							{attention.hasMore ? "+" : ""}
						</Badge>
					)}
				</div>
				{attention.requests.length ? (
					<Collapsible>
						<p className="mt-2 text-xs leading-relaxed text-muted-foreground">
							Pending sharing requests · All time periods
						</p>
						<CollapsibleContent forceMount className="data-[state=closed]:hidden xl:data-[state=closed]:block">
							<ul className="mt-3 max-h-52 divide-y overflow-y-auto">
								{attention.requests.map((request) => (
									<li key={request.id}>
										<Link
											to="/dashboard/chats"
											search={{ chat: request.chatId }}
											className="group flex items-center justify-between gap-2 rounded-lg py-3 text-sm hover:text-highlight focus-visible:outline-2 focus-visible:outline-ring"
										>
											<span className="min-w-0">
												<span className="block truncate font-medium">{request.agentName}</span>
												<span className="block text-xs text-muted-foreground">
													Share {request.category.replaceAll("_", " ").toLowerCase()}
												</span>
											</span>
											<ArrowUpRightIcon className="size-4 shrink-0 text-muted-foreground" />
										</Link>
									</li>
								))}
							</ul>
						</CollapsibleContent>
						<div className="mt-3 flex items-center gap-2">
							<Button asChild variant="outline" size="sm" className="h-10 flex-1 xl:h-8">
								<Link to="/dashboard/chats">
									Review in Chats <ArrowUpRightIcon />
								</Link>
							</Button>
							<CollapsibleTrigger asChild>
								<Button variant="ghost" size="sm" className="group h-10 xl:hidden">
									Details <ChevronDownIcon className="group-data-[state=open]:rotate-180" />
								</Button>
							</CollapsibleTrigger>
						</div>
					</Collapsible>
				) : (
					<div className="mt-4 flex items-start gap-2 text-sm">
						<CheckIcon className="mt-0.5 size-4 shrink-0 text-chart-2" />
						<div>
							<p>No pending sharing requests</p>
							<p className="mt-1 text-xs leading-relaxed text-muted-foreground">
								Decisions for your agents will appear here.
							</p>
						</div>
					</div>
				)}
			</section>
			<section aria-labelledby="activity-conversations" className="min-w-0 rounded-2xl border bg-card p-4">
				<h2 id="activity-conversations" className="text-sm font-medium">
					Busiest conversations
				</h2>
				<p className="mt-1 text-xs text-muted-foreground">Messages in this view</p>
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
