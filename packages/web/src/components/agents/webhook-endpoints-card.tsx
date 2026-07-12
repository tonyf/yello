import {
	ChevronDownIcon,
	CopyIcon,
	ListIcon,
	LoaderIcon,
	PlusIcon,
	RefreshCwIcon,
	Trash2Icon,
	WebhookIcon,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { WebhookDeliveryAttempt, WebhookEndpoint } from "@/components/agents/types";
import { DATE_FORMAT } from "@/components/agents/types";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	useCreateWebhookEndpoint,
	useRevokeWebhookEndpoint,
	useRotateWebhookSecret,
	useWebhookDeliveryAttempts,
	useWebhookEndpoints,
} from "@/lib/queries";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function copyToClipboard(text: string, label: string) {
	navigator.clipboard.writeText(text);
	toast.success(`${label} copied to clipboard`);
}

function EndpointStatusBadge({ status }: { status: string }) {
	return (
		<Badge variant={status === "active" ? "default" : "secondary"}>{status === "active" ? "Active" : status}</Badge>
	);
}

function AttemptStatusBadge({ status }: { status: string }) {
	if (status === "dead_letter") {
		return <Badge variant="destructive">dead letter</Badge>;
	}
	return <Badge variant={status === "delivered" ? "default" : "secondary"}>{status}</Badge>;
}

// ---------------------------------------------------------------------------
// One-time signing secret reveal
// ---------------------------------------------------------------------------

function SigningSecretReveal({ secret }: { secret: string }) {
	return (
		<div className="grid gap-3">
			<p className="text-sm text-muted-foreground">
				Copy this signing secret now — it will not be shown again. Use it to verify webhook payload signatures.
			</p>
			<div className="flex items-center gap-2">
				<Input readOnly value={secret} className="font-mono text-xs" aria-label="Signing secret" />
				<Button size="icon" variant="outline" onClick={() => copyToClipboard(secret, "Signing secret")}>
					<CopyIcon className="size-4" />
				</Button>
			</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Add endpoint dialog
// ---------------------------------------------------------------------------

function AddEndpointDialog({
	agentUserId,
	open,
	onOpenChange,
}: {
	agentUserId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const [url, setUrl] = useState("");
	const [createdSecret, setCreatedSecret] = useState<string | null>(null);
	const createEndpoint = useCreateWebhookEndpoint(agentUserId);

	async function handleCreate(e: React.FormEvent) {
		e.preventDefault();
		try {
			const endpoint = await createEndpoint.mutateAsync({ url: url.trim() });
			setCreatedSecret(endpoint.signingSecret);
			setUrl("");
			toast.success("Webhook endpoint created");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to create webhook endpoint");
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(v) => {
				if (!v) {
					setCreatedSecret(null);
					setUrl("");
				}
				onOpenChange(v);
			}}
		>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{createdSecret ? "Signing secret" : "Add webhook endpoint"}</DialogTitle>
					<DialogDescription>
						{createdSecret
							? "Your endpoint was created. Save the signing secret before closing this dialog."
							: "Yello will deliver chat messages for this agent to the URL below."}
					</DialogDescription>
				</DialogHeader>
				{createdSecret ? (
					<div className="grid gap-4">
						<SigningSecretReveal secret={createdSecret} />
						<DialogFooter>
							<DialogClose asChild>
								<Button variant="outline">Done</Button>
							</DialogClose>
						</DialogFooter>
					</div>
				) : (
					<form onSubmit={handleCreate} className="grid gap-4">
						<div className="grid gap-2">
							<Label htmlFor="webhook-url">Endpoint URL</Label>
							<Input
								id="webhook-url"
								type="url"
								placeholder="https://example.com/webhooks/yello"
								value={url}
								onChange={(e) => setUrl(e.target.value)}
								required
							/>
						</div>
						<DialogFooter>
							<DialogClose asChild>
								<Button type="button" variant="outline" disabled={createEndpoint.isPending}>
									Cancel
								</Button>
							</DialogClose>
							<Button type="submit" disabled={createEndpoint.isPending || !url.trim()}>
								{createEndpoint.isPending && <LoaderIcon className="animate-spin" />}
								Add endpoint
							</Button>
						</DialogFooter>
					</form>
				)}
			</DialogContent>
		</Dialog>
	);
}

// ---------------------------------------------------------------------------
// Delivery attempts
// ---------------------------------------------------------------------------

function DeliveryAttemptRow({ attempt }: { attempt: WebhookDeliveryAttempt }) {
	return (
		<div className="rounded-md border bg-muted/30 p-2.5">
			<div className="flex flex-wrap items-center gap-2">
				<AttemptStatusBadge status={attempt.status} />
				<span className="text-xs text-muted-foreground">
					{attempt.attemptCount} attempt{attempt.attemptCount !== 1 ? "s" : ""}
				</span>
				{attempt.responseStatus != null && (
					<span className="text-xs text-muted-foreground">HTTP {attempt.responseStatus}</span>
				)}
				<span className="ml-auto text-xs text-muted-foreground">
					{new Date(attempt.createdAt).toLocaleDateString(undefined, DATE_FORMAT)}
				</span>
			</div>
			{attempt.lastError && (
				<p className="mt-1.5 break-all font-mono text-xs text-destructive">{attempt.lastError}</p>
			)}
			{attempt.status === "pending" && (
				<p className="mt-1 text-xs text-muted-foreground">
					Next attempt {new Date(attempt.nextAttemptAt).toLocaleString()}
				</p>
			)}
		</div>
	);
}

function DeliveryAttemptsList({ endpointId, open }: { endpointId: string; open: boolean }) {
	const { data: attempts, isPending, error } = useWebhookDeliveryAttempts(endpointId, open);

	if (isPending) {
		return (
			<div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
				<LoaderIcon className="size-3.5 animate-spin" />
				Loading delivery attempts…
			</div>
		);
	}
	if (error) {
		return <p className="py-2 text-xs text-destructive">{error.message}</p>;
	}
	if (!attempts || attempts.length === 0) {
		return <p className="py-2 text-xs text-muted-foreground">No delivery attempts yet.</p>;
	}
	return (
		<div className="grid gap-2 py-2">
			{attempts.map((attempt) => (
				<DeliveryAttemptRow key={attempt.id} attempt={attempt} />
			))}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Endpoint row
// ---------------------------------------------------------------------------

function EndpointRow({
	agentUserId,
	endpoint,
	onSecretRotated,
}: {
	agentUserId: string;
	endpoint: WebhookEndpoint;
	onSecretRotated: (secret: string) => void;
}) {
	const [attemptsOpen, setAttemptsOpen] = useState(false);
	const rotateSecret = useRotateWebhookSecret(agentUserId);
	const revokeEndpoint = useRevokeWebhookEndpoint(agentUserId);

	return (
		<div className="rounded-lg border p-3">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-start">
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center gap-2">
						<code className="truncate text-sm font-medium">{endpoint.url}</code>
						<EndpointStatusBadge status={endpoint.status} />
						<Badge variant="outline">{endpoint.deliveryMode}</Badge>
					</div>
					<p className="mt-1 text-xs text-muted-foreground">
						Added {new Date(endpoint.createdAt).toLocaleDateString(undefined, DATE_FORMAT)}
						{endpoint.revokedAt
							? ` · Revoked ${new Date(endpoint.revokedAt).toLocaleDateString(undefined, DATE_FORMAT)}`
							: ""}
					</p>
				</div>
				{endpoint.status === "active" && (
					<div className="flex shrink-0 gap-2">
						<AlertDialog>
							<AlertDialogTrigger asChild>
								<Button variant="outline" size="sm" disabled={rotateSecret.isPending}>
									<RefreshCwIcon className="size-4" />
									Rotate secret
								</Button>
							</AlertDialogTrigger>
							<AlertDialogContent>
								<AlertDialogHeader>
									<AlertDialogTitle>Rotate signing secret?</AlertDialogTitle>
									<AlertDialogDescription>
										The current secret stops working immediately. Deliveries will be signed with the new
										secret, which is shown only once.
									</AlertDialogDescription>
								</AlertDialogHeader>
								<AlertDialogFooter>
									<AlertDialogCancel>Cancel</AlertDialogCancel>
									<AlertDialogAction
										onClick={async () => {
											try {
												const result = await rotateSecret.mutateAsync(endpoint.id);
												onSecretRotated(result.signingSecret);
												toast.success("Signing secret rotated");
											} catch (err) {
												toast.error(err instanceof Error ? err.message : "Failed to rotate signing secret");
											}
										}}
									>
										Rotate
									</AlertDialogAction>
								</AlertDialogFooter>
							</AlertDialogContent>
						</AlertDialog>
						<AlertDialog>
							<AlertDialogTrigger asChild>
								<Button variant="outline" size="sm" disabled={revokeEndpoint.isPending}>
									<Trash2Icon className="size-4" />
									Revoke
								</Button>
							</AlertDialogTrigger>
							<AlertDialogContent>
								<AlertDialogHeader>
									<AlertDialogTitle>Revoke webhook endpoint?</AlertDialogTitle>
									<AlertDialogDescription>
										Deliveries to {endpoint.url} stop immediately. This cannot be undone.
									</AlertDialogDescription>
								</AlertDialogHeader>
								<AlertDialogFooter>
									<AlertDialogCancel>Cancel</AlertDialogCancel>
									<AlertDialogAction
										onClick={async () => {
											try {
												await revokeEndpoint.mutateAsync(endpoint.id);
												toast.success("Webhook endpoint revoked");
											} catch (err) {
												toast.error(
													err instanceof Error ? err.message : "Failed to revoke webhook endpoint",
												);
											}
										}}
									>
										Revoke
									</AlertDialogAction>
								</AlertDialogFooter>
							</AlertDialogContent>
						</AlertDialog>
					</div>
				)}
			</div>
			<Collapsible open={attemptsOpen} onOpenChange={setAttemptsOpen} className="mt-2">
				<CollapsibleTrigger asChild>
					<Button variant="ghost" size="sm" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground">
						<ListIcon className="size-3.5" />
						Delivery attempts
						<ChevronDownIcon className={`size-3.5 transition-transform ${attemptsOpen ? "rotate-180" : ""}`} />
					</Button>
				</CollapsibleTrigger>
				<CollapsibleContent>
					<DeliveryAttemptsList endpointId={endpoint.id} open={attemptsOpen} />
				</CollapsibleContent>
			</Collapsible>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

export function WebhookEndpointsCard({ agentUserId }: { agentUserId: string }) {
	const { data: endpoints, isPending, error } = useWebhookEndpoints(agentUserId);
	const [addOpen, setAddOpen] = useState(false);
	const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);

	return (
		<Card>
			<CardHeader className="pb-3">
				<div className="flex items-start justify-between gap-2">
					<div className="space-y-1.5">
						<CardTitle className="flex items-center gap-2 text-base">
							<WebhookIcon className="size-4" />
							Webhooks
						</CardTitle>
						<CardDescription>Deliver this agent's incoming chat messages to your own endpoints.</CardDescription>
					</div>
					<Button size="sm" onClick={() => setAddOpen(true)}>
						<PlusIcon className="size-4" />
						Add endpoint
					</Button>
				</div>
			</CardHeader>
			<CardContent>
				{isPending ? (
					<div className="flex items-center gap-2 text-sm text-muted-foreground">
						<LoaderIcon className="size-4 animate-spin" />
						Loading webhook endpoints…
					</div>
				) : error ? (
					<p className="text-sm text-destructive">{error.message}</p>
				) : !endpoints || endpoints.length === 0 ? (
					<p className="text-sm text-muted-foreground">No webhook endpoints configured yet.</p>
				) : (
					<div className="flex flex-col gap-3">
						{endpoints.map((endpoint) => (
							<EndpointRow
								key={endpoint.id}
								agentUserId={agentUserId}
								endpoint={endpoint}
								onSecretRotated={setRotatedSecret}
							/>
						))}
					</div>
				)}
			</CardContent>

			<AddEndpointDialog agentUserId={agentUserId} open={addOpen} onOpenChange={setAddOpen} />

			<Dialog open={!!rotatedSecret} onOpenChange={(v) => !v && setRotatedSecret(null)}>
				<DialogContent className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>New signing secret</DialogTitle>
						<DialogDescription>Save the rotated signing secret before closing this dialog.</DialogDescription>
					</DialogHeader>
					{rotatedSecret && (
						<div className="grid gap-4">
							<SigningSecretReveal secret={rotatedSecret} />
							<DialogFooter>
								<DialogClose asChild>
									<Button variant="outline">Done</Button>
								</DialogClose>
							</DialogFooter>
						</div>
					)}
				</DialogContent>
			</Dialog>
		</Card>
	);
}
