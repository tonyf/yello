import { createFileRoute, redirect } from "@tanstack/react-router";
import { CheckCircle2, Monitor, TriangleAlert, XCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";

type AuthorizeSearch = {
	user_code?: string;
};

export const Route = createFileRoute("/device/authorize")({
	validateSearch: (search: Record<string, unknown>): AuthorizeSearch => ({
		user_code: (search.user_code as string) ?? undefined,
	}),
	beforeLoad: async ({ search }) => {
		const session = await authClient.getSession();
		if (!session.data) {
			const returnUrl = `/device/authorize${search.user_code ? `?user_code=${search.user_code}` : ""}`;
			throw redirect({ href: `/auth/redirect?redirectTo=${encodeURIComponent(returnUrl)}` });
		}
		return { session: session.data };
	},
	component: DeviceAuthorizePage,
});

type AuthState = "idle" | "approving" | "approved" | "denied" | "error";
type DeviceRequest = {
	status: string;
	client_id?: string | null;
	scope?: string | null;
};

function cleanUserCode(userCode: string) {
	return userCode.trim().replace(/-/g, "").toUpperCase();
}

function submitLabel(state: AuthState, loadingOptions: boolean, request: DeviceRequest | null): string {
	if (loadingOptions) return "Loading...";
	if (state === "approving") return "Authorizing...";
	return request ? "Authorize" : "Continue";
}

export function DeviceAuthorizePage() {
	const { user_code } = Route.useSearch();
	const { session } = Route.useRouteContext();

	const [code, setCode] = useState(user_code ?? "");
	const [request, setRequest] = useState<DeviceRequest | null>(null);
	const [state, setState] = useState<AuthState>("idle");
	const [loadingOptions, setLoadingOptions] = useState(false);
	const [errorMsg, setErrorMsg] = useState("");

	// GET /device validates the code and claims it for the signed-in user —
	// the plugin's approve endpoint requires that claim to have happened.
	const verifyCode = useCallback(async (nextCode: string) => {
		const normalizedCode = cleanUserCode(nextCode);
		if (!normalizedCode) return;

		setLoadingOptions(true);
		setState("idle");
		setErrorMsg("");

		const result = await authClient.device({ query: { user_code: normalizedCode } });
		setLoadingOptions(false);
		if (result.error || !result.data || result.data.status !== "pending") {
			setRequest(null);
			setState("error");
			const msg = result.error
				? (result.error.error_description ?? "Failed to load device request")
				: "This code has already been used";
			setErrorMsg(msg);
			toast.error(msg);
			return;
		}
		setRequest(result.data);
		setCode(normalizedCode);
	}, []);

	useEffect(() => {
		if (user_code) void verifyCode(user_code);
	}, [user_code, verifyCode]);

	async function handleApprove(e: React.FormEvent) {
		e.preventDefault();
		if (!code.trim()) return;
		if (!request) {
			await verifyCode(code);
			return;
		}

		setState("approving");
		setErrorMsg("");

		const result = await authClient.device.approve({ userCode: cleanUserCode(code) });
		if (result.error) {
			setState("error");
			const msg = result.error.error_description ?? "Approval failed";
			setErrorMsg(msg);
			toast.error(msg);
			return;
		}
		setState("approved");
		toast.success("Device authorized successfully");
	}

	async function handleDeny() {
		if (!code.trim()) return;
		if (!request) {
			await verifyCode(code);
			return;
		}
		setState("approving");
		const result = await authClient.device.deny({ userCode: cleanUserCode(code) });
		if (result.error) {
			setState("error");
			const msg = result.error.error_description ?? "Denial failed";
			setErrorMsg(msg);
			toast.error(msg);
			return;
		}
		setState("denied");
		toast.info("Device request denied");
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
			<div className="flex w-full max-w-md flex-col gap-6">
				<div className="flex flex-col gap-2 text-center">
					<div className="mx-auto flex size-12 items-center justify-center rounded-full bg-primary/10">
						<Monitor className="size-6 text-primary" />
					</div>
					<h1 className="display text-2xl">Authorize Device</h1>
					<p className="text-sm text-muted-foreground">
						A terminal or CLI application is requesting access to your human account.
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
						<CardContent>
							<FieldGroup>
								<Field>
									<FieldLabel htmlFor="user-code">Device Code</FieldLabel>
									<Input
										id="user-code"
										placeholder="ABCD-1234"
										value={code}
										onChange={(e) => {
											setCode(e.target.value);
											setRequest(null);
										}}
										className="font-mono text-lg tracking-[0.3em]"
										autoFocus={!user_code}
										required
									/>
									<FieldDescription>
										This code is displayed in the terminal application requesting access.
									</FieldDescription>
								</Field>

								{request && (
									<>
										<div className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3 text-sm">
											<div className="flex justify-between gap-4">
												<span className="text-muted-foreground">Client</span>
												<span className="font-mono">{request.client_id ?? "Unknown"}</span>
											</div>
											<div className="flex justify-between gap-4">
												<span className="text-muted-foreground">Scope</span>
												<span>{request.scope || "Full human session"}</span>
											</div>
											<div className="flex justify-between gap-4">
												<span className="text-muted-foreground">Account</span>
												<span>{session.user.email}</span>
											</div>
										</div>
										<Alert>
											<TriangleAlert />
											<AlertTitle>Confirm this request</AlertTitle>
											<AlertDescription>
												Only approve if the code and client match the terminal in your possession. Deny
												unexpected requests.
											</AlertDescription>
										</Alert>
									</>
								)}

								{state === "error" && (
									<Alert variant="destructive">
										<AlertTitle>Unable to authorize device</AlertTitle>
										<AlertDescription>{errorMsg}</AlertDescription>
									</Alert>
								)}
							</FieldGroup>
						</CardContent>
						<CardFooter className="flex gap-2">
							<Button
								type="button"
								variant="outline"
								className="flex-1"
								onClick={handleDeny}
								disabled={!request || state === "approving" || loadingOptions}
							>
								Deny
							</Button>
							<Button
								type="submit"
								className="flex-1"
								disabled={!code.trim() || state === "approving" || loadingOptions}
							>
								{(state === "approving" || loadingOptions) && <Spinner data-icon="inline-start" />}
								{submitLabel(state, loadingOptions, request)}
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
