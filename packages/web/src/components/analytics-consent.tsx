import { Link } from "@tanstack/react-router";
import { useAnalyticsConsent } from "@/components/analytics-provider";
import { Card, CardAction, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";

function PrivacyLink() {
	return (
		<Link to="/legal/$document" params={{ document: "privacy" }} className="text-sm underline underline-offset-4">
			Privacy Policy
		</Link>
	);
}

export function PrivacySettings() {
	const { preference, loading, saving, choose } = useAnalyticsConsent();

	return (
		<Card>
			<CardHeader>
				<CardTitle id="product-analytics-label">Browser analytics</CardTitle>
				<CardDescription id="product-analytics-description">
					Share page visits and profile details with PostHog to improve Yello.
				</CardDescription>
				<CardAction>
					<div className="flex items-center gap-2">
						{saving && <Spinner aria-label="Saving analytics preference" />}
						<Switch
							id="product-analytics"
							aria-labelledby="product-analytics-label"
							aria-describedby="product-analytics-description"
							aria-busy={saving}
							checked={preference?.choice === "granted"}
							disabled={loading || saving || !preference}
							onCheckedChange={(checked) => void choose(checked ? "granted" : "denied")}
						/>
					</div>
				</CardAction>
			</CardHeader>
			<CardFooter>
				<PrivacyLink />
			</CardFooter>
		</Card>
	);
}
