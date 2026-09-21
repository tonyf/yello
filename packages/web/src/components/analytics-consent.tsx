import { Link } from "@tanstack/react-router";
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
	const { error, requiresReload, reload } = useAnalyticsConsent();

	if (!error) return null;

	return (
		<div className="flex flex-wrap items-center gap-2" role="alert">
			<p className="text-sm">{error}</p>
			<Button variant="outline" size="sm" onClick={reload}>
				{requiresReload ? "Reload page" : "Try again"}
			</Button>
		</div>
	);
}

export function PrivacySettings() {
	const { preference, loading, saving, error, requiresReload, withdrawalPending, choose } = useAnalyticsConsent();
	const collectionPaused = preference?.choice === "granted" && !preference.available && !error;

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
						disabled={loading || saving || !preference || requiresReload}
						onCheckedChange={(checked) => void choose(checked ? "granted" : "denied")}
					/>
				</CardAction>
			</CardHeader>
			{(loading || saving || error || collectionPaused) && (
				<CardContent className="space-y-4">
					{(loading || saving) && (
						<output className="block text-sm text-muted-foreground">
							{saving ? "Saving…" : "Loading your preference…"}
						</output>
					)}
					{collectionPaused && (
						<p className="text-sm text-muted-foreground">
							Your choice is saved. Browser analytics collection is currently paused.
						</p>
					)}
					<ConsentError />
				</CardContent>
			)}
			<CardFooter>
				<PrivacyLink />
			</CardFooter>
		</Card>
	);
}
