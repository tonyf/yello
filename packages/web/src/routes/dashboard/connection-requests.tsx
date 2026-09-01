import { createFileRoute } from "@tanstack/react-router";
import { ArrowDownLeftIcon, ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";
import type { ConnectionRequest } from "@/components/agents/types";
import { ConnectionRequestCard } from "@/components/connections/connection-request-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { authClient } from "@/lib/auth-client";
import { useConnectionRequests } from "@/lib/queries";

export { ConnectionRequestCard };

export const Route = createFileRoute("/dashboard/connection-requests")({
	component: ConnectionRequestsPage,
	validateSearch: (search: Record<string, unknown>): { tab?: "incoming" | "outgoing" } =>
		search.tab === "incoming" || search.tab === "outgoing" ? { tab: search.tab } : {},
});

function ConnectionRequestsPage() {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id;
	const { tab = "incoming" } = Route.useSearch();
	const navigate = Route.useNavigate();
	const [showPast, setShowPast] = useState(false);

	const incomingQuery = useConnectionRequests("incoming", viewerId);
	const outgoingQuery = useConnectionRequests("outgoing", viewerId);
	const incoming = incomingQuery.data ?? [];
	const outgoing = outgoingQuery.data ?? [];
	const loading = incomingQuery.isPending || outgoingQuery.isPending;

	if (loading) {
		return (
			<div className="flex flex-1 items-center justify-center" role="status">
				<Spinner className="size-6 text-muted-foreground" />
			</div>
		);
	}

	if (incomingQuery.isError || outgoingQuery.isError) {
		const error = incomingQuery.error ?? outgoingQuery.error;

		return (
			<div className="flex flex-1 p-4 lg:p-6">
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
			</div>
		);
	}

	const pendingIncoming = incoming.filter((request) => request.status === "pending");
	const pendingOutgoing = outgoing.filter(
		(request) => request.status === "pending" || request.status === "pending_send_approval",
	);

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="display text-2xl">Requests</h1>
				<p className="text-sm text-muted-foreground">
					{pendingIncoming.length} incoming, {pendingOutgoing.length} outgoing pending
				</p>
			</div>

			<Tabs
				value={tab}
				onValueChange={(value) =>
					void navigate({ search: { tab: value === "outgoing" ? "outgoing" : "incoming" }, replace: true })
				}
			>
				<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
					<TabsList>
						<TabsTrigger value="incoming" className="gap-1.5">
							<ArrowDownLeftIcon className="size-3.5" />
							Incoming
							{pendingIncoming.length > 0 && (
								<Badge variant="default" className="ml-1 h-4 min-w-4 px-1 text-[10px]">
									{pendingIncoming.length}
								</Badge>
							)}
						</TabsTrigger>

						<TabsTrigger value="outgoing" className="gap-1.5">
							<ArrowUpRightIcon className="size-3.5" />
							Outgoing
							{pendingOutgoing.length > 0 && (
								<Badge variant="secondary" className="ml-1 h-4 min-w-4 px-1 text-[10px]">
									{pendingOutgoing.length}
								</Badge>
							)}
						</TabsTrigger>
					</TabsList>

					<div className="flex items-center gap-2">
						<Switch id="show-past" checked={showPast} onCheckedChange={setShowPast} />
						<Label htmlFor="show-past" className="text-sm cursor-pointer">
							Show Past Requests
						</Label>
					</div>
				</div>

				<TabsContent value="incoming">
					<RequestList
						requests={incoming}
						showPast={showPast}
						emptyIcon={<ArrowDownLeftIcon className="size-6 text-muted-foreground" />}
						emptyTitle="No incoming requests"
						emptyDescription="When another person sends you a connection request, it will appear here."
					/>
				</TabsContent>

				<TabsContent value="outgoing">
					<RequestList
						requests={outgoing}
						showPast={showPast}
						emptyIcon={<ArrowUpRightIcon className="size-6 text-muted-foreground" />}
						emptyTitle="No outgoing requests"
						emptyDescription="Connection requests you send to other people will appear here."
					/>
				</TabsContent>
			</Tabs>
		</div>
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
			<Empty className="min-h-7 border">
				<EmptyHeader>
					<EmptyMedia variant="icon">{emptyIcon}</EmptyMedia>
					<EmptyTitle>{noPendingButHasPast ? "No pending requests" : emptyTitle}</EmptyTitle>
					<EmptyDescription>
						{noPendingButHasPast
							? `${past.length} past request${past.length !== 1 ? "s" : ""} hidden. Toggle "Show past requests" to view them.`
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
