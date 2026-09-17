import { CheckIcon, ClockIcon, LoaderIcon, ShieldAlertIcon, ShieldCheckIcon, TrashIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import type { Chat, ChatPermissionRequest, ChatShareGrant, PiiCategory, PiiMode } from "@/components/agents/types";
import { MODEL_ONLY_PII_CATEGORIES, PII_CATEGORIES } from "@/components/agents/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
	isChatUnavailableError,
	isPermissionAccessError,
	useApprovePermissionRequest,
	useChatGrants,
	useChatPermissionRequests,
	useChatPolicy,
	useDenyPermissionRequest,
	useOwnedAgents,
	useRevokeChatGrant,
	useSetChatPolicy,
} from "@/lib/queries";
import { cn } from "@/lib/utils";
import { OutboundRulesTab } from "./outbound-rules";

/** Display names for PII categories. The single source of category naming across the chat UI. */
const CATEGORY_LABELS: Record<PiiCategory, string> = {
	email: "Email",
	ssn: "SSN",
	phone: "Phone",
	credit_card: "Credit card",
	api_key: "API key",
	person: "Person",
	address: "Address",
	date: "Date",
	url: "URL",
	account_number: "Account number",
	secret: "Secret",
};

const MODE_LABELS: Record<PiiMode, string> = {
	allow: "Allow",
	ask: "Ask each time",
	deny: "Never share",
	redact: "Redact",
};

const MODE_HINTS: Record<PiiMode, string> = {
	allow: "Share without review",
	ask: "Ask you before sharing",
	deny: "Block the message",
	redact: "Remove it and send the rest",
};

const MODE_OPTIONS: PiiMode[] = ["allow", "ask", "deny", "redact"];

const MODEL_ONLY_CATEGORY_SET = new Set<PiiCategory>(MODEL_ONLY_PII_CATEGORIES);

function modeOptionsForCategory(category: PiiCategory): PiiMode[] {
	return MODEL_ONLY_CATEGORY_SET.has(category)
		? MODE_OPTIONS.filter((mode) => mode === "allow" || mode === "redact")
		: MODE_OPTIONS;
}

/**
 * Shared controller for a chat's PII sharing permissions. Resolves which participant the current user
 * manages (their own identity or one of their org's agents — the "sender"), loads that sender's
 * outbound modes/grants/requests, and owns the review-dialog open state so the header button and the
 * review banner drive the same dialog. Call once per `ChatDetailPanel`, before any early return.
 */
export function useChatPermissionsController({
	chat,
	currentUserId,
	selectedSenderAgentId,
	onSenderAgentIdChange,
	requiredSenderAgentId = null,
	initialRulesOpen = false,
}: {
	chat: Chat | undefined;
	currentUserId: string | null;
	selectedSenderAgentId?: string | null;
	onSenderAgentIdChange?: (senderAgentId: string) => void;
	requiredSenderAgentId?: string | null;
	initialRulesOpen?: boolean;
}) {
	const { data: agents = [] } = useOwnedAgents(currentUserId ?? undefined);
	const [open, setOpen] = useState(initialRulesOpen);

	const {
		candidates,
		candidateNames,
		effectiveSenderAgentId,
		isAdmin,
		setSenderAgentId,
		senderLocked,
		requiredSenderIsInvalid,
	} = useChatSender({ chat, agents, selectedSenderAgentId, onSenderAgentIdChange, requiredSenderAgentId });

	// Non-admins may only read their own outbound side (self branch on the server); managing an agent's
	// side needs org-admin, so skip the fetch there to avoid a 403 loop.
	const canView = !!effectiveSenderAgentId && (isAdmin || effectiveSenderAgentId === currentUserId);
	const policyQuery = useChatPolicy(chat?.id, effectiveSenderAgentId ?? undefined, canView);
	const requestsQuery = useChatPermissionRequests(chat?.id, canView);
	const grantsQuery = useChatGrants(chat?.id);
	const policy = policyQuery.data;
	const requests = requestsQuery.data;
	const allGrants = grantsQuery.data;

	const senderRequests = useMemo(() => requests ?? [], [requests]);

	const grants = useMemo(
		() =>
			(allGrants ?? []).filter((grant) => grant.fromAgentId === effectiveSenderAgentId && grant.revokedAt === null),
		[allGrants, effectiveSenderAgentId],
	);

	const pendingRequests = useMemo(
		() => senderRequests.filter((request) => request.status === "pending"),
		[senderRequests],
	);

	return {
		chat,
		currentUserId,
		initialRulesOpen,
		available: candidates.length > 0,
		candidates,
		candidateNames,
		senderAgentId: effectiveSenderAgentId,
		setSenderAgentId,
		senderLocked,
		requiredSenderIsInvalid,
		isAdmin,
		canView,
		policy,
		chatUnavailable: isChatUnavailableError(grantsQuery.error),
		sharingEventsEnabled: !isPermissionAccessError(grantsQuery.error),
		loadError: policyQuery.error ?? requestsQuery.error ?? grantsQuery.error,
		isLoading: policyQuery.isPending || requestsQuery.isPending || grantsQuery.isPending,
		retry: () => Promise.all([policyQuery.refetch(), requestsQuery.refetch(), grantsQuery.refetch()]),
		requests: senderRequests,
		grants,
		pendingCount: pendingRequests.length,
		open,
		setOpen,
	};
}

export type ChatPermissionsController = ReturnType<typeof useChatPermissionsController>;

/** Main-chat sender picker. Ambiguous managed chats stay read-only until the owner chooses a side. */
export function ChatSenderSelector({ controller }: { controller: ChatPermissionsController }) {
	const { candidates, candidateNames, chat, senderAgentId } = controller;

	if (!chat || controller.senderLocked || candidates.length < 2) return null;

	return (
		<div className="flex shrink-0 items-center gap-2 border-b bg-muted/30 px-4 py-2">
			<span className="text-sm text-muted-foreground">Send as</span>
			<Select value={senderAgentId ?? undefined} onValueChange={controller.setSenderAgentId}>
				<SelectTrigger aria-label="Send as" className="w-56">
					<SelectValue placeholder="Choose an agent" />
				</SelectTrigger>
				<SelectContent>
					{candidates.map((id) => (
						<SelectItem key={id} value={id}>
							{candidateNames.get(id) ?? id}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{!senderAgentId && <span className="text-xs text-muted-foreground">Choose a sender to write messages.</span>}
		</div>
	);
}

/** Shield icon button for the chat header; badges the pending-request count. */
export function ChatPermissionsButton({ controller }: { controller: ChatPermissionsController }) {
	if (!controller.available) return null;
	const { pendingCount } = controller;

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					aria-label="Sharing permissions"
					className="relative"
					onClick={() => controller.setOpen(true)}
					size="icon-sm"
					type="button"
					variant="ghost"
				>
					{pendingCount > 0 ? (
						<ShieldAlertIcon data-icon="inline-start" />
					) : (
						<ShieldCheckIcon data-icon="inline-start" />
					)}
					{pendingCount > 0 && (
						<Badge
							className="absolute -top-1 -right-1 size-4 justify-center rounded-full p-0 text-[10px] leading-none"
							variant="destructive"
						>
							{pendingCount > 9 ? "9+" : pendingCount}
						</Badge>
					)}
				</Button>
			</TooltipTrigger>
			<TooltipContent>
				{pendingCount > 0
					? `${pendingCount} sharing request${pendingCount === 1 ? "" : "s"} to review`
					: "Sharing permissions"}
			</TooltipContent>
		</Tooltip>
	);
}

/** Review prompt shown below the chat header when requests are awaiting the owner's decision. */
export function ChatPermissionsBanner({ controller }: { controller: ChatPermissionsController }) {
	if (!controller.available || controller.pendingCount === 0) return null;
	const { pendingCount } = controller;

	return (
		<div className="shrink-0 border-b bg-background px-4 py-2">
			<Alert className="flex items-center gap-3">
				<ShieldAlertIcon />
				<div className="flex-1">
					<AlertTitle>
						{pendingCount} sharing request{pendingCount === 1 ? "" : "s"} need{pendingCount === 1 ? "s" : ""} your
						review
					</AlertTitle>
					<AlertDescription>An agent wants to share sensitive data in this chat.</AlertDescription>
				</div>
				<Button onClick={() => controller.setOpen(true)} size="sm" type="button">
					Review
				</Button>
			</Alert>
		</div>
	);
}

/** The permissions dialog: requests, per-category policy, and active grants. Rendered once per chat. */
export function ChatPermissionsDialog({ controller }: { controller: ChatPermissionsController }) {
	const { chat, policy, requests, grants, senderAgentId, isAdmin, candidates } = controller;

	if (!chat || (!controller.available && !controller.chatUnavailable)) return null;

	const recipientName = policy ? participantName(chat, policy.recipientAgentId) : null;

	return (
		<Dialog open={controller.open} onOpenChange={controller.setOpen}>
			<DialogContent className="scrollbar-subtle sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Sharing permissions</DialogTitle>
					<DialogDescription>
						Control what{" "}
						<span className="font-medium text-foreground">
							{senderAgentId ? participantName(chat, senderAgentId) : "this sender"}
						</span>{" "}
						may send{recipientName ? ` to ${recipientName}` : ""}.
					</DialogDescription>
				</DialogHeader>

				{candidates.length > 1 && !controller.senderLocked && (
					<div className="flex items-center gap-2">
						<span className="text-sm text-muted-foreground">Sender</span>
						<Select value={senderAgentId ?? undefined} onValueChange={controller.setSenderAgentId}>
							<SelectTrigger aria-label="Sender" className="min-w-0 flex-1">
								<SelectValue placeholder="Choose an acting agent" />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									{candidates.map((id) => (
										<SelectItem key={id} value={id}>
											{participantName(chat, id)}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
					</div>
				)}

				<ChatPermissionsContent
					controller={controller}
					policy={policy}
					grants={grants}
					chat={chat}
					isAdmin={isAdmin}
					requests={requests}
					senderAgentId={senderAgentId}
				/>
			</DialogContent>
		</Dialog>
	);
}

function ChatPermissionsContent({
	controller,
	policy,
	grants,
	chat,
	isAdmin,
	requests,
	senderAgentId,
}: {
	controller: ChatPermissionsController;
	policy: ChatPermissionsController["policy"];
	grants: ChatPermissionsController["grants"];
	chat: Chat;
	isAdmin: boolean;
	requests: ChatPermissionsController["requests"];
	senderAgentId: string | null;
}) {
	if (controller.chatUnavailable)
		return (
			<Alert>
				<AlertTitle>This chat is no longer available</AlertTitle>
				<AlertDescription>
					It may have been deleted, or you may no longer have access. Close this dialog to choose another chat.
				</AlertDescription>
			</Alert>
		);

	if (!controller.canView)
		return (
			<p className="py-6 text-center text-sm text-muted-foreground">
				Choose an owned sender to review its sharing permissions.
			</p>
		);

	if (controller.loadError)
		return (
			<Alert variant="destructive">
				<AlertTitle>Sharing permissions could not be loaded</AlertTitle>
				<AlertDescription className="flex flex-col items-start gap-3">
					<span>Try again to review requests, policies, and grants.</span>
					<Button variant="outline" onClick={() => void controller.retry()}>
						Try again
					</Button>
				</AlertDescription>
			</Alert>
		);

	if (!policy || controller.isLoading)
		return (
			<output className="flex justify-center py-8" aria-label="Loading sharing permissions">
				<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
			</output>
		);

	return (
		<ChatPermissionTabs
			controller={controller}
			grants={grants}
			chat={chat}
			isAdmin={isAdmin}
			requests={requests}
			senderAgentId={senderAgentId}
			policy={policy}
		/>
	);
}

function ChatPermissionTabs({
	controller,
	grants,
	chat,
	isAdmin,
	requests,
	senderAgentId,
	policy,
}: {
	controller: ChatPermissionsController;
	grants: ChatPermissionsController["grants"];
	chat: Chat;
	isAdmin: boolean;
	requests: ChatPermissionsController["requests"];
	senderAgentId: string | null;
	policy: NonNullable<ChatPermissionsController["policy"]>;
}) {
	return (
		<Tabs className="min-w-0" defaultValue={controller.initialRulesOpen ? "outbound-rules" : "requests"}>
			<TabsList className="grid w-full grid-cols-2 rounded-2xl group-data-horizontal/tabs:h-auto sm:grid-cols-4 sm:rounded-full">
				<TabsTrigger className="flex-1 gap-1.5" value="requests">
					Requests
					{controller.pendingCount > 0 && (
						<Badge className="text-[10px]" variant="secondary">
							{controller.pendingCount}
						</Badge>
					)}
				</TabsTrigger>
				<TabsTrigger className="flex-1" value="policy">
					Policy
				</TabsTrigger>
				<TabsTrigger className="flex-1 gap-1.5" value="grants">
					Grants
					{grants.length > 0 && (
						<Badge className="text-[10px]" variant="secondary">
							{grants.length}
						</Badge>
					)}
				</TabsTrigger>
				<TabsTrigger className="flex-1" value="outbound-rules">
					Outbound rules
				</TabsTrigger>
			</TabsList>

			<TabsContent value="requests">
				<RequestsTab chatId={chat.id} canManage={isAdmin} requests={requests} />
			</TabsContent>
			<TabsContent value="policy">
				<PolicyTab
					key={senderAgentId ?? ""}
					chatId={chat.id}
					senderAgentId={senderAgentId}
					canManage={isAdmin}
					modes={policy.modes}
				/>
			</TabsContent>
			<TabsContent value="grants">
				<GrantsTab chatId={chat.id} canManage={isAdmin} grants={grants} />
			</TabsContent>
			<TabsContent value="outbound-rules">
				{senderAgentId && controller.currentUserId && (
					<OutboundRulesTab
						key={`${chat.id}:${senderAgentId}:${controller.currentUserId}`}
						chatId={chat.id}
						senderAgentId={senderAgentId}
						viewerId={controller.currentUserId}
						senderName={participantName(chat, senderAgentId)}
						recipientName={participantName(chat, senderAgentId === chat.agentAId ? chat.agentBId : chat.agentAId)}
					/>
				)}
			</TabsContent>
		</Tabs>
	);
}

function RequestsTab({
	chatId,
	canManage,
	requests,
}: {
	chatId: string;
	canManage: boolean;
	requests: ChatPermissionRequest[];
}) {
	const approve = useApprovePermissionRequest(chatId);
	const deny = useDenyPermissionRequest(chatId);
	const pending = requests.filter((r) => r.status === "pending");
	const past = requests.filter((r) => r.status !== "pending");

	async function handleApprove(id: string) {
		try {
			await approve.mutateAsync(id);
			toast.success("Sharing approved");
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to approve request");
		}
	}

	async function handleDeny(id: string) {
		try {
			await deny.mutateAsync(id);
			toast.success("Sharing denied");
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to deny request");
		}
	}

	if (requests.length === 0) {
		return <EmptyState icon={<ShieldCheckIcon />} text="No sharing requests." />;
	}

	return (
		<div className="flex max-h-96 flex-col gap-3 overflow-y-auto py-2">
			{pending.map((req) => {
				const approving = approve.isPending && approve.variables === req.id;
				const denying = deny.isPending && deny.variables === req.id;
				const busy = approving || denying;

				return (
					<div className="flex flex-col gap-2 rounded-lg border p-3" key={req.id}>
						<div className="flex flex-wrap items-center gap-2">
							<Badge variant="outline">{CATEGORY_LABELS[req.category]}</Badge>
							<code className="max-w-full break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
								{req.preview}
							</code>
							{req.expiresAt && (
								<span className="flex basis-full items-center gap-1 text-xs text-muted-foreground">
									<ClockIcon className="size-3" />
									expires {formatRelative(req.expiresAt)}
								</span>
							)}
						</div>
						<p className="text-sm text-muted-foreground">
							{req.context ? req.context : <span className="italic">No context provided.</span>}
						</p>
						<div className="flex justify-end gap-2">
							{canManage ? (
								<>
									<Button
										disabled={busy}
										onClick={() => void handleDeny(req.id)}
										size="sm"
										type="button"
										variant="outline"
									>
										{denying ? <LoaderIcon className="animate-spin" /> : <XIcon />}
										Deny
									</Button>
									<Button disabled={busy} onClick={() => void handleApprove(req.id)} size="sm" type="button">
										{approving ? <LoaderIcon className="animate-spin" /> : <CheckIcon />}
										Approve
									</Button>
								</>
							) : (
								<span className="text-xs text-muted-foreground">Only the account owner can decide.</span>
							)}
						</div>
					</div>
				);
			})}
			{past.length > 0 && (
				<div className="flex flex-col gap-1.5 pt-1">
					<span className="px-1 text-xs font-medium text-muted-foreground">Past</span>
					{past.map((req) => (
						<div className="flex items-center gap-2 rounded-md px-1 py-1 text-sm" key={req.id}>
							<Badge className="text-xs" variant="outline">
								{CATEGORY_LABELS[req.category]}
							</Badge>
							<code className="truncate font-mono text-xs text-muted-foreground">{req.preview}</code>
							<span className="ml-auto">
								{req.status === "approved" ? (
									<Badge className="text-xs" variant="default">
										<CheckIcon className="size-3" />
										Approved
									</Badge>
								) : req.status === "denied" ? (
									<Badge className="text-xs" variant="destructive">
										<XIcon className="size-3" />
										Denied
									</Badge>
								) : (
									<Badge className="text-xs" variant="outline">
										<ClockIcon className="size-3" />
										Expired
									</Badge>
								)}
							</span>
						</div>
					))}
				</div>
			)}
		</div>
	);
}

function PolicyTab({
	chatId,
	senderAgentId,
	canManage,
	modes,
}: {
	chatId: string;
	senderAgentId: string | null;
	canManage: boolean;
	modes: Record<PiiCategory, PiiMode>;
}) {
	const setPolicy = useSetChatPolicy(chatId);
	const [form, setForm] = useState(() => ({ baseline: modes, draft: modes }));

	if (!PII_CATEGORIES.every((category) => form.baseline[category] === modes[category])) {
		// Refresh inherited defaults while retaining fields edited against the prior baseline.
		const draft = { ...modes };

		for (const category of PII_CATEGORIES) {
			if (form.draft[category] !== form.baseline[category]) draft[category] = form.draft[category];
		}

		setForm({ baseline: modes, draft });
	}

	const { draft } = form;
	const dirty = PII_CATEGORIES.some((category) => draft[category] !== form.baseline[category]);

	async function handleSave() {
		if (!senderAgentId) return;

		try {
			await setPolicy.mutateAsync({ senderAgentId, pii: draft });
			toast.success("Sharing policy updated");
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to update policy");
		}
	}

	return (
		<div className="flex flex-col gap-3 py-2">
			<div className="flex flex-col divide-y rounded-lg border">
				{PII_CATEGORIES.map((category) => (
					<div
						className="grid grid-cols-[minmax(0,1fr)_8rem] items-center gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_10rem]"
						key={category}
					>
						<div className="flex-1">
							<div className="text-sm font-medium">{CATEGORY_LABELS[category]}</div>
							<div className="text-xs text-muted-foreground">{MODE_HINTS[draft[category]]}</div>
						</div>
						<Select
							disabled={!canManage || setPolicy.isPending}
							onValueChange={(value) =>
								setForm((current) => ({
									...current,
									draft: {
										...current.draft,
										[category]: z.enum(["allow", "ask", "deny", "redact"]).parse(value),
									},
								}))
							}
							value={draft[category]}
						>
							<SelectTrigger aria-label={`${CATEGORY_LABELS[category]} mode`} className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									{modeOptionsForCategory(category).map((mode) => (
										<SelectItem key={mode} value={mode}>
											{MODE_LABELS[mode]}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
					</div>
				))}
			</div>
			{canManage ? (
				<Button
					className="self-end"
					disabled={!dirty || setPolicy.isPending}
					onClick={() => void handleSave()}
					size="sm"
					type="button"
				>
					{setPolicy.isPending && <LoaderIcon className="animate-spin" />}
					Save policy
				</Button>
			) : (
				<span className="self-end text-xs text-muted-foreground">Only the account owner can edit the policy.</span>
			)}
		</div>
	);
}

function GrantsTab({ chatId, canManage, grants }: { chatId: string; canManage: boolean; grants: ChatShareGrant[] }) {
	const revoke = useRevokeChatGrant(chatId);
	const [toRevoke, setToRevoke] = useState<ChatShareGrant | null>(null);

	async function handleRevoke() {
		if (!toRevoke) return;

		try {
			await revoke.mutateAsync(toRevoke.id);
			toast.success("Grant revoked");
			setToRevoke(null);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to revoke grant");
		}
	}

	if (grants.length === 0) {
		return <EmptyState icon={<ShieldCheckIcon />} text="No active grants. Approved values appear here." />;
	}

	return (
		<>
			<div className="flex max-h-96 flex-col gap-2 overflow-y-auto py-2">
				{grants.map((grant) => (
					<div className="flex items-center gap-2 rounded-lg border p-3" key={grant.id}>
						<Badge variant="outline">{CATEGORY_LABELS[grant.category]}</Badge>
						<code className="truncate font-mono text-xs text-muted-foreground" title={grant.valueHash}>
							{grant.valueHash.slice(0, 12)}…
						</code>
						<span className="ml-auto text-xs text-muted-foreground">{formatRelative(grant.createdAt)}</span>
						{canManage && (
							<Button
								aria-label="Revoke grant"
								onClick={() => setToRevoke(grant)}
								size="icon-sm"
								type="button"
								variant="ghost"
							>
								<TrashIcon data-icon="inline-start" />
							</Button>
						)}
					</div>
				))}
			</div>
			<AlertDialog open={!!toRevoke} onOpenChange={(o) => !o && !revoke.isPending && setToRevoke(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Revoke this grant?</AlertDialogTitle>
						<AlertDialogDescription>
							The sender will need approval again before it can share this value.
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel disabled={revoke.isPending}>Cancel</AlertDialogCancel>
						<AlertDialogAction
							disabled={revoke.isPending}
							onClick={(e) => {
								e.preventDefault();
								void handleRevoke();
							}}
							variant="destructive"
						>
							{revoke.isPending ? "Revoking" : "Revoke"}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

function EmptyState({ icon, text }: { icon: React.ReactNode; text: string }) {
	return (
		<div className="flex flex-col items-center gap-2 py-10 text-center">
			<div className={cn("flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground")}>
				{icon}
			</div>
			<p className="text-sm text-muted-foreground">{text}</p>
		</div>
	);
}

function participantName(chat: Chat, agentId: string) {
	if (chat.agentAId === agentId) return chat.agentA.name;

	if (chat.agentBId === agentId) return chat.agentB.name;

	return "Unknown";
}

function formatRelative(value: string) {
	const then = new Date(value).getTime();
	const diffMs = then - Date.now();
	const abs = Math.abs(diffMs);
	const minute = 60_000;
	const hour = 60 * minute;
	const day = 24 * hour;
	const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

	if (abs < hour) return rtf.format(Math.round(diffMs / minute), "minute");

	if (abs < day) return rtf.format(Math.round(diffMs / hour), "hour");

	return rtf.format(Math.round(diffMs / day), "day");
}

function useChatSender({
	chat,
	agents,
	selectedSenderAgentId,
	onSenderAgentIdChange,
	requiredSenderAgentId,
}: {
	chat: Chat | undefined;
	agents: NonNullable<ReturnType<typeof useOwnedAgents>["data"]>;
	selectedSenderAgentId?: string | null;
	onSenderAgentIdChange?: (senderAgentId: string) => void;
	requiredSenderAgentId: string | null;
}) {
	const [uncontrolledSenderAgentId, setUncontrolledSenderAgentId] = useState<string | null>(null);

	// Senders the current user can manage: their own identity plus any managed agent that participates
	// in this chat. Never the external participant (the endpoint would 403).
	const candidates = useMemo(() => {
		if (!chat) return [];
		const owned = new Set<string>(agents.map((agent) => agent.agentId));

		return [chat.agentAId, chat.agentBId].filter((id) => owned.has(id));
	}, [chat, agents]);

	const candidateNames = useMemo(() => chatCandidateNames(agents), [agents]);
	const chosenSenderAgentId = selectedSenderAgentId === undefined ? uncontrolledSenderAgentId : selectedSenderAgentId;
	const requiredSenderIsValid = requiredSenderAgentId !== null && candidates.includes(requiredSenderAgentId);
	const requiredSenderIsInvalid = requiredSenderAgentId !== null && !requiredSenderIsValid;
	const senderLocked = requiredSenderIsValid;

	const effectiveSenderAgentId = resolveChatSender(candidates, requiredSenderAgentId, chosenSenderAgentId);

	const isAdmin = effectiveSenderAgentId !== null;

	const setSenderAgentId = useCallback(
		(senderAgentId: string) => {
			if (!chat || senderLocked || !candidates.includes(senderAgentId)) return;

			if (selectedSenderAgentId === undefined) setUncontrolledSenderAgentId(senderAgentId);
			onSenderAgentIdChange?.(senderAgentId);
		},
		[candidates, chat, onSenderAgentIdChange, selectedSenderAgentId, senderLocked],
	);

	const automaticSenderId = requiredSenderAgentId === null && candidates.length === 1 ? candidates[0] : null;

	if (selectedSenderAgentId === undefined) {
		const nextSender = automaticSenderId ?? resolveChatSender(candidates, null, uncontrolledSenderAgentId);

		if (uncontrolledSenderAgentId !== nextSender) setUncontrolledSenderAgentId(nextSender);
	}

	useEffect(() => {
		if (automaticSenderId && selectedSenderAgentId !== automaticSenderId) onSenderAgentIdChange?.(automaticSenderId);
	}, [automaticSenderId, selectedSenderAgentId, onSenderAgentIdChange]);

	return {
		candidates,
		candidateNames,
		effectiveSenderAgentId,
		isAdmin,
		setSenderAgentId,
		senderLocked,
		requiredSenderIsInvalid,
	};
}

function resolveChatSender(candidates: string[], required: string | null, chosen: string | null) {
	if (required !== null) return candidates.includes(required) ? required : null;

	return chosen && candidates.includes(chosen) ? chosen : null;
}

function chatCandidateNames(agents: NonNullable<ReturnType<typeof useOwnedAgents>["data"]>) {
	return new Map(agents.map((agent) => [agent.agentId, agent.name] as const));
}
