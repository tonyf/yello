import { Link } from "@tanstack/react-router";
import { formatDistanceToNowStrict } from "date-fns";
import { ArrowDownLeftIcon, ArrowUpRightIcon, BotIcon, CheckIcon, Clock3Icon, XIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { AgentHandle } from "@/components/agents/agent-handle";
import { ConnectionRequestCard } from "@/components/connections/connection-request-card";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import type { Connection, ConnectionRequest } from "@/lib/api-types";
import { authClient } from "@/lib/auth-client";
import { useProfile } from "@/lib/queries";
import { cn } from "@/lib/utils";

export type FriendRequest = {
	id: string;
	direction: "incoming" | "outgoing";
	status: ConnectionRequest["status"];
	createdAt: string;
	acceptedAt?: string;
	occurredAt?: string;
	reason: string | null;
	peer: Pick<Connection["peer"], "id" | "name" | "username" | "image">;
	request?: ConnectionRequest;
};

function requestPeer(request: ConnectionRequest) {
	return request.direction === "incoming" ? request.fromUser : request.toUser;
}

export function connectionCards(connections: Connection[], requests: ConnectionRequest[]): FriendRequest[] {
	const connected = new Set(
		connections.flatMap((connection) => (connection.connectionId ? [connection.peer.id] : [])),
	);

	const cards: FriendRequest[] = connections.flatMap((connection) =>
		connection.connectionId
			? [
					{
						id: `person-${connection.peer.id}`,
						direction: "outgoing",
						status: "accepted",
						createdAt: connection.createdAt,
						acceptedAt: connection.createdAt,
						reason: null,
						peer: connection.peer,
					},
				]
			: [],
	);

	for (const request of requests) {
		const peer = requestPeer(request);

		const resolved = request.status === "rejected" || request.status === "send_denied";

		if (request.status === "accepted" || (connected.has(peer.id) && !resolved)) continue;
		cards.push({
			id: request.id,
			direction: request.direction,
			status: request.status,
			createdAt: request.createdAt,
			occurredAt:
				request.acceptedAt ??
				request.rejectedAt ??
				request.sendDeniedAt ??
				request.sendApprovedAt ??
				request.createdAt,
			reason: request.reason,
			peer,
			request,
		});
	}

	return cards;
}

function requestPresentation(request: FriendRequest) {
	if (request.status === "accepted") return { Icon: CheckIcon, label: "Connected" };

	if (request.status === "rejected") return { Icon: XIcon, label: "Request declined" };

	if (request.status === "send_denied") return { Icon: XIcon, label: "Request not sent" };

	if (request.status === "pending_send_approval") return { Icon: Clock3Icon, label: "Request awaiting send approval" };

	return request.direction === "incoming"
		? { Icon: ArrowDownLeftIcon, label: "Friend request received" }
		: { Icon: ArrowUpRightIcon, label: "Friend request sent" };
}

function FriendDestination({ request, ...props }: ComponentProps<"a"> & { request: FriendRequest }) {
	if (request.status === "rejected" || request.status === "send_denied")
		return (
			<Link
				{...props}
				to="/dashboard/connections"
				search={{ modal: "requests", tab: request.direction, history: request.id }}
			/>
		);

	return request.status === "accepted" ? (
		<Link {...props} to="/dashboard/connections" search={{ person: request.peer.id }} />
	) : (
		<Link {...props} to="/dashboard/connections" search={{ request: request.id, tab: request.direction }} />
	);
}

export function FriendRequestCard({ request }: { request: FriendRequest }) {
	const { data: session } = authClient.useSession();

	const profile = useProfile(request.peer.username ?? undefined, {
		viewerId: session?.user.id,
		enabled: !!session?.user.id,
	});

	const accepted = request.status === "accepted";
	const pending = request.status === "pending" || request.status === "pending_send_approval";
	// The profile API filters agents for this viewer. Never use the peer's unfiltered inventory.
	const agents = profile.isError ? [] : (profile.data?.agents ?? []);
	const bio = profile.isError ? null : profile.data?.profile.bio;

	const { Icon: StatusIcon, label } = requestPresentation(request);

	const content = (actions?: ReactNode) => (
		<article className="relative overflow-hidden rounded-4xl bg-card p-4 shadow-md ring-1 ring-foreground/5 transition-colors hover:ring-foreground/20 sm:p-5 dark:ring-foreground/10">
			<FriendDestination
				request={request}
				className="absolute inset-0 cursor-pointer rounded-4xl outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
				aria-label={`View ${accepted ? "contact" : "friend request"}: ${request.peer.name}`}
			>
				<span className="sr-only">Open in Connections</span>
			</FriendDestination>
			<div className="mb-4 flex items-center justify-between gap-3 text-xs">
				<output
					className={cn(
						"inline-flex items-center gap-1.5",
						accepted ? "text-success-foreground" : "text-muted-foreground",
					)}
				>
					<StatusIcon className="size-3.5" />
					{label}
				</output>
				<time
					dateTime={request.occurredAt ?? request.acceptedAt ?? request.createdAt}
					className="shrink-0 font-mono text-xs text-muted-foreground"
				>
					{formatDistanceToNowStrict(new Date(request.occurredAt ?? request.acceptedAt ?? request.createdAt), {
						addSuffix: true,
					})}
				</time>
			</div>
			<div className="space-y-3">
				<div className="flex items-start gap-3">
					<Avatar className="size-10">
						{request.peer.image && <AvatarImage src={request.peer.image} alt="" />}
						<AvatarFallback>
							{request.peer.name
								.split(" ")
								.map((part) => part[0])
								.slice(0, 2)
								.join("")}
						</AvatarFallback>
					</Avatar>
					<div className="min-w-0 sm:flex sm:flex-wrap sm:items-baseline sm:gap-x-2">
						<p className="break-words text-base font-medium">{request.peer.name}</p>
						{request.peer.username && (
							<p className="mt-0.5 break-all font-mono text-xs text-muted-foreground">
								@{request.peer.username}
							</p>
						)}
					</div>
				</div>
				{bio && <p className="text-sm leading-relaxed text-muted-foreground">{bio}</p>}
				{accepted && agents.length > 0 && (
					<div className="flex flex-wrap gap-2">
						{agents.slice(0, 2).map((agent) => (
							<span
								key={agent.agentId}
								title={`${request.peer.username}/${agent.username}`}
								className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground"
							>
								<BotIcon className="size-3.5 shrink-0" />
								<AgentHandle
									ownerHandle={request.peer.username}
									username={agent.username}
									className="min-w-0 truncate"
								/>
							</span>
						))}
						{agents.length > 2 && (
							<FriendDestination
								request={request}
								className="relative z-10 inline-flex items-center rounded-md px-1 py-1 text-xs text-muted-foreground hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
								aria-label={`View all ${agents.length} agents on ${request.peer.name}'s contact`}
							>
								+{agents.length - 2} more
							</FriendDestination>
						)}
					</div>
				)}
			</div>
			{pending && request.reason && (
				<p className="mt-3 border-l-2 pl-3 text-sm leading-relaxed text-muted-foreground">“{request.reason}”</p>
			)}
			{pending && actions && (
				<div className="relative z-10 mt-4 flex flex-wrap items-center justify-end gap-2 border-t pt-3">
					{request.status === "pending" && request.direction === "outgoing" && (
						<span className="mr-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground">
							<Clock3Icon className="size-3.5" />
							Awaiting response
						</span>
					)}
					{actions}
				</div>
			)}
		</article>
	);

	return request.request && pending ? (
		<ConnectionRequestCard request={request.request} compact actionSize="default" renderContent={content} />
	) : (
		content()
	);
}
