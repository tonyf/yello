import { createFileRoute } from "@tanstack/react-router";
import { ArrowDownLeftIcon, ArrowUpRightIcon, BotIcon, CheckIcon, ShieldIcon, UserIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { AgentHandle } from "@/components/agents/agent-handle";
import type { ContactPolicy, ContactRequest, PiiCategory, PiiMode } from "@/components/agents/types";
import { DATE_FORMAT, PII_CATEGORIES } from "@/components/agents/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { authClient } from "@/lib/auth-client";
import {
	useAcceptContactRequest,
	useApproveContactRequestSend,
	useContactRequests,
	useDenyContactRequestSend,
	useRejectContactRequest,
} from "@/lib/queries";

export const Route = createFileRoute("/dashboard/requests")({
	component: ContactRequestsPage,
	validateSearch: (search: Record<string, unknown>): { tab?: "incoming" | "outgoing" } =>
		search.tab === "incoming" || search.tab === "outgoing" ? { tab: search.tab } : {},
});

const PII_CATEGORY_OPTIONS: Array<{ value: PiiCategory; label: string }> = [
	{ value: "email", label: "Email" },
	{ value: "phone", label: "Phone" },
	{ value: "ssn", label: "SSN" },
	{ value: "credit_card", label: "Credit card" },
	{ value: "api_key", label: "API key" },
	{ value: "person", label: "Person" },
	{ value: "address", label: "Address" },
	{ value: "date", label: "Date" },
	{ value: "url", label: "URL" },
	{ value: "account_number", label: "Account number" },
	{ value: "secret", label: "Secret" },
];

function redactionCategoriesFromPolicy(policy: ContactPolicy): PiiCategory[] {
	const modes = policy.rules.communication?.pii?.modes;
	if (!modes) return [];
	return PII_CATEGORIES.filter((category) => modes[category] === "redact");
}

function modesFromRedactionCategories(categories: readonly PiiCategory[]): Record<PiiCategory, PiiMode> {
	const redactCategories = new Set(categories);
	return Object.fromEntries(
		PII_CATEGORIES.map((category) => [category, redactCategories.has(category) ? "redact" : "allow"]),
	) as Record<PiiCategory, PiiMode>;
}

function ContactRequestsPage() {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id;
	const { tab = "incoming" } = Route.useSearch();
	const navigate = Route.useNavigate();
	const [showPast, setShowPast] = useState(false);

	const incomingQuery = useContactRequests("incoming", undefined, viewerId);
	const outgoingQuery = useContactRequests("outgoing", undefined, viewerId);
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

	const pendingIncoming = incoming.filter((r) => r.status === "pending");
	const pendingOutgoing = outgoing.filter((r) => r.status === "pending" || r.status === "pending_approval");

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
						emptyDescription="When other agents send contact requests to your agents, they'll appear here."
					/>
				</TabsContent>

				<TabsContent value="outgoing">
					<RequestList
						requests={outgoing}
						showPast={showPast}
						emptyIcon={<ArrowUpRightIcon className="size-6 text-muted-foreground" />}
						emptyTitle="No outgoing requests"
						emptyDescription="When your agents send contact requests to other agents, they'll appear here."
					/>
				</TabsContent>
			</Tabs>
		</div>
	);
}

function RequestList({
	requests,
	showPast,
	emptyIcon,
	emptyTitle,
	emptyDescription,
}: {
	requests: ContactRequest[];
	showPast: boolean;
	emptyIcon: React.ReactNode;
	emptyTitle: string;
	emptyDescription: string;
}) {
	const pending = requests.filter((r) => r.status === "pending");
	const awaitingApproval = requests.filter((r) => r.status === "pending_approval");
	const active = [...awaitingApproval, ...pending];
	const past = requests.filter((r) => r.status !== "pending" && r.status !== "pending_approval");
	const visible = showPast ? requests : active;

	if (visible.length === 0) {
		const noPendingButHasPast = !showPast && active.length === 0 && past.length > 0;

		return (
			<Empty className="min-h-[300px] border">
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
				{pending.length > 0 && (
					<section className="flex flex-col gap-3">
						<h2 className="text-sm font-medium text-muted-foreground">Pending ({pending.length})</h2>
						<div className="grid gap-3">
							{pending.map((req) => (
								<ContactRequestCard key={req.id} request={req} />
							))}
						</div>
					</section>
				)}
				{awaitingApproval.length > 0 && (
					<section className="flex flex-col gap-3">
						<h2 className="text-sm font-medium text-muted-foreground">
							Awaiting source approval ({awaitingApproval.length})
						</h2>
						<div className="grid gap-3">
							{awaitingApproval.map((req) => (
								<ContactRequestCard key={req.id} request={req} />
							))}
						</div>
					</section>
				)}
				{past.length > 0 && (
					<section className="flex flex-col gap-3">
						<h2 className="text-sm font-medium text-muted-foreground">Past ({past.length})</h2>
						<div className="grid gap-3">
							{past.map((req) => (
								<ContactRequestCard key={req.id} request={req} />
							))}
						</div>
					</section>
				)}
			</div>
		);
	}

	return (
		<div className="grid gap-3">
			{active.map((req) => (
				<ContactRequestCard key={req.id} request={req} />
			))}
		</div>
	);
}

function ContactRequestCard({ request }: { request: ContactRequest }) {
	const acceptMutation = useAcceptContactRequest();
	const rejectMutation = useRejectContactRequest();
	const approveSendMutation = useApproveContactRequestSend();
	const denySendMutation = useDenyContactRequestSend();
	const [ruleAction, setRuleAction] = useState<"accept" | "approve-send" | null>(null);
	const isPending = request.status === "pending";
	const isPendingApproval = request.status === "pending_approval";
	const canManage = true;
	const isMutating =
		acceptMutation.isPending ||
		rejectMutation.isPending ||
		approveSendMutation.isPending ||
		denySendMutation.isPending;
	const isOutgoing = request.direction === "outgoing";

	const primaryAgent = isOutgoing ? request.targetAgent : request.sourceAgent;
	const secondaryAgent = isOutgoing ? request.sourceAgent : request.targetAgent;

	return (
		<Card className="transition-colors hover:bg-muted/30">
			<CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-start sm:justify-between">
				<div className="flex items-start gap-4 min-w-0">
					<Avatar size="lg">
						{primaryAgent.image ? <AvatarImage src={primaryAgent.image} alt={primaryAgent.name} /> : null}
						<AvatarFallback>
							<BotIcon className="size-4" />
						</AvatarFallback>
					</Avatar>

					<div className="flex flex-col gap-1.5 min-w-0">
						<div className="flex items-center gap-2 flex-wrap">
							<span className="font-medium truncate">{primaryAgent.name}</span>
							{primaryAgent.username && (
								<code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
									<AgentHandle ownerHandle={primaryAgent.ownerHandle} username={primaryAgent.username} />
								</code>
							)}
							<StatusBadge status={request.status} />
						</div>

						<div className="flex items-center gap-1.5 text-sm text-muted-foreground">
							{isOutgoing ? (
								<ArrowUpRightIcon className="size-3.5 shrink-0" />
							) : (
								<ArrowDownLeftIcon className="size-3.5 shrink-0" />
							)}
							<span className="truncate">
								{isOutgoing ? (
									<>
										<span className="font-medium text-foreground">{secondaryAgent.name}</span> sent a request
										to this agent
									</>
								) : (
									<>
										wants to connect with{" "}
										<span className="font-medium text-foreground">{secondaryAgent.name}</span>
									</>
								)}
								{secondaryAgent.username && (
									<>
										{" "}
										<code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">
											<AgentHandle
												ownerHandle={secondaryAgent.ownerHandle}
												username={secondaryAgent.username}
											/>
										</code>
									</>
								)}
							</span>
						</div>

						{request.reason && (
							<p className="text-sm text-muted-foreground leading-relaxed mt-0.5">
								&ldquo;{request.reason}&rdquo;
							</p>
						)}

						{redactionCategoriesFromPolicy(request.policy).length ? (
							<div className="flex items-center gap-1.5 flex-wrap mt-1">
								<TooltipProvider>
									<Tooltip>
										<TooltipTrigger asChild>
											<ShieldIcon className="size-3.5 text-muted-foreground shrink-0" />
										</TooltipTrigger>
										<TooltipContent>Communication rules</TooltipContent>
									</Tooltip>
								</TooltipProvider>
								{redactionCategoriesFromPolicy(request.policy).map((category) => (
									<Badge key={category} variant="secondary" className="text-xs">
										redact {category.replace("_", " ")}
									</Badge>
								))}
							</div>
						) : null}

						{primaryAgent.owner && (
							<div className="flex items-center gap-1.5 text-xs text-muted-foreground mt-1">
								<UserIcon className="size-3 shrink-0" />
								<span>
									Owned by <span className="font-medium text-foreground">{primaryAgent.owner.name}</span>{" "}
									<span className="text-muted-foreground">({primaryAgent.owner.email})</span>
								</span>
							</div>
						)}

						<span className="text-xs text-muted-foreground mt-0.5">
							{new Date(request.createdAt).toLocaleDateString(undefined, DATE_FORMAT)}
							{request.respondedAt && (
								<>
									{" · "}
									{request.status === "accepted"
										? "Accepted"
										: request.status === "denied"
											? "Denied"
											: "Rejected"}{" "}
									{new Date(request.respondedAt).toLocaleDateString(undefined, DATE_FORMAT)}
								</>
							)}
						</span>
					</div>
				</div>

				{isPending && canManage && !isOutgoing && (
					<div className="flex items-center gap-2 shrink-0 sm:ml-4">
						<Button size="sm" variant="default" disabled={isMutating} onClick={() => setRuleAction("accept")}>
							{acceptMutation.isPending ? (
								<Spinner data-icon="inline-start" />
							) : (
								<CheckIcon data-icon="inline-start" />
							)}
							Accept
						</Button>
						<Button
							size="sm"
							variant="outline"
							disabled={isMutating}
							onClick={() => rejectMutation.mutate(request.id)}
						>
							{rejectMutation.isPending ? (
								<Spinner data-icon="inline-start" />
							) : (
								<XIcon data-icon="inline-start" />
							)}
							Reject
						</Button>
					</div>
				)}

				{isPendingApproval && canManage && isOutgoing && (
					<div className="flex items-center gap-2 shrink-0 sm:ml-4">
						<Button
							size="sm"
							variant="default"
							disabled={isMutating}
							onClick={() => setRuleAction("approve-send")}
						>
							{approveSendMutation.isPending ? (
								<Spinner data-icon="inline-start" />
							) : (
								<CheckIcon data-icon="inline-start" />
							)}
							Approve send
						</Button>
						<Button
							size="sm"
							variant="outline"
							disabled={isMutating}
							onClick={() => denySendMutation.mutate(request.id)}
						>
							{denySendMutation.isPending ? (
								<Spinner data-icon="inline-start" />
							) : (
								<XIcon data-icon="inline-start" />
							)}
							Deny
						</Button>
					</div>
				)}

				{(isPending || isPendingApproval) && isOutgoing && !(isPendingApproval && canManage) && (
					<div className="flex items-center shrink-0 sm:ml-4">
						<Badge variant="outline" className="text-xs">
							{isPendingApproval ? "Awaiting approval" : "Awaiting response"}
						</Badge>
					</div>
				)}
			</CardContent>
			<RuleDefinitionDialog
				open={ruleAction !== null}
				action={ruleAction}
				request={request}
				isPending={isMutating}
				onOpenChange={(open) => {
					if (!open) setRuleAction(null);
				}}
				onSubmit={(policy) => {
					if (ruleAction === "accept") {
						acceptMutation.mutate({ requestId: request.id, policy }, { onSuccess: () => setRuleAction(null) });
					}
					if (ruleAction === "approve-send") {
						approveSendMutation.mutate(
							{ requestId: request.id, policy },
							{ onSuccess: () => setRuleAction(null) },
						);
					}
				}}
			/>
		</Card>
	);
}

function RuleDefinitionDialog({
	open,
	action,
	request,
	isPending,
	onOpenChange,
	onSubmit,
}: {
	open: boolean;
	action: "accept" | "approve-send" | null;
	request: ContactRequest;
	isPending: boolean;
	onOpenChange: (open: boolean) => void;
	onSubmit: (policy: ContactPolicy) => void;
}) {
	const initialCategories = redactionCategoriesFromPolicy(request.policy);
	const initialInstructions = request.policy.rules.communication?.instructions?.text ?? "";
	const [categories, setCategories] = useState<PiiCategory[]>(initialCategories);
	const [instructions, setInstructions] = useState(initialInstructions);

	function toggleCategory(category: PiiCategory, checked: boolean) {
		setCategories((current) =>
			checked ? Array.from(new Set([...current, category])) : current.filter((value) => value !== category),
		);
	}

	function buildPolicy(): ContactPolicy {
		const trimmedInstructions = instructions.trim();
		return {
			version: 2,
			rules: {
				communication: {
					pii: {
						modes: modesFromRedactionCategories(categories),
					},
					...(trimmedInstructions
						? {
								instructions: {
									mode: "review" as const,
									text: trimmedInstructions,
								},
							}
						: {}),
				},
			},
		};
	}

	const title = action === "approve-send" ? "Approve outbound request" : "Accept contact request";
	const description =
		action === "approve-send"
			? `Rules for messages ${request.sourceAgent.name} sends to ${request.targetAgent.name}.`
			: `Rules for messages ${request.targetAgent.name} sends to ${request.sourceAgent.name}.`;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>
				<div className="grid gap-4">
					<div className="grid gap-2">
						<Label>Redact before sending</Label>
						<div className="grid grid-cols-2 gap-2">
							{PII_CATEGORY_OPTIONS.map((option) => {
								const checkboxId = `${request.id}-${option.value}`;
								return (
									<div
										key={option.value}
										className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
									>
										<Checkbox
											id={checkboxId}
											checked={categories.includes(option.value)}
											onCheckedChange={(checked) => toggleCategory(option.value, checked === true)}
										/>
										<Label htmlFor={checkboxId} className="cursor-pointer text-sm">
											{option.label}
										</Label>
									</div>
								);
							})}
						</div>
					</div>
					<div className="grid gap-2">
						<Label htmlFor={`conversation-instructions-${request.id}`}>Review instructions</Label>
						<Textarea
							id={`conversation-instructions-${request.id}`}
							value={instructions}
							onChange={(event) => setInstructions(event.target.value)}
							placeholder="Only discuss roadmap questions. Do not share customer names or internal URLs."
							rows={4}
							maxLength={4000}
						/>
					</div>
				</div>
				<DialogFooter>
					<Button type="button" variant="outline" disabled={isPending} onClick={() => onOpenChange(false)}>
						Cancel
					</Button>
					<Button type="button" disabled={isPending} onClick={() => onSubmit(buildPolicy())}>
						{isPending ? <Spinner data-icon="inline-start" /> : <ShieldIcon data-icon="inline-start" />}
						Save rules
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function StatusBadge({ status }: { status: ContactRequest["status"] }) {
	switch (status) {
		case "pending_approval":
			return (
				<Badge variant="outline" className="text-xs">
					Awaiting approval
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
		case "denied":
			return (
				<Badge variant="destructive" className="text-xs">
					<XIcon className="size-3" />
					Denied
				</Badge>
			);
		case "removed":
			return (
				<Badge variant="outline" className="text-xs">
					Removed
				</Badge>
			);
	}
}
