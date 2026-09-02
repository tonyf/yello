import { DEFAULT_PII_MODES, type PiiCategory, type PiiMode, piiModesForCategory } from "@yellobook/server/pii";
import { useState } from "react";
import { FieldDescription } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ConnectionPolicy } from "@/lib/api-types";
import { connectionPolicyModes } from "@/lib/connection-policy-editor";

const PII_CATEGORY_OPTIONS: Array<{ value: PiiCategory; label: string }> = [
	{ value: "email", label: "Email" },
	{ value: "phone", label: "Phone" },
	{ value: "ssn", label: "SSN" },
	{ value: "credit_card", label: "Credit card" },
	{ value: "api_key", label: "API key" },
	{ value: "person", label: "Person" },
	{ value: "address", label: "Address" },
	{ value: "date", label: "Date" },
	{ value: "url", label: "URL" },
	{ value: "account_number", label: "Account number" },
	{ value: "secret", label: "Secret" },
];

const PII_MODE_LABELS: Record<PiiMode, string> = {
	allow: "Allow",
	ask: "Ask each time",
	deny: "Never share",
	redact: "Redact",
};

export const DEFAULT_CONNECTION_POLICY: ConnectionPolicy = {
	version: 1,
	rules: { communication: { pii: { modes: DEFAULT_PII_MODES } } },
};

export function useConnectionPolicyEditor(initialPolicy: ConnectionPolicy = DEFAULT_CONNECTION_POLICY) {
	const [modes, setModes] = useState<Record<PiiCategory, PiiMode>>(() => connectionPolicyModes(initialPolicy));
	const [instructions, setInstructions] = useState(initialPolicy.rules?.communication?.instructions?.text ?? "");

	return {
		modes,
		setModes,
		instructions,
		setInstructions,
		buildPolicy(): ConnectionPolicy {
			const text = instructions.trim();
			return {
				version: 1,
				rules: {
					communication: {
						pii: { modes },
						...(text ? { instructions: { mode: "review" as const, text } } : {}),
					},
				},
			};
		},
	};
}

export function ConnectionPolicyEditor({
	id,
	modes,
	onModesChange,
	instructions,
	onInstructionsChange,
}: {
	id: string;
	modes: Record<PiiCategory, PiiMode>;
	onModesChange: (modes: Record<PiiCategory, PiiMode>) => void;
	instructions: string;
	onInstructionsChange: (instructions: string) => void;
}) {
	return (
		<div className="grid gap-4">
			<div className="grid gap-2">
				<div>
					<Label>PII sharing modes</Label>
					<FieldDescription>Yello enforces these controls when your agents send messages.</FieldDescription>
				</div>
				<div className="flex max-h-72 flex-col divide-y overflow-y-auto rounded-md border">
					{PII_CATEGORY_OPTIONS.map((option) => (
						<div key={option.value} className="flex items-center justify-between gap-3 px-3 py-2">
							<Label htmlFor={`${id}-${option.value}-mode`}>{option.label}</Label>
							<Select
								value={modes[option.value]}
								onValueChange={(mode) => onModesChange({ ...modes, [option.value]: mode as PiiMode })}
							>
								<SelectTrigger
									id={`${id}-${option.value}-mode`}
									aria-label={`${option.label} mode`}
									className="w-36"
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{piiModesForCategory(option.value).map((mode) => (
											<SelectItem key={mode} value={mode}>
												{PII_MODE_LABELS[mode]}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</div>
					))}
				</div>
			</div>

			<div className="grid gap-2">
				<div>
					<Label htmlFor={`conversation-instructions-${id}`}>Private policy note</Label>
					<FieldDescription>
						Saved with this policy for your reference. Agents do not receive it, and Yello does not enforce it.
					</FieldDescription>
				</div>
				<Textarea
					id={`conversation-instructions-${id}`}
					value={instructions}
					onChange={(event) => onInstructionsChange(event.target.value)}
					placeholder="Add context about why you chose these settings."
					rows={4}
					maxLength={4000}
				/>
			</div>
		</div>
	);
}
