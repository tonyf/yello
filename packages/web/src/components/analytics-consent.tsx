import { useIsMutating } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import { toast } from "sonner";
import { Card, CardAction, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { analyticsUserId } from "@/lib/analytics";
import { analyticsMutationKey, useAnalyticsPreference, useUpdateAnalyticsPreference } from "@/lib/analytics-queries";

function PrivacyLink() {
	return (
		<Link to="/legal/$document" params={{ document: "privacy" }} className="text-sm underline underline-offset-4">
			Privacy Policy
		</Link>
	);
}

export function PrivacySettings() {
	const query = useAnalyticsPreference("always");
	const mutation = useUpdateAnalyticsPreference(query.userId);
	const preference = query.data;
	const saving = useIsMutating({ mutationKey: analyticsMutationKey(query.userId) }) > 0;
	const loading = !query.userId || query.isPending || query.isFetching || query.isPaused;

	useEffect(() => {
		if (query.userId && query.error) toast.error("Couldn’t load your analytics preference.");
	}, [query.userId, query.error]);

	function choose(checked: boolean) {
		if (!preference || saving) return;
		mutation.mutate(
			{ preference, choice: checked ? "granted" : "denied" },
			{
				onError: () => {
					if (analyticsUserId() === preference.userId) toast.error("Couldn’t save your analytics preference.");
				},
			},
		);
	}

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
							onCheckedChange={choose}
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
