import { useNavigate } from "@tanstack/react-router";
import type { OutboundRuleAccess, OutboundRuleSet } from "@yellobook/server/outbound-rules";
import { useCustomer } from "autumn-js/react";
import { useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

export function OutboundRuleAccessNotice({
	access,
	hasEnabledRules,
}: {
	access: OutboundRuleAccess;
	hasEnabledRules: boolean;
}) {
	const navigate = useNavigate();
	const { refetch } = useCustomer();
	const [opening, setOpening] = useState(false);
	const unavailable = access.status === "billing_unavailable";

	async function openBilling() {
		setOpening(true);

		try {
			const result = await authClient.organization.setActive({ organizationId: access.organizationId });

			if (result.error) throw new Error(result.error.message ?? "Billing scope could not be selected.");
			await refetch();
			await navigate({ to: "/dashboard/settings/$view", params: { view: "billing" } });
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Billing could not be opened.");
		} finally {
			setOpening(false);
		}
	}

	return (
		<Alert>
			<AlertTitle>
				{unavailable ? "Billing is temporarily unavailable" : "Outbound rules require a paid plan"}
			</AlertTitle>
			<AlertDescription className="flex flex-col items-start">
				<p>
					{unavailable
						? "Your plan could not be verified. Try again later."
						: access.organizationId
							? "The sender's organization needs Teams to create, test, and use outbound rules."
							: "Personal and Teams include outbound rules for your personal agents."}
				</p>
				{hasEnabledRules && (
					<p>
						Messages governed by your saved rules stay unsent until access is restored or you disable the rules.
					</p>
				)}
				<p>You can still read, disable, or remove saved rules.</p>
				{!unavailable && (
					<Button variant="outline" disabled={opening} onClick={() => void openBilling()}>
						{opening ? "Opening billing…" : "View plans"}
					</Button>
				)}
			</AlertDescription>
		</Alert>
	);
}

export function OutboundRuleAvailability({ saved }: { saved: OutboundRuleSet }) {
	if (saved.access.status !== "included")
		return (
			<OutboundRuleAccessNotice access={saved.access} hasEnabledRules={saved.rules.some((rule) => rule.enabled)} />
		);

	if (saved.authoringAvailable) return null;

	return (
		<Alert>
			<AlertTitle>Rule authoring is unavailable</AlertTitle>
			<AlertDescription>
				New rules cannot be enabled yet. Saved enabled rules continue to apply. You can still disable or remove
				them.
			</AlertDescription>
		</Alert>
	);
}
