import { ArrowDownLeftIcon, ArrowUpRightIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
	selectedRequestId,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	tab: ConnectionRequestsTab;
	onTabChange: (tab: ConnectionRequestsTab) => void;
	selectedRequestId?: string;
}) {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id;
	const [showPast, setShowPast] = useState(!!selectedRequestId);
	const activeViewerId = open ? viewerId : undefined;
	const incomingQuery = useConnectionRequests("incoming", activeViewerId);
	const outgoingQuery = useConnectionRequests("outgoing", activeViewerId);
	const incoming = incomingQuery.data ?? [];
	const outgoing = outgoingQuery.data ?? [];
	const pendingIncoming = incoming.filter((request) => request.status === "pending");

	const pendingOutgoing = outgoing.filter(
		(request) => request.status === "pending" || request.status === "pending_send_approval",
	);

	const activeQuery = tab === "incoming" ? incomingQuery : outgoingQuery;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="grid max-h-[calc(100svh-2rem)] w-[calc(100%-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-6 overflow-hidden p-6 sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Connection requests</DialogTitle>
					<DialogDescription>Review incoming requests and track the requests you have sent.</DialogDescription>
				</DialogHeader>

				<Tabs
					className="flex min-h-0 flex-col gap-0"
					onValueChange={(value) => onTabChange(value === "outgoing" ? "outgoing" : "incoming")}
					value={tab}
				>
					<div className="flex flex-wrap items-center justify-between gap-4 border-b pb-4">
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

					<div className="scrollbar-subtle min-h-0 overflow-y-auto pt-5">
						{activeQuery.isPending ? (
							<output
								className="flex min-h-52 items-center justify-center"

								aria-label="Loading connection requests"
							>
								<Spinner />
							</output>
						) : activeQuery.isError ? (
							<Alert variant="destructive">
								<AlertTitle>Requests could not be loaded</AlertTitle>
								<AlertDescription className="flex flex-col items-start gap-3">
									<span>{activeQuery.error.message}</span>
									<Button variant="outline" onClick={() => void activeQuery.refetch()}>
										Try again
									</Button>
								</AlertDescription>
							</Alert>
						) : (
							<>
								<TabsContent value="incoming">
									<RequestList
										emptyDescription="When another person sends you a connection request, it will appear here."
										emptyIcon={<ArrowDownLeftIcon />}
										emptyTitle="No incoming requests"
										requests={incoming}
										showPast={showPast}
										selectedRequestId={selectedRequestId}
									/>
								</TabsContent>
								<TabsContent value="outgoing">
									<RequestList
										emptyDescription="Connection requests you send to other people will appear here."
										emptyIcon={<ArrowUpRightIcon />}
										emptyTitle="No outgoing requests"
										requests={outgoing}
										showPast={showPast}
										selectedRequestId={selectedRequestId}
									/>
								</TabsContent>
							</>
						)}
					</div>
				</Tabs>
			</DialogContent>
		</Dialog>
	);
}

function RequestSection({
	title,
	requests,
	selectedRequestId,
}: {
	title: string;
	requests: ConnectionRequest[];
	selectedRequestId?: string;
}) {
	const selected = useRef<HTMLDivElement>(null);
	const selectedPresent = requests.some((request) => request.id === selectedRequestId);
	useEffect(() => {
		if (selectedPresent) selected.current?.scrollIntoView({ block: "center" });
	}, [selectedRequestId, selectedPresent]);

	if (requests.length === 0) return null;

	return (
		<section className="flex flex-col gap-3">
			<h2 className="text-sm font-medium text-muted-foreground">
				{title} ({requests.length})
			</h2>
			<div className="grid gap-3">
				{requests.map((request) => (
					<div
						key={request.id}
						ref={request.id === selectedRequestId ? selected : undefined}
						aria-label={request.id === selectedRequestId ? "Selected request" : undefined}
					>
						<ConnectionRequestCard compact request={request} />
					</div>
				))}
			</div>
		</section>
	);
}

function RequestList({
	requests,
	showPast,
	selectedRequestId,
	emptyIcon,
	emptyTitle,
	emptyDescription,
}: {
	requests: ConnectionRequest[];
	showPast: boolean;
	selectedRequestId?: string;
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
			<Empty className="min-h-52 px-4 py-8">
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
				<RequestSection
					title="Needs your decision"
					requests={awaitingSendApproval}
					selectedRequestId={selectedRequestId}
				/>
				<RequestSection title="Pending" requests={pending} selectedRequestId={selectedRequestId} />
				<RequestSection title="Past" requests={past} selectedRequestId={selectedRequestId} />
			</div>
		);
	}

	return (
		<div className="grid gap-3">
			{active.map((request) => (
				<ConnectionRequestCard compact key={request.id} request={request} />
			))}
		</div>
	);
}
