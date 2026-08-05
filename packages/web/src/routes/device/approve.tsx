import { createFileRoute, redirect } from "@tanstack/react-router";
import { Bot, CheckCircle2, Loader2, ShieldCheck, XCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { authClient } from "@/lib/auth-client";
import { usePendingAgentAuth, useResolveAgentAuthRequest } from "@/lib/queries";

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
	const pending = usePendingAgentAuth(agent_id);
	const resolve = useResolveAgentAuthRequest();

	const [state, setState] = useState<ApprovalState>("idle");
	const [errorMsg, setErrorMsg] = useState("");

	// Approval grants the capabilities the runtime requested at registration.
	const requestedCapabilities = useMemo(() => {
		const grants = pending.data?.agent_capability_grants ?? [];
		const requested = grants
			.filter((grant) => grant.status === "pending")
			.map((grant) => grant.capability)
			.filter((capability): capability is string => !!capability);
		if (requested.length > 0) return requested;
		return grants.map((grant) => grant.capability).filter((capability): capability is string => !!capability);
	}, [pending.data?.agent_capability_grants]);

	async function handleDecision(action: "approve" | "deny") {
		if (!agent_id || !userCode) return;
		setState(action === "approve" ? "approving" : "denying");
		setErrorMsg("");
		try {
			await resolve.mutateAsync({
				agentId: agent_id,
				userCode,
				action,
				...(action === "approve" ? { capabilities: requestedCapabilities } : {}),
			});
			setState(action === "approve" ? "approved" : "denied");
			if (action === "approve") toast.success("Agent connected");
			else toast.info("Agent request denied");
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
						<CardTitle>Agent Connected</CardTitle>
						<CardDescription>
							The agent now belongs to your account and can act within its approved capabilities.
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
						<CardDescription>The agent request has been denied. You can close this page.</CardDescription>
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
					<h1 className="display text-2xl">Connect Agent</h1>
					<p className="max-w-md text-sm text-muted-foreground">
						Approving claims this agent for your account. It will only receive the capabilities listed below.
					</p>
				</div>

				<Card>
					<CardHeader>
						<CardTitle className="flex items-center gap-2 text-base">
							<Bot />
							Agent Authorization
						</CardTitle>
						<CardDescription>
							Signed in as {session.user.name} ({session.user.email})
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-4">
						{(!agent_id || !userCode) && (
							<div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
								This approval link is missing its agent id or device code.
							</div>
						)}

						{pending.isPending ? (
							<PendingSkeleton />
						) : pending.error ? (
							<div className="rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive">
								{pending.error.message}
							</div>
						) : pending.data ? (
							<div className="flex flex-col gap-3 rounded-lg border p-3">
								<div className="flex items-center justify-between gap-3">
									<div className="min-w-0">
										<p className="truncate text-sm font-medium">{pending.data.name}</p>
										<p className="text-xs text-muted-foreground">{pending.data.mode}</p>
									</div>
									<Badge variant="secondary">{pending.data.status}</Badge>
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
							onClick={() => void handleDecision("deny")}
							disabled={!agent_id || !userCode || state === "approving" || state === "denying"}
						>
							{state === "denying" && <Loader2 className="animate-spin" />}
							Deny
						</Button>
						<Button
							type="button"
							className="flex-1"
							onClick={() => void handleDecision("approve")}
							disabled={
								!agent_id || !userCode || pending.isPending || state === "approving" || state === "denying"
							}
						>
							{state === "approving" && <Loader2 className="animate-spin" />}
							{state === "approving" ? "Connecting..." : "Approve"}
						</Button>
					</CardFooter>
				</Card>
			</div>
		</CenteredLayout>
	);
}

function PendingSkeleton() {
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
