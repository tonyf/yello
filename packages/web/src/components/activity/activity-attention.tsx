import { Link } from "@tanstack/react-router";
import { BellIcon, CheckIcon, ChevronRightIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import type { ActivityData } from "@/lib/activity";

type Attention = ActivityData["attention"];

function AttentionList({ attention }: { attention: Attention }) {
	if (!attention.requests.length) {
		return (
			<p className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
				<CheckIcon className="size-4 text-chart-2" />
				No pending requests
			</p>
		);
	}

	return (
		<>
			<ul className="divide-y" aria-label="Sharing requests">
				{attention.requests.map((request) => (
					<li key={request.id}>
						<Link
							to="/dashboard/chats"
							search={{ chat: request.chatId }}
							className="flex items-center justify-between gap-3 rounded-lg py-3 text-sm hover:text-highlight focus-visible:outline-2 focus-visible:outline-ring"
						>
							<span className="min-w-0">
								<span className="block truncate font-medium">{request.agentName}</span>
								<span className="block text-xs text-muted-foreground">
									Share {request.category.replaceAll("_", " ").toLowerCase()}
								</span>
							</span>
							<ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
						</Link>
					</li>
				))}
			</ul>
			{attention.hasMore && (
				<Link
					to="/dashboard/chats"
					className="mt-2 block text-sm text-highlight underline-offset-4 hover:underline"
				>
					View all requests
				</Link>
			)}
		</>
	);
}

export function ActivityAttention({ attention }: { attention: Attention }) {
	return (
		<section aria-labelledby="activity-attention" className="hidden min-w-0 rounded-2xl border bg-card p-4 xl:block">
			<h2 id="activity-attention" className="mb-2 text-sm font-medium">
				Needs your attention
			</h2>
			<AttentionList attention={attention} />
		</section>
	);
}

export function ActivityNotifications({ attention }: { attention: Attention }) {
	const count = attention.requests.length;

	return (
		<div className="xl:hidden">
			<Sheet>
				<SheetTrigger asChild>
					<Button
						variant="outline"
						size="icon"
						className="relative size-10"
						aria-label={
							count ? `Notifications, ${count}${attention.hasMore ? "+" : ""} pending requests` : "Notifications"
						}
					>
						<BellIcon />
						{count > 0 && (
							<Badge className="absolute -top-1 -right-1 h-4 min-w-4 px-1 text-[10px]">
								{count}
								{attention.hasMore ? "+" : ""}
							</Badge>
						)}
					</Button>
				</SheetTrigger>
				<SheetContent side="bottom" className="max-h-[85dvh] rounded-t-3xl">
					<SheetHeader>
						<SheetTitle>Notifications</SheetTitle>
						<SheetDescription className="sr-only">Sharing requests for your agents</SheetDescription>
					</SheetHeader>
					<div className="min-h-0 overflow-y-auto px-6 pb-6">
						<AttentionList attention={attention} />
					</div>
				</SheetContent>
			</Sheet>
		</div>
	);
}
