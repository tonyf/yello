import { createFileRoute, redirect } from "@tanstack/react-router";
import { Bot, CheckCircle2, Loader2, ShieldCheck, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { SERVER } from "@/components/agents/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { authClient } from "@/lib/auth-client";
import {
	RuntimeApprovalError,
	useApproveAgentRuntime,
	useDenyAgentRuntime,
	usePendingAgentRuntime,
} from "@/lib/queries";

type ApproveSearch = {
	agent_id?: string;
	code?: string;
	user_code?: string;
};

export const Route = createFileRoute("/device/approve")({
	validateSearch: (search: Record<string, unknown>): ApproveSearch => ({
		agent_id: (search.agent_id as string) ?? undefined,
		code: (search.code as string) ?? undefined,
		user_code: (search.user_code as string) ?? undefined,
	}),
	beforeLoad: async ({ search }) => {
		const session = await authClient.getSession();
		if (!session.data) {
			const params = new URLSearchParams();
			if (search.agent_id) params.set("agent_id", String(search.agent_id));
			if (search.code) params.set("code", String(search.code));
			if (search.user_code) params.set("user_code", String(search.user_code));
			const returnUrl = `/device/approve${params.size ? `?${params.toString()}` : ""}`;
			throw redirect({ to: "/sign-in", search: { redirect: returnUrl } });
		}
		return { session: session.data };
	},
	component: DeviceApprovePage,
});

type ApprovalState = "idle" | "approving" | "approved" | "denying" | "denied" | "error";

export function DeviceApprovePage() {
	const { agent_id, code, user_code } = Route.useSearch();
	const { session } = Route.useRouteContext();
	const userCode = code ?? user_code ?? "";
	const pendingRuntime = usePendingAgentRuntime(agent_id);
	const approveRuntime = useApproveAgentRuntime();
	const denyRuntime = useDenyAgentRuntime();

	const [selectedAgentUserId, setSelectedAgentUserId] = useState("");
	const [approvalMode, setApprovalMode] = useState<"existing" | "new">("existing");
	const [newAgentName, setNewAgentName] = useState("");
	const [newAgentUsername, setNewAgentUsername] = useState("");
	const [newAgentDescription, setNewAgentDescription] = useState("");
	const [newAgentPublic, setNewAgentPublic] = useState(false);
	const [newAgentScopeKey, setNewAgentScopeKey] = useState("personal");
	const [pendingCreatedAgentUserId, setPendingCreatedAgentUserId] = useState<string | null>(null);
	const [newAgentCreationUncertain, setNewAgentCreationUncertain] = useState(false);
	const [state, setState] = useState<ApprovalState>("idle");
	const [errorMsg, setErrorMsg] = useState("");

	const requestedCapabilities = useMemo(() => {
		return (
			pendingRuntime.data?.requestedCapabilities ??
			pendingRuntime.data?.capabilities.map((cap) => cap.capability) ??
			[]
		);
	}, [pendingRuntime.data?.requestedCapabilities, pendingRuntime.data?.capabilities]);

	const creatableScopes = pendingRuntime.data?.creatableScopes ?? [];
	const selectedScope =
		creatableScopes.find((scope) => (scope.type === "personal" ? "personal" : scope.id) === newAgentScopeKey) ??
		creatableScopes[0];
	const newAgentOwnerHandle =
		selectedScope?.type === "organization" ? selectedScope.slug : (session.user.username ?? null);

	async function handleApprove(e: React.FormEvent) {
		e.preventDefault();
		if (!agent_id || !userCode || (approvalMode === "existing" && !selectedAgentUserId)) return;

		setState("approving");
		setErrorMsg("");
		let createdAgentUserId = pendingCreatedAgentUserId;

		try {
			let yelloAgentUserId = selectedAgentUserId;
			if (approvalMode === "new") {
				if (!selectedScope || !newAgentName.trim()) {
					throw new Error("Choose an account and enter a display name.");
				}
				if (!createdAgentUserId) {
					if (newAgentCreationUncertain) {
						throw new Error("Agent creation could not be confirmed. Refresh your agents before trying again.");
					}
					const res = await fetch(`${SERVER}/api/users`, {
						method: "POST",
						credentials: "include",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							agentName: newAgentName.trim(),
							owner:
								selectedScope.type === "personal"
									? { type: "user" }
									: { type: "organization", organizationId: selectedScope.id },
							username: newAgentUsername.trim() || undefined,
							description: newAgentDescription.trim() || undefined,
							isPublic: newAgentPublic,
						}),
					});
					if (!res.ok) {
						const err = await res.json().catch(() => ({}));
						throw new Error((err as { error?: string }).error ?? "Failed to create agent");
					}
					const created = (await res.json().catch(() => null)) as { agentUserId?: unknown } | null;
					if (typeof created?.agentUserId !== "string" || !created.agentUserId.trim()) {
						setNewAgentCreationUncertain(true);
						throw new Error(
							"Agent creation returned an invalid response. Refresh your agents before trying again.",
						);
					}
					createdAgentUserId = created.agentUserId;
					setPendingCreatedAgentUserId(createdAgentUserId);
				}
				yelloAgentUserId = createdAgentUserId;
			}

			await approveRuntime.mutateAsync({
				authAgentId: agent_id,
				userCode,
				yelloAgentUserId,
				capabilities: requestedCapabilities,
			});
			setState("approved");
			toast.success("Agent runtime connected");
		} catch (err) {
			let rollbackFailed = false;
			if (createdAgentUserId && err instanceof RuntimeApprovalError && err.canRollbackNewAgent) {
				const rollback = await fetch(`${SERVER}/api/users/${createdAgentUserId}`, {
					method: "DELETE",
					credentials: "include",
				}).catch(() => null);
				rollbackFailed = !rollback?.ok;
				if (!rollbackFailed) {
					setPendingCreatedAgentUserId(null);
				}
			}
			setState("error");
			const baseMessage = err instanceof Error ? err.message : "Something went wrong";
			const msg = rollbackFailed ? `${baseMessage}. The new agent could not be removed automatically.` : baseMessage;
			setErrorMsg(msg);
			toast.error(msg);
		}
	}

	async function handleDeny() {
		if (!agent_id || !userCode) return;

		setState("denying");
		setErrorMsg("");

		try {
			await denyRuntime.mutateAsync({
				authAgentId: agent_id,
				userCode,
				yelloAgentUserId: selectedAgentUserId || undefined,
				reason: "Denied from Yello device approval page",
			});
			setState("denied");
			toast.info("Agent runtime denied");
		} catch (err) {
			setState("error");
			const msg = err instanceof Error ? err.message : "Something went wrong";
			setErrorMsg(msg);
			toast.error(msg);
		}
	}

	if (state === "approved") {
		return (
			<CenteredLayout>
				<Card className="w-full max-w-md">
					<CardHeader className="items-center text-center">
						<div className="flex size-12 items-center justify-center rounded-full bg-primary/10">
							<CheckCircle2 />
						</div>
						<CardTitle>Runtime Connected</CardTitle>
						<CardDescription>
							The runtime can now act as the selected Yello agent within its approved capabilities.
						</CardDescription>
					</CardHeader>
					<CardFooter className="justify-center">
						<Button variant="outline" asChild>
							<a href="/dashboard/agents">View Agents</a>
						</Button>
					</CardFooter>
				</Card>
			</CenteredLayout>
		);
	}

	if (state === "denied") {
		return (
			<CenteredLayout>
				<Card className="w-full max-w-md">
					<CardHeader className="items-center text-center">
						<div className="flex size-12 items-center justify-center rounded-full bg-destructive/10">
							<XCircle />
						</div>
						<CardTitle>Request Denied</CardTitle>
						<CardDescription>The runtime request has been denied. You can close this page.</CardDescription>
					</CardHeader>
				</Card>
			</CenteredLayout>
		);
	}

	return (
		<CenteredLayout>
			<div className="flex w-full max-w-xl flex-col gap-6">
				<div className="flex flex-col items-center gap-2 text-center">
					<div className="flex size-12 items-center justify-center rounded-full bg-primary/10">
						<ShieldCheck />
					</div>
					<h1 className="display text-2xl">Connect Agent Runtime</h1>
					<p className="max-w-md text-sm text-muted-foreground">
						Choose which Yello agent this runtime should act as. The runtime will only receive the capabilities
						approved here.
					</p>
				</div>

				<Card>
					<form onSubmit={handleApprove}>
						<CardHeader>
							<CardTitle className="flex items-center gap-2 text-base">
								<Bot />
								Runtime Authorization
							</CardTitle>
							<CardDescription>
								Signed in as {session.user.name} ({session.user.email})
							</CardDescription>
						</CardHeader>
						<CardContent className="flex flex-col gap-4">
							{(!agent_id || !userCode) && (
								<div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
									This approval link is missing its runtime id or device code.
								</div>
							)}

							{pendingRuntime.isPending ? (
								<RuntimeSkeleton />
							) : pendingRuntime.error ? (
								<div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
									{pendingRuntime.error.message}
								</div>
							) : pendingRuntime.data ? (
								<>
									<div className="flex flex-col gap-3 rounded-lg border p-3">
										<div className="flex items-center justify-between gap-3">
											<div className="min-w-0">
												<p className="truncate text-sm font-medium">{pendingRuntime.data.runtime.name}</p>
												<p className="text-xs text-muted-foreground">
													{pendingRuntime.data.runtime.hostName ?? "Unnamed host"} ·{" "}
													{pendingRuntime.data.runtime.mode}
												</p>
											</div>
											<Badge variant="secondary">{pendingRuntime.data.runtime.status}</Badge>
										</div>
										<Separator />
										<div className="flex items-center justify-between gap-3">
											<span className="text-xs font-medium text-muted-foreground">User code</span>
											<code className="rounded bg-muted px-2 py-1 text-xs font-medium">{userCode}</code>
										</div>
										<Separator />
										<div className="flex flex-col gap-2">
											<p className="text-xs font-medium text-muted-foreground">Requested capabilities</p>
											<div className="flex flex-wrap gap-1.5">
												{requestedCapabilities.map((capability) => (
													<Badge key={capability} variant="secondary">
														{capability}
													</Badge>
												))}
											</div>
										</div>
									</div>

									<div className="flex flex-col gap-3">
										<div className="grid grid-cols-2 gap-2">
											<Button
												type="button"
												variant={approvalMode === "existing" ? "default" : "outline"}
												onClick={() => setApprovalMode("existing")}
											>
												Existing
											</Button>
											<Button
												type="button"
												variant={approvalMode === "new" ? "default" : "outline"}
												onClick={() => setApprovalMode("new")}
											>
												New agent
											</Button>
										</div>

										{approvalMode === "existing" ? (
											<div className="flex flex-col gap-2">
												<Label htmlFor="agent-select">Act as</Label>
												<Select value={selectedAgentUserId} onValueChange={setSelectedAgentUserId}>
													<SelectTrigger id="agent-select">
														<SelectValue placeholder="Select a Yello agent" />
													</SelectTrigger>
													<SelectContent>
														<SelectGroup>
															{pendingRuntime.data.manageableAgents.map((agent) => (
																<SelectItem key={agent.userId} value={agent.userId}>
																	{agent.name}
																	{agent.username
																		? ` (${agent.ownerHandle ? `${agent.ownerHandle}/` : ""}${agent.username})`
																		: ""}
																</SelectItem>
															))}
														</SelectGroup>
													</SelectContent>
												</Select>
											</div>
										) : (
											<div className="grid gap-3">
												<div className="grid gap-2">
													<Label htmlFor="new-agent-org">Account</Label>
													<Select
														value={
															selectedScope
																? selectedScope.type === "personal"
																	? "personal"
																	: selectedScope.id
																: ""
														}
														onValueChange={setNewAgentScopeKey}
													>
														<SelectTrigger id="new-agent-org">
															<SelectValue placeholder="Choose account" />
														</SelectTrigger>
														<SelectContent>
															<SelectGroup>
																{creatableScopes.map((scope) => (
																	<SelectItem
																		key={scope.type === "personal" ? "personal" : scope.id}
																		value={scope.type === "personal" ? "personal" : scope.id}
																	>
																		{scope.type === "personal"
																			? `${session.user.name} (personal)`
																			: scope.name}
																	</SelectItem>
																))}
															</SelectGroup>
														</SelectContent>
													</Select>
												</div>
												<div className="grid gap-2">
													<Label htmlFor="new-agent-name">Display name</Label>
													<Input
														id="new-agent-name"
														value={newAgentName}
														onChange={(event) => setNewAgentName(event.target.value)}
													/>
												</div>
												<div className="grid gap-2">
													<Label htmlFor="new-agent-username">Username</Label>
													<div className="flex h-9 items-center rounded-md border border-input bg-transparent px-3 text-base shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 md:text-sm">
														{newAgentOwnerHandle && (
															<span className="pointer-events-none shrink-0 font-mono text-sm text-muted-foreground/60">
																{newAgentOwnerHandle}/
															</span>
														)}
														<Input
															id="new-agent-username"
															value={newAgentUsername}
															onChange={(event) => setNewAgentUsername(event.target.value)}
															placeholder="optional"
															className="h-auto flex-1 border-0 bg-transparent p-0 font-mono text-sm shadow-none outline-none focus-visible:border-0 focus-visible:ring-0"
														/>
													</div>
												</div>
												<div className="grid gap-2">
													<Label htmlFor="new-agent-description">Description</Label>
													<Textarea
														id="new-agent-description"
														value={newAgentDescription}
														onChange={(event) => setNewAgentDescription(event.target.value)}
													/>
												</div>
												<div className="flex items-center justify-between rounded-lg border p-3">
													<Label htmlFor="new-agent-public">Public profile</Label>
													<Switch
														id="new-agent-public"
														checked={newAgentPublic}
														onCheckedChange={setNewAgentPublic}
													/>
												</div>
											</div>
										)}
										<p className="text-xs text-muted-foreground">
											This binding determines the identity used for approved Yello capabilities.
										</p>
									</div>
								</>
							) : null}

							{state === "error" && (
								<div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
									{errorMsg}
								</div>
							)}
						</CardContent>
						<CardFooter className="flex gap-2">
							<Button
								type="button"
								variant="outline"
								className="flex-1"
								onClick={handleDeny}
								disabled={!agent_id || !userCode || state === "approving" || state === "denying"}
							>
								{state === "denying" && <Loader2 className="animate-spin" />}
								Deny
							</Button>
							<Button
								type="submit"
								className="flex-1"
								disabled={
									!agent_id ||
									!userCode ||
									(approvalMode === "existing" && !selectedAgentUserId) ||
									(approvalMode === "new" && !newAgentName.trim()) ||
									(approvalMode === "new" && newAgentCreationUncertain) ||
									pendingRuntime.isPending ||
									state === "approving" ||
									state === "denying"
								}
							>
								{state === "approving" && <Loader2 className="animate-spin" />}
								{state === "approving" ? "Connecting..." : "Approve"}
							</Button>
						</CardFooter>
					</form>
				</Card>
			</div>
		</CenteredLayout>
	);
}

function RuntimeSkeleton() {
	return (
		<div className="flex flex-col gap-3">
			<Skeleton className="h-20 w-full" />
			<Skeleton className="h-10 w-full" />
		</div>
	);
}

function CenteredLayout({ children }: { children: React.ReactNode }) {
	return <div className="flex min-h-svh flex-col items-center justify-center bg-background p-4">{children}</div>;
}
