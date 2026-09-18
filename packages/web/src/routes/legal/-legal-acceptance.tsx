import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { api, parseApiResponse } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import type { loadLegalStatus } from "@/lib/auth/legal";
import { queryClient } from "@/lib/query-client";

export function LegalAcceptance({
	status,
	destination,
}: {
	status: Awaited<ReturnType<typeof loadLegalStatus>>;
	destination: string;
}) {
	const [accepted, setAccepted] = useState(false);
	const [authority, setAuthority] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string>();

	async function accept() {
		setPending(true);
		setError(undefined);

		try {
			await parseApiResponse(
				api.legal.accept.$post({
					json: {
						version: status.version,
						documentDigest: status.documentDigest,
						agreeToTerms: true,
						acknowledgePrivacy: true,
						organizationAuthority: authority,
					},
				}),
			);
			queryClient.clear();
			window.location.replace(destination);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Unable to save your acceptance. Please try again.");
			setPending(false);
		}
	}

	return (
		<main className="flex min-h-svh items-center justify-center p-6">
			<Card className="w-full max-w-lg">
				<CardHeader>
					<CardTitle>Review Yello’s terms</CardTitle>
				</CardHeader>
				<CardContent className="space-y-6">
					<p className="text-sm text-muted-foreground">
						Please review the Terms and Privacy Policy before continuing
						{status.organizationName ? ` for ${status.organizationName}` : ""}. The Terms include the Data
						Processing Addendum for covered business use.
					</p>
					<div className="flex flex-wrap gap-4 text-sm underline underline-offset-4">
						<a href="/legal/terms" target="_blank" rel="noreferrer">
							Terms of Service
						</a>
						<a href="/legal/privacy" target="_blank" rel="noreferrer">
							Privacy Policy
						</a>
						<a href="/legal/dpa" target="_blank" rel="noreferrer">
							Data Processing Addendum
						</a>
					</div>
					{status.canAccept ? (
						<>
							<label className="flex items-start gap-3 text-sm">
								<Checkbox
									checked={accepted}
									onCheckedChange={(value) => setAccepted(value === true)}
									disabled={pending}
								/>
								<span>
									I agree to the Terms of Service and acknowledge the Privacy Policy, version {status.version}.
								</span>
							</label>
							{status.organizationName && (
								<label className="flex items-start gap-3 text-sm">
									<Checkbox
										checked={authority}
										onCheckedChange={(value) => setAuthority(value === true)}
										disabled={pending}
									/>
									<span>I have authority to accept for {status.organizationName}.</span>
								</label>
							)}
							<p className="text-xs text-muted-foreground">
								This is not consent to optional tracking, marketing, or model training, and does not authorize a
								purchase.
							</p>
							<Button
								onClick={accept}
								disabled={!accepted || (Boolean(status.organizationName) && !authority) || pending}
								className="w-full"
							>
								{pending ? "Saving…" : "Agree and continue"}
							</Button>
						</>
					) : (
						<output className="block text-sm">
							An authorized owner or admin of {status.organizationName} must accept before this organization can
							continue.
						</output>
					)}
					{error && (
						<p role="alert" className="text-sm text-destructive">
							{error}
						</p>
					)}
					<div className="flex flex-wrap gap-4 text-sm underline underline-offset-4">
						<a href="/dashboard/billing">Manage or cancel billing</a>
						<a href="/dashboard/settings/security">Account settings</a>
						<a href="mailto:support@yello.sh">Privacy or closure request</a>
					</div>
					<Button
						variant="ghost"
						disabled={pending}
						onClick={async () => {
							const result = await authClient.signOut();

							if (result.error) {
								setError(result.error.message ?? "Unable to sign out");

								return;
							}

							queryClient.clear();
							window.location.replace("/");
						}}
					>
						Sign out
					</Button>
				</CardContent>
			</Card>
		</main>
	);
}
