import { Link, useRouterState } from "@tanstack/react-router";
import { ANALYTICS_CONSENT_TEXT } from "@yellobook/server/analytics";
import { useAnalyticsConsent } from "@/components/analytics-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

function PrivacyLink() {
	return (
		<Link to="/legal/$document" params={{ document: "privacy" }} className="text-sm underline underline-offset-4">
			Privacy Policy
		</Link>
	);
}

function ConsentError() {
	const { error, reload } = useAnalyticsConsent();

	if (!error) return null;

	return (
		<div className="flex flex-wrap items-center gap-2" role="alert">
			<p className="text-sm">{error}</p>
			<Button variant="outline" size="sm" onClick={reload}>
				Try again
			</Button>
		</div>
	);
}

export function AnalyticsConsentPrompt() {
	const { preference, saving, error, choose } = useAnalyticsConsent();
	const pathname = useRouterState({ select: (state) => state.location.pathname });

	if (
		pathname === "/dashboard/settings/privacy" ||
		!preference?.available ||
		(preference.choice !== "unknown" && !error)
	)
		return null;

	return (
		<section className="workspace-page" aria-label="Optional product analytics">
			<Card size="sm">
				<CardHeader>
					<CardTitle>Help improve Yello?</CardTitle>
					<CardDescription>{ANALYTICS_CONSENT_TEXT}</CardDescription>
				</CardHeader>
				{error && (
					<CardContent>
						<ConsentError />
					</CardContent>
				)}
				<CardFooter>
					<div className="flex flex-wrap gap-3">
						<Button variant="outline" disabled={saving} onClick={() => void choose("granted")}>
							Allow analytics
						</Button>
						<Button variant="outline" disabled={saving} onClick={() => void choose("denied")}>
							No thanks
						</Button>
						<PrivacyLink />
					</div>
				</CardFooter>
			</Card>
		</section>
	);
}

export function PrivacySettings() {
	const { preference, loading, saving, error, withdrawalPending, choose } = useAnalyticsConsent();

	return (
		<Card>
			<CardHeader>
				<CardTitle>Product analytics</CardTitle>
				<CardDescription>{ANALYTICS_CONSENT_TEXT}</CardDescription>
			</CardHeader>
			<CardContent className="space-y-4">
				<div className="flex items-center justify-between gap-4">
					<Label htmlFor="product-analytics">Allow product analytics</Label>
					<Switch
						id="product-analytics"
						checked={preference?.choice === "granted" && !error && !withdrawalPending}
						disabled={
							loading || saving || !preference || (!preference.available && preference.choice !== "granted")
						}
						onCheckedChange={(checked) => void choose(checked ? "granted" : "denied")}
					/>
				</div>
				<output className="block text-sm text-muted-foreground">
					{loading
						? "Loading your preference…"
						: saving
							? "Saving…"
							: error
								? "Analytics is off in this browser. Your account preference could not be confirmed."
								: preference?.choice === "granted"
									? "On for your account."
									: "Off for your account."}
				</output>
				<p className="text-sm text-muted-foreground">
					Messages, prompts and rules are excluded. Turning this off stops collection and requests deletion of your
					previous product analytics.
				</p>
				{preference && !preference.available && (
					<p className="text-sm text-muted-foreground">Product analytics is currently unavailable.</p>
				)}
				<ConsentError />
			</CardContent>
			<CardFooter>
				<div className="flex flex-wrap items-center gap-3">
					{preference?.choice === "unknown" && (
						<Button variant="outline" disabled={saving} onClick={() => void choose("denied")}>
							Keep analytics off
						</Button>
					)}
					<PrivacyLink />
				</div>
			</CardFooter>
		</Card>
	);
}
