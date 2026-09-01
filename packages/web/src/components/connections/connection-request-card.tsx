import {
	ArrowDownLeftIcon,
	ArrowUpRightIcon,
	BotIcon,
	CheckIcon,
	ShieldIcon,
	Trash2Icon,
	UserIcon,
	XIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { type ConnectionRequest, DATE_FORMAT } from "@/components/agents/types";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { ApiError } from "@/lib/api-client";
import { redactionCategoriesFromPolicy } from "@/lib/connection-policy-editor";
import {
	useAcceptConnectionRequest,
	useApproveConnectionRequestSend,
	useDenyConnectionRequestSend,
	useRejectConnectionRequest,
	useWithdrawConnectionRequest,
} from "@/lib/queries";
import { type ConnectionPolicyAction, ConnectionPolicyDialog } from "./connection-policy-dialog";

function StatusBadge({ status }: { status: ConnectionRequest["status"] }) {
	switch (status) {
		case "pending_send_approval":
			return (
				<Badge variant="outline" className="text-xs">
					Awaiting send approval
				</Badge>
			);
		case "pending":
			return (
				<Badge variant="outline" className="text-xs">
					Pending
				</Badge>
			);
		case "accepted":
			return (
				<Badge variant="default" className="text-xs">
					<CheckIcon className="size-3" />
					Accepted
				</Badge>
			);
		case "rejected":
			return (
				<Badge variant="destructive" className="text-xs">
					<XIcon className="size-3" />
					Rejected
				</Badge>
			);
		case "send_denied":
			return (
				<Badge variant="destructive" className="text-xs">
					<XIcon className="size-3" />
					Send denied
				</Badge>
			);
	}
}

function RequestRelationship({ request }: { request: ConnectionRequest }) {
	const isOutgoing = request.direction === "outgoing";
	const peer = isOutgoing ? request.toUser : request.fromUser;

	return (
		<div className="flex items-center gap-1.5 text-sm text-muted-foreground">
			{isOutgoing ? (
				<ArrowUpRightIcon className="size-3.5 shrink-0" />
			) : (
				<ArrowDownLeftIcon className="size-3.5 shrink-0" />
			)}
			<span className="truncate">
				{isOutgoing ? (
					<>You sent this request</>
				) : (
					<>
						<span className="font-medium text-foreground">{peer.name}</span> wants to connect with you
					</>
				)}
				{peer.username && (
					<>
						{" "}
						<code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">@{peer.username}</code>
					</>
				)}
			</span>
		</div>
	);
}

function RequestPolicyBadges({ request }: { request: ConnectionRequest }) {
	if (request.direction !== "outgoing" || !request.policy) return null;

	const redactionCategories = redactionCategoriesFromPolicy(request.policy);
	if (redactionCategories.length === 0) return null;

	return (
		<div className="flex items-center gap-1.5 flex-wrap mt-1">
			<TooltipProvider>
				<Tooltip>
					<TooltipTrigger asChild>
						<ShieldIcon className="size-3.5 text-muted-foreground shrink-0" />
					</TooltipTrigger>
					<TooltipContent>Communication rules</TooltipContent>
				</Tooltip>
			</TooltipProvider>
			{redactionCategories.map((category) => (
				<Badge key={category} variant="secondary" className="text-xs">
					redact {category.replace("_", " ")}
				</Badge>
			))}
		</div>
	);
}

function RequestMetadata({ request }: { request: ConnectionRequest }) {
	const respondedAt =
		request.status === "accepted"
			? request.acceptedAt
			: request.status === "rejected"
				? request.rejectedAt
				: request.status === "send_denied"
					? request.sendDeniedAt
					: null;

	return (
		<>
			{request.proposedByAgent && request.direction === "outgoing" && (
				<div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1">
					<UserIcon className="size-3 shrink-0" />
					<span>
						Proposed by <span className="font-medium text-foreground">{request.proposedByAgent.name}</span>
					</span>
				</div>
			)}

			<span className="text-xs text-muted-foreground mt-0.5">
				{new Date(request.createdAt).toLocaleDateString(undefined, DATE_FORMAT)}
				{respondedAt && (
					<>
						{" · "}
						{request.status === "accepted"
							? "Accepted"
							: request.status === "send_denied"
								? "Send denied"
								: "Rejected"}{" "}
						{new Date(respondedAt).toLocaleDateString(undefined, DATE_FORMAT)}
					</>
				)}
			</span>
		</>
	);
}

function ConnectionRequestDetails({ request }: { request: ConnectionRequest }) {
	const primaryPerson = request.direction === "outgoing" ? request.toUser : request.fromUser;

	return (
		<div className="flex items-start gap-4 min-w-0">
			<Avatar size="lg">
				{primaryPerson.image ? <AvatarImage src={primaryPerson.image} alt={primaryPerson.name} /> : null}
				<AvatarFallback>
					<BotIcon className="size-4" />
				</AvatarFallback>
			</Avatar>

			<div className="flex flex-col gap-1.5 min-w-0">
				<div className="flex items-center gap-2 flex-wrap">
					<span className="font-medium truncate">{primaryPerson.name}</span>
					{primaryPerson.username && (
						<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
							@{primaryPerson.username}
						</code>
					)}
					<StatusBadge status={request.status} />
				</div>

				<RequestRelationship request={request} />
				{request.reason && (
					<p className="text-sm text-muted-foreground leading-relaxed mt-0.5">&ldquo;{request.reason}&rdquo;</p>
				)}
				<RequestPolicyBadges request={request} />
				<RequestMetadata request={request} />
			</div>
		</div>
	);
}

function ConnectionRequestActions({
	request,
	isMutating,
	acceptPending,
	rejectPending,
	approvePending,
	denyPending,
	withdrawPending,
	onAccept,
	onReject,
	onApprove,
	onDeny,
	onWithdraw,
}: {
	request: ConnectionRequest;
	isMutating: boolean;
	acceptPending: boolean;
	rejectPending: boolean;
	approvePending: boolean;
	denyPending: boolean;
	withdrawPending: boolean;
	onAccept: () => void;
	onReject: () => void;
	onApprove: () => void;
	onDeny: () => void;
	onWithdraw: () => void;
}) {
	const isOutgoing = request.direction === "outgoing";

	if (request.status === "pending" && !isOutgoing) {
		return (
			<div className="flex shrink-0 flex-wrap items-center gap-2 sm:ml-4">
				<Button size="sm" variant="default" disabled={isMutating} onClick={onAccept}>
					{acceptPending ? <Spinner data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
					Accept
				</Button>
				<Button size="sm" variant="outline" disabled={isMutating} onClick={onReject}>
					{rejectPending ? <Spinner data-icon="inline-start" /> : <XIcon data-icon="inline-start" />}
					Reject
				</Button>
			</div>
		);
	}

	if (request.status === "pending_send_approval" && isOutgoing) {
		return (
			<div className="flex shrink-0 flex-wrap items-center gap-2 sm:ml-4">
				<Button size="sm" variant="default" disabled={isMutating} onClick={onApprove}>
					{approvePending ? <Spinner data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
					Approve send
				</Button>
				<Button size="sm" variant="outline" disabled={isMutating} onClick={onDeny}>
					{denyPending ? <Spinner data-icon="inline-start" /> : <XIcon data-icon="inline-start" />}
					Deny send
				</Button>
				<Button size="sm" variant="outline" disabled={isMutating} onClick={onWithdraw}>
					{withdrawPending ? <Spinner data-icon="inline-start" /> : <Trash2Icon data-icon="inline-start" />}
					Withdraw
				</Button>
			</div>
		);
	}

	if (request.status === "pending" && isOutgoing) {
		return (
			<div className="flex shrink-0 flex-wrap items-center gap-2 sm:ml-4">
				<Badge variant="outline" className="text-xs">
					Awaiting response
				</Badge>
				<Button size="sm" variant="outline" disabled={isMutating} onClick={onWithdraw}>
					{withdrawPending ? <Spinner data-icon="inline-start" /> : <Trash2Icon data-icon="inline-start" />}
					Withdraw
				</Button>
			</div>
		);
	}

	return null;
}

function showRequestActionError(error: unknown, fallback: string) {
	if (error instanceof ApiError && error.status === 409) {
		toast.error("This connection request was already updated", {
			description: "Refreshing the request list with its current state.",
		});
		return;
	}
	toast.error(error instanceof Error ? error.message : fallback);
}

export function ConnectionRequestCard({ request }: { request: ConnectionRequest }) {
	const acceptMutation = useAcceptConnectionRequest();
	const rejectMutation = useRejectConnectionRequest();
	const approveSendMutation = useApproveConnectionRequestSend();
	const denySendMutation = useDenyConnectionRequestSend();
	const withdrawMutation = useWithdrawConnectionRequest();
	const [policyAction, setPolicyAction] = useState<Exclude<ConnectionPolicyAction, "edit"> | null>(null);

	const isMutating =
		acceptMutation.isPending ||
		rejectMutation.isPending ||
		approveSendMutation.isPending ||
		denySendMutation.isPending ||
		withdrawMutation.isPending;

	return (
		<Card className="transition-colors hover:bg-muted/30">
			<CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between">
				<ConnectionRequestDetails request={request} />
				<ConnectionRequestActions
					request={request}
					isMutating={isMutating}
					acceptPending={acceptMutation.isPending}
					rejectPending={rejectMutation.isPending}
					approvePending={approveSendMutation.isPending}
					denyPending={denySendMutation.isPending}
					withdrawPending={withdrawMutation.isPending}
					onAccept={() => setPolicyAction("accept")}
					onReject={() =>
						rejectMutation.mutate(request.id, {
							onError: (error) => showRequestActionError(error, "Could not reject connection request"),
						})
					}
					onApprove={() => setPolicyAction("approve-send")}
					onDeny={() =>
						denySendMutation.mutate(request.id, {
							onError: (error) => showRequestActionError(error, "Could not deny sending connection request"),
						})
					}
					onWithdraw={() => {
						if (!window.confirm(`Withdraw the connection request to ${request.toUser.name}?`)) return;
						withdrawMutation.mutate(request.id, {
							onError: (error) => showRequestActionError(error, "Could not withdraw connection request"),
						});
					}}
				/>
			</CardContent>

			{policyAction && (
				<ConnectionPolicyDialog
					key={`${request.id}:${policyAction}`}
					open
					action={policyAction}
					request={request}
					isPending={isMutating}
					onOpenChange={(open) => {
						if (!open) setPolicyAction(null);
					}}
					onSubmit={(policy) => {
						if (policyAction === "accept") {
							acceptMutation.mutate(
								{ requestId: request.id, policy },
								{
									onSuccess: () => setPolicyAction(null),
									onError: (error) => showRequestActionError(error, "Could not accept connection request"),
								},
							);
							return;
						}

						approveSendMutation.mutate(
							{ requestId: request.id, policy },
							{
								onSuccess: () => setPolicyAction(null),
								onError: (error) =>
									showRequestActionError(error, "Could not approve sending connection request"),
							},
						);
					}}
				/>
			)}
		</Card>
	);
}
