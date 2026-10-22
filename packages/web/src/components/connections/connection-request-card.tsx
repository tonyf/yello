import { BotIcon, CheckIcon, LockKeyholeIcon, ShieldIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { AgentHandle } from "@/components/agents/agent-handle";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { type ConnectionRequest, DATE_FORMAT } from "@/components/agents/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { ApiError } from "@/lib/api-client";
import { redactionCategoriesFromPolicy } from "@/lib/connection-policy-editor";
import {
	type OwnerProfile,
	useAcceptConnectionRequest,
	useApproveConnectionRequestSend,
	useDenyConnectionRequestSend,
	useRejectConnectionRequest,
	useWithdrawConnectionRequest,
} from "@/lib/queries";
import { type ConnectionPolicyAction, ConnectionPolicyDialog } from "./connection-policy-dialog";

function RequestPolicyBadges({ request }: { request: ConnectionRequest }) {
	if (request.direction !== "outgoing" || !request.policy) return null;

	const redactionCategories = redactionCategoriesFromPolicy(request.policy);

	if (redactionCategories.length === 0) return null;

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
				<ShieldIcon />
				Communication rules
			</div>
			<div className="flex flex-wrap gap-1.5">
				{redactionCategories.map((category) => (
					<Badge key={category} variant="secondary">
						Redact {category.replace("_", " ")}
					</Badge>
				))}
			</div>
		</div>
	);
}

function requestState(request: ConnectionRequest) {
	switch (request.status) {
		case "pending_send_approval":
			return "Needs your approval";
		case "pending":
			return request.direction === "incoming" ? "Wants to connect with you" : "Awaiting their response";
		case "accepted":
			return "Connection accepted";
		case "rejected":
			return "Connection request declined";
		case "send_denied":
			return "Connection request denied";
	}
}

function requestTimestamp(request: ConnectionRequest) {
	const format = (label: string, timestamp: string | null) =>
		`${label} ${new Date(timestamp ?? request.createdAt).toLocaleDateString(undefined, DATE_FORMAT)}`;

	switch (request.status) {
		case "accepted":
			return format("Accepted", request.acceptedAt);
		case "rejected":
			return format("Declined", request.rejectedAt);
		case "send_denied":
			return format("Denied", request.sendDeniedAt);
		case "pending_send_approval":
			return format("Proposed", request.createdAt);
		case "pending":
			return format(request.direction === "incoming" ? "Received" : "Sent", request.createdAt);
	}
}

function initials(name: string) {
	const value = name
		.trim()
		.split(/\s+/)
		.slice(0, 2)
		.map((part) => part[0]?.toUpperCase())
		.join("");

	return value || "?";
}

function RequestContext({ request }: { request: ConnectionRequest }) {
	const hasProposer = !!request.proposedByAgent && request.direction === "outgoing";

	const hasPolicy =
		request.direction === "outgoing" && !!request.policy && redactionCategoriesFromPolicy(request.policy).length > 0;

	if (!request.reason && !hasProposer && !hasPolicy) return null;

	return (
		<div className="mt-5 flex max-w-2xl flex-col gap-4">
			{request.reason ? (
				<div className="flex flex-col gap-1 rounded-lg bg-muted/50 p-3">
					<span className="text-xs font-medium text-muted-foreground">Message</span>
					<p className="text-sm leading-relaxed">&ldquo;{request.reason}&rdquo;</p>
				</div>
			) : null}
			{hasProposer && request.proposedByAgent ? (
				<div className="flex items-center gap-2 text-xs text-muted-foreground">
					<BotIcon />
					<span>
						Proposed by <span className="font-medium text-foreground">{request.proposedByAgent.name}</span>
					</span>
				</div>
			) : null}
			<RequestPolicyBadges request={request} />
		</div>
	);
}

function AgentsPreview({
	agents,
	isError,
	isPending,
	onRetry,
	peerHandle,
	requestStatus,
}: {
	agents: OwnerProfile["agents"];
	isError: boolean;
	isPending: boolean;
	onRetry: () => void;
	peerHandle: string | null;
	requestStatus: ConnectionRequest["status"];
}) {
	if (isPending) {
		return (
			<div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">
				<Skeleton className="h-20" />
				<Skeleton className="h-20" />
			</div>
		);
	}

	if (isError) {
		return (
			<Alert variant="destructive">
				<AlertTitle>Agents could not be loaded</AlertTitle>
				<AlertDescription className="flex flex-col items-start">
					<span>Try loading this person&apos;s public profile again.</span>
					<Button onClick={onRetry} size="sm" variant="outline">
						Try again
					</Button>
				</AlertDescription>
			</Alert>
		);
	}

	if (agents.length === 0) {
		const isPastRequest =
			requestStatus === "accepted" || requestStatus === "rejected" || requestStatus === "send_denied";

		const title =
			requestStatus === "accepted" ? "Agents available from Connections" : "Agents hidden until connected";

		const description =
			requestStatus === "accepted"
				? "Open this person from Connections to see the agents they share with you."
				: isPastRequest
					? "Agent access is not available for this past request."
					: "This person's shared agents will appear here after the request is accepted.";

		return (
			<div className="flex max-w-2xl items-start gap-3 rounded-lg bg-muted/40 p-4">
				<LockKeyholeIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
				<div>
					<p className="text-sm font-medium">{title}</p>
					<p className="mt-1 text-sm text-muted-foreground">{description}</p>
				</div>
			</div>
		);
	}

	return (
		<div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3">
			{agents.map((agent) => (
				<div className="flex min-w-0 items-start gap-3 rounded-lg border p-4" key={agent.agentId}>
					<Avatar>
						{agent.image ? <AvatarImage alt={agent.name} src={agent.image} /> : null}
						<AvatarFallback>
							<BotIcon />
						</AvatarFallback>
					</Avatar>
					<div className="min-w-0 flex-1">
						<div className="flex items-center gap-2">
							<span className="truncate font-medium">{agent.name}</span>
							<AgentVisibilityBadge visibility={agent.visibility} />
						</div>
						<p className="truncate font-mono text-xs text-muted-foreground">
							<AgentHandle ownerHandle={peerHandle ?? ""} username={agent.username} />
						</p>
						{agent.description ? (
							<p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{agent.description}</p>
						) : null}
					</div>
				</div>
			))}
		</div>
	);
}

type ConnectionRequestActionsProps = {
	actionSize: "sm" | "default";
	request: ConnectionRequest;
	isMutating: boolean;
	acceptPending: boolean;
	rejectPending: boolean;
	approvePending: boolean;
	denyPending: boolean;
	withdrawPending: boolean;
	onAccept: () => void;
	onReviewRules: () => void;
	onReject: () => void;
	onApprove: () => void;
	onDeny: () => void;
	onWithdraw: () => void;
};

function ConnectionRequestActions(props: ConnectionRequestActionsProps) {
	const { request } = props;
	const isOutgoing = request.direction === "outgoing";

	if (request.status === "pending" && !isOutgoing) {
		return <IncomingRequestActions {...props} />;
	}

	if (request.status === "pending_send_approval" && isOutgoing) {
		return <SendApprovalActions {...props} />;
	}

	if (request.status === "pending" && isOutgoing) {
		return <OutgoingRequestActions {...props} />;
	}

	return null;
}

function IncomingRequestActions({
	actionSize,
	isMutating,
	acceptPending,
	rejectPending,
	onAccept,
	onReviewRules,
	onReject,
}: ConnectionRequestActionsProps) {
	return (
		<div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
			<Button
				className={actionSize === "default" ? "w-full sm:w-auto" : "h-11 w-full sm:h-7 sm:w-auto"}
				size={actionSize}
				variant="default"
				disabled={isMutating}
				onClick={onAccept}
			>
				{acceptPending ? <Spinner data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
				Accept
			</Button>
			<Button
				className={actionSize === "default" ? "w-full sm:w-auto" : "h-11 w-full sm:h-7 sm:w-auto"}
				size={actionSize}
				variant="outline"
				disabled={isMutating}
				onClick={onReject}
			>
				{rejectPending ? <Spinner data-icon="inline-start" /> : <XIcon data-icon="inline-start" />}
				Reject
			</Button>
			<Button
				className={
					actionSize === "default" ? "col-span-2 w-full sm:w-auto" : "col-span-2 h-11 w-full sm:h-7 sm:w-auto"
				}
				size={actionSize}
				variant="ghost"
				disabled={isMutating}
				onClick={onReviewRules}
			>
				Review rules
			</Button>
		</div>
	);
}

function SendApprovalActions({
	actionSize,
	isMutating,
	approvePending,
	denyPending,
	withdrawPending,
	onApprove,
	onDeny,
	onWithdraw,
}: ConnectionRequestActionsProps) {
	return (
		<div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
			<Button
				className={
					actionSize === "default"
						? "col-span-2 w-full sm:col-span-1 sm:w-auto"
						: "col-span-2 h-11 w-full sm:col-span-1 sm:h-7 sm:w-auto"
				}
				size={actionSize}
				variant="default"
				disabled={isMutating}
				onClick={onApprove}
			>
				{approvePending ? <Spinner data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
				Approve send
			</Button>
			<Button
				className={actionSize === "default" ? "w-full sm:w-auto" : "h-11 w-full sm:h-7 sm:w-auto"}
				size={actionSize}
				variant="outline"
				disabled={isMutating}
				onClick={onDeny}
			>
				{denyPending ? <Spinner data-icon="inline-start" /> : <XIcon data-icon="inline-start" />}
				Deny send
			</Button>
			<Button
				className={actionSize === "default" ? "w-full sm:w-auto" : "h-11 w-full sm:h-7 sm:w-auto"}
				size={actionSize}
				variant="outline"
				disabled={isMutating}
				onClick={onWithdraw}
			>
				{withdrawPending ? <Spinner data-icon="inline-start" /> : <Trash2Icon data-icon="inline-start" />}
				Withdraw
			</Button>
		</div>
	);
}

function OutgoingRequestActions({
	actionSize,
	isMutating,
	withdrawPending,
	onWithdraw,
}: ConnectionRequestActionsProps) {
	return (
		<div className="w-full sm:w-auto">
			<Button
				className={actionSize === "default" ? "w-full sm:w-auto" : "h-11 w-full sm:h-7 sm:w-auto"}
				size={actionSize}
				variant="outline"
				disabled={isMutating}
				onClick={onWithdraw}
			>
				{withdrawPending ? <Spinner data-icon="inline-start" /> : <Trash2Icon data-icon="inline-start" />}
				Withdraw
			</Button>
		</div>
	);
}

function showRequestActionError(cause: unknown, fallback: string) {
	if (cause instanceof ApiError && cause.status === 409) {
		toast.error("This connection request was already updated", {
			description: "Refreshing the request list with its current state.",
		});

		return;
	}

	toast.error(cause instanceof Error ? cause.message : fallback);
}

export function ConnectionRequestCard({
	request,
	compact = false,
	visibleAgents = [],
	profileBio,
	profileError = false,
	profilePending = false,
	onRetryProfile = () => {},
	policyAction: controlledPolicyAction,
	onPolicyActionChange,
	onAccepted,
	onCompleted,
	renderContent,
	actionSize = "sm",
}: {
	request: ConnectionRequest;
	compact?: boolean;
	visibleAgents?: OwnerProfile["agents"];
	profileBio?: OwnerProfile["profile"]["bio"];
	profileError?: boolean;
	profilePending?: boolean;
	onRetryProfile?: () => void;
	policyAction?: ConnectionPolicyAction | null;
	onPolicyActionChange?: (action: ConnectionPolicyAction | null) => void;
	onAccepted?: () => void | Promise<void>;
	onCompleted?: () => void | Promise<void>;
	renderContent?: (actions: React.ReactNode) => React.ReactNode;
	actionSize?: "sm" | "default";
}) {
	const acceptMutation = useAcceptConnectionRequest({ onConnectionsRefreshed: onAccepted });
	const rejectMutation = useRejectConnectionRequest();
	const approveSendMutation = useApproveConnectionRequestSend();
	const denySendMutation = useDenyConnectionRequestSend();
	const withdrawMutation = useWithdrawConnectionRequest();
	const [uncontrolledPolicyAction, setUncontrolledPolicyAction] = useState<ConnectionPolicyAction | null>(null);
	const policyAction = controlledPolicyAction === undefined ? uncontrolledPolicyAction : controlledPolicyAction;

	const setPolicyAction = (action: ConnectionPolicyAction | null) => {
		if (controlledPolicyAction === undefined) setUncontrolledPolicyAction(action);
		onPolicyActionChange?.(action);
	};

	const isMutating =
		acceptMutation.isPending ||
		rejectMutation.isPending ||
		approveSendMutation.isPending ||
		denySendMutation.isPending ||
		withdrawMutation.isPending;

	const peer = request.direction === "incoming" ? request.fromUser : request.toUser;
	const bio = profileBio?.trim();

	const actions = (
		<RequestActionControls
			actionSize={actionSize}
			request={request}
			isMutating={isMutating}
			acceptMutation={acceptMutation}
			rejectMutation={rejectMutation}
			approveSendMutation={approveSendMutation}
			denySendMutation={denySendMutation}
			withdrawMutation={withdrawMutation}
			setPolicyAction={setPolicyAction}
			onCompleted={onCompleted}
		/>
	);

	return (
		<div className={compact ? "min-w-0" : "flex min-h-full flex-col bg-background"}>
			{renderContent ? (
				renderContent(actions)
			) : compact ? (
				<CompactConnectionRequest peer={peer} request={request} actions={actions} />
			) : (
				<FullConnectionRequest
					peer={peer}
					request={request}
					actions={actions}
					bio={bio}
					visibleAgents={visibleAgents}
					profilePending={profilePending}
					profileError={profileError}
					onRetryProfile={onRetryProfile}
				/>
			)}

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
		</div>
	);
}

function RequestActionControls({
	actionSize,
	request,
	isMutating,
	acceptMutation,
	rejectMutation,
	approveSendMutation,
	denySendMutation,
	withdrawMutation,
	setPolicyAction,
	onCompleted,
}: {
	request: ConnectionRequest;
	isMutating: boolean;
	acceptMutation: ReturnType<typeof useAcceptConnectionRequest>;
	rejectMutation: ReturnType<typeof useRejectConnectionRequest>;
	approveSendMutation: ReturnType<typeof useApproveConnectionRequestSend>;
	denySendMutation: ReturnType<typeof useDenyConnectionRequestSend>;
	withdrawMutation: ReturnType<typeof useWithdrawConnectionRequest>;
	setPolicyAction: (action: ConnectionPolicyAction | null) => void;
	onCompleted: (() => void | Promise<void>) | undefined;
	actionSize: "sm" | "default";
}) {
	return (
		<ConnectionRequestActions
			actionSize={actionSize}
			request={request}
			isMutating={isMutating}
			acceptPending={acceptMutation.isPending}
			rejectPending={rejectMutation.isPending}
			approvePending={approveSendMutation.isPending}
			denyPending={denySendMutation.isPending}
			withdrawPending={withdrawMutation.isPending}
			onAccept={() =>
				// Accepting without a policy applies your default rules; Review rules sets them first.
				acceptMutation.mutate(
					{ requestId: request.id },
					{ onError: (error) => showRequestActionError(error, "Could not accept connection request") },
				)
			}
			onReviewRules={() => setPolicyAction("accept")}
			onReject={() =>
				rejectMutation.mutate(request.id, {
					onError: (error) => showRequestActionError(error, "Could not reject connection request"),
					onSuccess: onCompleted,
				})
			}
			onApprove={() => setPolicyAction("approve-send")}
			onDeny={() =>
				denySendMutation.mutate(request.id, {
					onError: (error) => showRequestActionError(error, "Could not deny sending connection request"),
					onSuccess: onCompleted,
				})
			}
			onWithdraw={() => {
				if (!window.confirm(`Withdraw the connection request to ${request.toUser.name}?`)) return;
				withdrawMutation.mutate(request.id, {
					onError: (error) => showRequestActionError(error, "Could not withdraw connection request"),
					onSuccess: onCompleted,
				});
			}}
		/>
	);
}

function CompactConnectionRequest({
	peer,
	request,
	actions,
}: {
	peer: ConnectionRequest["fromUser"];
	request: ConnectionRequest;
	actions: React.ReactNode;
}) {
	return (
		<section aria-label="Connection request" className="rounded-xl border bg-card p-4">
			<div className="flex items-start gap-3">
				<Avatar size="lg">
					{peer.image ? <AvatarImage alt={peer.name} src={peer.image} /> : null}
					<AvatarFallback>{initials(peer.name)}</AvatarFallback>
				</Avatar>
				<div className="min-w-0 flex-1">
					<h3 className="break-words font-medium">{peer.name}</h3>
					<p className="break-all text-xs text-muted-foreground">
						{peer.username ? `@${peer.username}` : "Yello member"}
					</p>
				</div>
			</div>
			<RequestContext request={request} />
			<div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
				<div>
					<p className="text-sm">{requestState(request)}</p>
					<time className="text-xs text-muted-foreground">{requestTimestamp(request)}</time>
				</div>
				{actions}
			</div>
		</section>
	);
}

function FullConnectionRequest({
	peer,
	request,
	actions,
	bio,
	visibleAgents,
	profilePending,
	profileError,
	onRetryProfile,
}: {
	peer: ConnectionRequest["fromUser"];
	request: ConnectionRequest;
	actions: React.ReactNode;
	bio: string | undefined;
	visibleAgents: OwnerProfile["agents"];
	profilePending: boolean;
	profileError: boolean;
	onRetryProfile: () => void;
}) {
	return (
		<>
			<aside aria-label="Connection request" className="bg-muted/40">
				<div className="mx-auto w-full max-w-5xl px-4 py-4 sm:px-6 lg:px-8">
					<div className="mx-auto max-w-2xl">
						<div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
							<div className="min-w-0">
								<p className="truncate text-base font-semibold sm:text-sm">{requestState(request)}</p>
								<time className="mt-0.5 block text-sm text-muted-foreground sm:text-xs">
									{requestTimestamp(request)}
								</time>
							</div>
							<div className="w-full sm:w-auto sm:shrink-0">{actions}</div>
						</div>
						<RequestContext request={request} />
					</div>
				</div>
			</aside>

			<section className="border-b">
				<div className="mx-auto w-full max-w-5xl px-4 py-5 sm:px-6 lg:px-8">
					<div className="flex min-w-0 items-center gap-4">
						<Avatar className="size-14">
							{peer.image ? <AvatarImage alt={peer.name} src={peer.image} /> : null}
							<AvatarFallback>{initials(peer.name)}</AvatarFallback>
						</Avatar>
						<div className="min-w-0 flex-1">
							<h1 className="truncate text-2xl font-semibold tracking-tight">{peer.name}</h1>
							<p className="mt-1 truncate font-mono text-sm text-muted-foreground">
								{peer.username ? `@${peer.username}` : "Yello member"}
							</p>
							{bio ? (
								<p className="mt-3 max-w-2xl whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
									{bio}
								</p>
							) : null}
						</div>
					</div>
				</div>
			</section>

			<section className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 lg:px-8">
				<div className="mb-3">
					<h2 className="text-base font-semibold">Agents</h2>
				</div>
				<AgentsPreview
					agents={visibleAgents}
					isError={profileError}
					isPending={profilePending}
					onRetry={onRetryProfile}
					peerHandle={peer.username}
					requestStatus={request.status}
				/>
			</section>
		</>
	);
}
