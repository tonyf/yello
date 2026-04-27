import { createFileRoute, redirect } from "@tanstack/react-router";
import { CheckCircle2, Loader2, Monitor, XCircle } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
			throw redirect({ to: "/sign-in", search: { redirect: returnUrl } });
		}
		return { session: session.data };
	},
	component: DeviceAuthorizePage,
});

type AuthState = "idle" | "approving" | "approved" | "denied" | "error";

function DeviceAuthorizePage() {
	const { user_code } = Route.useSearch();
	const { session } = Route.useRouteContext();

	const [code, setCode] = useState(user_code ?? "");
	const [state, setState] = useState<AuthState>("idle");
	const [errorMsg, setErrorMsg] = useState("");

	async function handleApprove(e: React.FormEvent) {
		e.preventDefault();
		if (!code.trim()) return;

		setState("approving");
		setErrorMsg("");

		try {
			const { error } = await (authClient.device as unknown as {
				approve(input: { userCode: string }): Promise<{ error?: { message?: string } | null }>;
			}).approve({
				userCode: code.trim().replace(/-/g, "").toUpperCase(),
			});

			if (error) {
				throw new Error((error as { message?: string }).message ?? "Approval failed");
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
			await (authClient.device as unknown as {
				deny(input: { userCode: string }): Promise<unknown>;
			}).deny({
				userCode: code.trim().replace(/-/g, "").toUpperCase(),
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
						A terminal or CLI application is requesting access to your account. Enter the code shown in your terminal to
						approve.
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
									onChange={(e) => setCode(e.target.value)}
									className="font-mono text-lg tracking-[0.3em]"
									autoFocus={!user_code}
									required
								/>
								<p className="text-xs text-muted-foreground">
									This code is displayed in the terminal application requesting access.
								</p>
							</div>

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
								disabled={!code.trim() || state === "approving"}
							>
								Deny
							</Button>
							<Button type="submit" className="flex-1" disabled={!code.trim() || state === "approving"}>
								{state === "approving" && <Loader2 className="animate-spin" />}
								{state === "approving" ? "Authorizing..." : "Authorize"}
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
