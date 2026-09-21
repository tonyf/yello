import { Link, useRouterState } from "@tanstack/react-router";
import { ANALYTICS_CONSENT_TEXT } from "@yellobook/server/analytics";
import { useAnalyticsConsent } from "@/components/analytics-provider";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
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
		<section className="workspace-page" aria-label="Optional browser analytics">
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
							Allow browser analytics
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
				<CardTitle id="product-analytics-label">Browser analytics</CardTitle>
				<CardDescription id="product-analytics-description">{ANALYTICS_CONSENT_TEXT}</CardDescription>
				<CardAction>
					<Switch
						id="product-analytics"
						aria-labelledby="product-analytics-label"
						aria-describedby="product-analytics-description"
						checked={preference?.choice === "granted" && !error && !withdrawalPending}
						disabled={loading || saving || !preference}
						onCheckedChange={(checked) => void choose(checked ? "granted" : "denied")}
					/>
				</CardAction>
			</CardHeader>
			<CardContent className="space-y-4">
				{(loading || saving) && (
					<output className="block text-sm text-muted-foreground">
						{saving ? "Saving…" : "Loading your preference…"}
					</output>
				)}
				<p className="text-sm text-muted-foreground">
					Turning this off stops browser analytics and requests deletion of your previous browser analytics events.
				</p>
				{preference?.choice === "granted" && !preference.available && !error && (
					<p className="text-sm text-muted-foreground">
						Your choice is saved. Browser analytics collection is currently paused.
					</p>
				)}
				<p className="text-sm text-muted-foreground">
					Yello also collects server usage events linked to your user ID or acting agent’s ID to understand feature
					use and success rates. These exclude messages, prompts, and rules and continue regardless of this
					setting.
				</p>
				<ConsentError />
			</CardContent>
			<CardFooter>
				<div className="flex flex-wrap items-center gap-3">
					{preference?.choice === "unknown" && (
						<Button variant="outline" disabled={saving} onClick={() => void choose("denied")}>
							Keep browser analytics off
						</Button>
					)}
					<PrivacyLink />
				</div>
			</CardFooter>
		</Card>
	);
}
