import { ArrowDownLeftIcon, ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";
import type { ConnectionRequest } from "@/components/agents/types";
import { ConnectionRequestCard } from "@/components/connections/connection-request-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { authClient } from "@/lib/auth-client";
import { useConnectionRequests } from "@/lib/queries";

export type ConnectionRequestsTab = "incoming" | "outgoing";

export function ConnectionRequestsDialog({
	open,
	onOpenChange,
	tab,
	onTabChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	tab: ConnectionRequestsTab;
	onTabChange: (tab: ConnectionRequestsTab) => void;
}) {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id;
	const [showPast, setShowPast] = useState(false);
	const activeViewerId = open ? viewerId : undefined;
	const incomingQuery = useConnectionRequests("incoming", activeViewerId);
	const outgoingQuery = useConnectionRequests("outgoing", activeViewerId);
	const incoming = incomingQuery.data ?? [];
	const outgoing = outgoingQuery.data ?? [];
	const pendingIncoming = incoming.filter((request) => request.status === "pending");
	const pendingOutgoing = outgoing.filter(
		(request) => request.status === "pending" || request.status === "pending_send_approval",
	);
	const loading = incomingQuery.isPending || outgoingQuery.isPending;
	const error = incomingQuery.error ?? outgoingQuery.error;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="grid max-h-[calc(100svh-2rem)] grid-rows-[auto_minmax(0,1fr)] sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>Connection requests</DialogTitle>
					<DialogDescription>Review incoming requests and track the requests you have sent.</DialogDescription>
				</DialogHeader>

				{loading ? (
					<div className="flex min-h-72 items-center justify-center" role="status">
						<Spinner className="size-6 text-muted-foreground" />
					</div>
				) : error ? (
					<Alert variant="destructive">
						<AlertTitle>Requests could not be loaded</AlertTitle>
						<AlertDescription className="flex flex-col items-start gap-3">
							<span>{error instanceof Error ? error.message : "Please try again."}</span>
							<Button
								onClick={() => void Promise.all([incomingQuery.refetch(), outgoingQuery.refetch()])}
								size="sm"
								variant="outline"
							>
								Try again
							</Button>
						</AlertDescription>
					</Alert>
				) : (
					<Tabs
						className="flex min-h-0 flex-col"
						onValueChange={(value) => onTabChange(value === "outgoing" ? "outgoing" : "incoming")}
						value={tab}
					>
						<div className="flex flex-col gap-3 border-b pb-3 sm:flex-row sm:items-center sm:justify-between">
							<TabsList>
								<TabsTrigger value="incoming">
									<ArrowDownLeftIcon />
									Incoming
									{pendingIncoming.length > 0 ? <Badge>{pendingIncoming.length}</Badge> : null}
								</TabsTrigger>
								<TabsTrigger value="outgoing">
									<ArrowUpRightIcon />
									Outgoing
									{pendingOutgoing.length > 0 ? (
										<Badge variant="secondary">{pendingOutgoing.length}</Badge>
									) : null}
								</TabsTrigger>
							</TabsList>
							<div className="flex items-center gap-2">
								<Switch checked={showPast} id="requests-show-past" onCheckedChange={setShowPast} />
								<Label className="cursor-pointer text-sm" htmlFor="requests-show-past">
									Show past requests
								</Label>
							</div>
						</div>

						<div className="min-h-0 overflow-y-auto pt-4">
							<TabsContent value="incoming">
								<RequestList
									emptyDescription="When another person sends you a connection request, it will appear here."
									emptyIcon={<ArrowDownLeftIcon />}
									emptyTitle="No incoming requests"
									requests={incoming}
									showPast={showPast}
								/>
							</TabsContent>
							<TabsContent value="outgoing">
								<RequestList
									emptyDescription="Connection requests you send to other people will appear here."
									emptyIcon={<ArrowUpRightIcon />}
									emptyTitle="No outgoing requests"
									requests={outgoing}
									showPast={showPast}
								/>
							</TabsContent>
						</div>
					</Tabs>
				)}
			</DialogContent>
		</Dialog>
	);
}

function RequestSection({ title, requests }: { title: string; requests: ConnectionRequest[] }) {
	if (requests.length === 0) return null;

	return (
		<section className="flex flex-col gap-3">
			<h2 className="text-sm font-medium text-muted-foreground">
				{title} ({requests.length})
			</h2>
			<div className="grid gap-3">
				{requests.map((request) => (
					<ConnectionRequestCard key={request.id} request={request} />
				))}
			</div>
		</section>
	);
}

function RequestList({
	requests,
	showPast,
	emptyIcon,
	emptyTitle,
	emptyDescription,
}: {
	requests: ConnectionRequest[];
	showPast: boolean;
	emptyIcon: React.ReactNode;
	emptyTitle: string;
	emptyDescription: string;
}) {
	const pending = requests.filter((request) => request.status === "pending");
	const awaitingSendApproval = requests.filter((request) => request.status === "pending_send_approval");
	const active = [...awaitingSendApproval, ...pending];
	const past = requests.filter(
		(request) => request.status !== "pending" && request.status !== "pending_send_approval",
	);
	const visible = showPast ? requests : active;

	if (visible.length === 0) {
		const noPendingButHasPast = !showPast && active.length === 0 && past.length > 0;

		return (
			<Empty className="min-h-72 border">
				<EmptyHeader>
					<EmptyMedia variant="icon">{emptyIcon}</EmptyMedia>
					<EmptyTitle>{noPendingButHasPast ? "No pending requests" : emptyTitle}</EmptyTitle>
					<EmptyDescription>
						{noPendingButHasPast
							? `${past.length} past request${past.length !== 1 ? "s" : ""} hidden. Turn on "Show past requests" to view them.`
							: emptyDescription}
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}

	if (showPast) {
		return (
			<div className="flex flex-col gap-6">
				<RequestSection title="Pending" requests={pending} />
				<RequestSection title="Awaiting send approval" requests={awaitingSendApproval} />
				<RequestSection title="Past" requests={past} />
			</div>
		);
	}

	return (
		<div className="grid gap-3">
			{active.map((request) => (
				<ConnectionRequestCard key={request.id} request={request} />
			))}
		</div>
	);
}
