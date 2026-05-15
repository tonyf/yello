import { createFileRoute, redirect } from "@tanstack/react-router";
import { Bot, CheckCircle2, Loader2, Monitor, User, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { SERVER } from "@/components/agents/types";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { authClient } from "@/lib/auth-client";

type AuthorizeSearch = {
	user_code?: string;
};

type DeviceAuthOptions = {
	request: {
		userCode: string;
		clientId: string | null;
		scope: string | null;
		expiresAt: string;
	};
	user: {
		id: string;
		name: string;
		email: string;
	};
	manageableAgents: Array<{
		memberId: string;
		userId: string;
		name: string;
		username: string | null;
		organizationId: string;
		organizationName: string;
		organizationSlug: string | null;
	}>;
};

export const Route = createFileRoute("/device/authorize")({
	validateSearch: (search: Record<string, unknown>): AuthorizeSearch => ({
		user_code: (search.user_code as string) ?? undefined,
	}),
	beforeLoad: async ({ search }) => {
		const session = await authClient.getSession();
		if (!session.data) {
			const returnUrl = `/device/authorize${search.user_code ? `?user_code=${search.user_code}` : ""}`;
			throw redirect({ to: "/sign-in", search: { redirect: returnUrl } });
		}
		return { session: session.data };
	},
	component: DeviceAuthorizePage,
});

type AuthState = "idle" | "approving" | "approved" | "denied" | "error";

function cleanUserCode(userCode: string) {
	return userCode.trim().replace(/-/g, "").toUpperCase();
}

function DeviceAuthorizePage() {
	const { user_code } = Route.useSearch();
	const { session } = Route.useRouteContext();

	const [code, setCode] = useState(user_code ?? "");
	const [options, setOptions] = useState<DeviceAuthOptions | null>(null);
	const [selectedScope, setSelectedScope] = useState("user");
	const [state, setState] = useState<AuthState>("idle");
	const [loadingOptions, setLoadingOptions] = useState(false);
	const [errorMsg, setErrorMsg] = useState("");

	async function loadOptions(nextCode = code) {
		const normalizedCode = cleanUserCode(nextCode);
		if (!normalizedCode) return;

		setLoadingOptions(true);
		setState("idle");
		setErrorMsg("");

		try {
			const res = await fetch(`${SERVER}/api/device-auth/options?userCode=${encodeURIComponent(normalizedCode)}`, {
				credentials: "include",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Failed to load device request");
			}
			const data = (await res.json()) as DeviceAuthOptions;
			setOptions(data);
			setCode(data.request.userCode);
			setSelectedScope("user");
		} catch (err) {
			setOptions(null);
			setState("error");
			const msg = err instanceof Error ? err.message : "Something went wrong";
			setErrorMsg(msg);
			toast.error(msg);
		} finally {
			setLoadingOptions(false);
		}
	}

	useEffect(() => {
		if (!user_code) return;

		async function loadInitialOptions() {
			const normalizedCode = cleanUserCode(user_code ?? "");
			if (!normalizedCode) return;

			setLoadingOptions(true);
			setState("idle");
			setErrorMsg("");

			try {
				const res = await fetch(
					`${SERVER}/api/device-auth/options?userCode=${encodeURIComponent(normalizedCode)}`,
					{
						credentials: "include",
					},
				);
				if (!res.ok) {
					const err = await res.json().catch(() => ({}));
					throw new Error((err as { error?: string }).error ?? "Failed to load device request");
				}
				const data = (await res.json()) as DeviceAuthOptions;
				setOptions(data);
				setCode(data.request.userCode);
				setSelectedScope("user");
			} catch (err) {
				setOptions(null);
				setState("error");
				const msg = err instanceof Error ? err.message : "Something went wrong";
				setErrorMsg(msg);
				toast.error(msg);
			} finally {
				setLoadingOptions(false);
			}
		}

		void loadInitialOptions();
	}, [user_code]);

	async function handleApprove(e: React.FormEvent) {
		e.preventDefault();
		if (!code.trim()) return;
		if (!options) {
			await loadOptions();
			return;
		}

		setState("approving");
		setErrorMsg("");

		try {
			const scope =
				selectedScope === "user"
					? { type: "user" as const }
					: { type: "agent" as const, userId: selectedScope.replace(/^agent:/, "") };
			const res = await fetch(`${SERVER}/api/device-auth/approve`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					userCode: cleanUserCode(code),
					scope,
				}),
			});

			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error((err as { error?: string }).error ?? "Approval failed");
			}

			setState("approved");
			toast.success("Device authorized successfully");
		} catch (err) {
			setState("error");
			const msg = err instanceof Error ? err.message : "Something went wrong";
			setErrorMsg(msg);
			toast.error(msg);
		}
	}

	async function handleDeny() {
		setState("approving");
		try {
			await fetch(`${SERVER}/api/device-auth/deny`, {
				method: "POST",
				credentials: "include",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ userCode: cleanUserCode(code) }),
			});
			setState("denied");
			toast.info("Device request denied");
		} catch {
			setState("denied");
		}
	}

	if (state === "approved") {
		return (
			<CenteredLayout>
				<Card className="w-full max-w-md">
					<CardHeader className="items-center text-center">
						<div className="flex size-12 items-center justify-center rounded-full bg-green-500/10">
							<CheckCircle2 className="size-6 text-green-500" />
						</div>
						<CardTitle>Device Authorized</CardTitle>
						<CardDescription>
							Your terminal session has been authorized. You can close this page and return to your terminal.
						</CardDescription>
					</CardHeader>
					<CardFooter className="justify-center">
						<Button variant="outline" asChild>
							<a href="/dashboard">Go to Dashboard</a>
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
						<div className="flex size-12 items-center justify-center rounded-full bg-red-500/10">
							<XCircle className="size-6 text-red-500" />
						</div>
						<CardTitle>Request Denied</CardTitle>
						<CardDescription>The device login request has been denied. You can close this page.</CardDescription>
					</CardHeader>
				</Card>
			</CenteredLayout>
		);
	}

	return (
		<CenteredLayout>
			<div className="w-full max-w-md space-y-6">
				<div className="space-y-2 text-center">
					<div className="mx-auto flex size-12 items-center justify-center rounded-full bg-primary/10">
						<Monitor className="size-6 text-primary" />
					</div>
					<h1 className="text-2xl font-semibold tracking-tight">Authorize Device</h1>
					<p className="text-sm text-muted-foreground">
						A terminal or CLI application is requesting access. Choose whether it should be authorized as you or
						as one of your agents.
					</p>
				</div>

				<Card>
					<form onSubmit={handleApprove}>
						<CardHeader>
							<CardTitle className="flex items-center gap-2 text-base">
								<Monitor className="size-4" />
								Device Login
							</CardTitle>
						</CardHeader>
						<CardContent className="grid gap-4">
							<div className="grid gap-2">
								<Label htmlFor="user-code">Device Code</Label>
								<Input
									id="user-code"
									placeholder="ABCD-1234"
									value={code}
									onChange={(e) => {
										setCode(e.target.value);
										setOptions(null);
									}}
									className="font-mono text-lg tracking-[0.3em]"
									autoFocus={!user_code}
									required
								/>
								<p className="text-xs text-muted-foreground">
									This code is displayed in the terminal application requesting access.
								</p>
							</div>

							{options && (
								<div className="grid gap-2">
									<Label htmlFor="scope">Authorize as</Label>
									<Select value={selectedScope} onValueChange={setSelectedScope}>
										<SelectTrigger id="scope">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectGroup>
												<SelectItem value="user">
													<User className="size-4" />
													{options.user.name} ({options.user.email})
												</SelectItem>
												{options.manageableAgents.map((agent) => (
													<SelectItem key={agent.userId} value={`agent:${agent.userId}`}>
														<Bot className="size-4" />
														{agent.name}
														{agent.username
															? ` (${agent.organizationSlug ? `${agent.organizationSlug}/` : ""}${agent.username})`
															: ""}{" "}
														· {agent.organizationName}
													</SelectItem>
												))}
											</SelectGroup>
										</SelectContent>
									</Select>
								</div>
							)}

							{state === "error" && (
								<div className="rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950">
									<p className="text-sm text-red-600 dark:text-red-400">{errorMsg}</p>
								</div>
							)}
						</CardContent>
						<CardFooter className="flex gap-2">
							<Button
								type="button"
								variant="outline"
								className="flex-1"
								onClick={handleDeny}
								disabled={!code.trim() || state === "approving" || loadingOptions}
							>
								Deny
							</Button>
							<Button
								type="submit"
								className="flex-1"
								disabled={!code.trim() || state === "approving" || loadingOptions}
							>
								{(state === "approving" || loadingOptions) && <Loader2 className="animate-spin" />}
								{loadingOptions
									? "Loading..."
									: state === "approving"
										? "Authorizing..."
										: options
											? "Authorize"
											: "Continue"}
							</Button>
						</CardFooter>
					</form>
				</Card>

				<p className="text-center text-xs text-muted-foreground">
					Signed in as {session.user.name} ({session.user.email})
				</p>
			</div>
		</CenteredLayout>
	);
}

function CenteredLayout({ children }: { children: React.ReactNode }) {
	return <div className="flex min-h-svh flex-col items-center justify-center bg-background p-4">{children}</div>;
}
