import { DEFAULT_PII_MODES, PII_CATEGORIES } from "@yellobook/privacy/policy";
import { Badge } from "@/components/ui/badge";
import type { ConnectionPolicy } from "@/lib/api-types";

export function ConnectionPolicySummary({ policy }: { policy: ConnectionPolicy }) {
	const modes = policy.rules?.communication?.pii?.modes;
	const modeValues = PII_CATEGORIES.map((category) => modes?.[category] ?? DEFAULT_PII_MODES[category]);
	const redactCount = modeValues.filter((mode) => mode === "redact").length;
	const reviewCount = modeValues.filter((mode) => mode === "ask").length;
	const blockCount = modeValues.filter((mode) => mode === "deny").length;
	const hasInstructions = Boolean(policy.rules?.communication?.instructions?.text);

	const isDefault =
		PII_CATEGORIES.every(
			(category) => (modes?.[category] ?? DEFAULT_PII_MODES[category]) === DEFAULT_PII_MODES[category],
		) && !hasInstructions;

	const isAllAllow = modeValues.every((mode) => mode === "allow");

	return (
		<fieldset className="flex flex-wrap gap-2" aria-label="Outbound connection policy">
			<Badge variant="outline">Policy v{policy.version}</Badge>
			{redactCount ? <Badge variant="secondary">{redactCount} PII redacted</Badge> : null}
			{reviewCount ? <Badge variant="secondary">{reviewCount} PII approval</Badge> : null}
			{blockCount ? <Badge variant="secondary">{blockCount} PII denied</Badge> : null}
			{hasInstructions ? <Badge variant="secondary">Instructions reviewed</Badge> : null}
			{isDefault ? <Badge variant="secondary">Default policy</Badge> : null}
			{isAllAllow && !isDefault ? <Badge variant="secondary">All PII allowed</Badge> : null}
		</fieldset>
	);
}
