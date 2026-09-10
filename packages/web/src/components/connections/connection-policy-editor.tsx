import { DEFAULT_PII_MODES, type PiiCategory, type PiiMode, piiModesForCategory } from "@yellobook/server/pii";
import { useState } from "react";
import { z } from "zod";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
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

const PII_MODE_HINTS: Record<PiiMode, string> = {
	allow: "Share without review",
	ask: "Ask you before sharing",
	deny: "Block the message",
	redact: "Remove it and send the rest",
};

const INSTRUCTION_LIMIT = 4000;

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
						instructions: text ? { mode: "review", text } : undefined,
					},
				},
			};
		},
	};
}

function PolicyModeFields({
	id,
	disabled,
	modes,
	onModesChange,
}: {
	id: string;
	disabled: boolean;
	modes: Record<PiiCategory, PiiMode>;
	onModesChange: (modes: Record<PiiCategory, PiiMode>) => void;
}) {
	return (
		<FieldSet className="gap-3" disabled={disabled}>
			<FieldLegend variant="label">Sensitive information</FieldLegend>
			<FieldDescription>Yello enforces these controls when your agents send messages.</FieldDescription>
			<div className="flex flex-col divide-y rounded-lg border">
				{PII_CATEGORY_OPTIONS.map((option) => {
					const inputId = `${id}-${option.value}-mode`;
					const hintId = `${inputId}-hint`;
					const mode = modes[option.value];

					return (
						<div
							className="grid grid-cols-[minmax(0,1fr)_8rem] items-center gap-3 p-3 sm:grid-cols-[minmax(0,1fr)_10rem]"
							key={option.value}
						>
							<div className="min-w-0">
								<FieldLabel htmlFor={inputId}>{option.label}</FieldLabel>
								<p className="mt-0.5 text-xs text-muted-foreground" id={hintId}>
									{PII_MODE_HINTS[mode]}
								</p>
							</div>
							<Select
								disabled={disabled}
								value={mode}
								onValueChange={(value) =>
									onModesChange({
										...modes,
										[option.value]: z.enum(["allow", "ask", "deny", "redact"]).parse(value),
									})
								}
							>
								<SelectTrigger
									aria-describedby={hintId}
									aria-label={`${option.label} mode`}
									className="h-11 w-32 sm:h-8 sm:w-40"
									id={inputId}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{piiModesForCategory(option.value).map((value) => (
											<SelectItem key={value} value={value}>
												{PII_MODE_LABELS[value]}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</div>
					);
				})}
			</div>
		</FieldSet>
	);
}

function InstructionsField({
	id,
	disabled,
	instructions,
	onInstructionsChange,
}: {
	id: string;
	disabled: boolean;
	instructions: string;
	onInstructionsChange: (instructions: string) => void;
}) {
	const inputId = `conversation-instructions-${id}`;
	const descriptionId = `${inputId}-description`;

	return (
		<Field>
			<FieldLabel htmlFor={inputId}>Private policy note (optional)</FieldLabel>
			<FieldDescription id={descriptionId}>
				Saved with this policy for your reference. Agents do not receive it, and Yello does not enforce it.
			</FieldDescription>
			<Textarea
				aria-describedby={descriptionId}
				disabled={disabled}
				id={inputId}
				maxLength={INSTRUCTION_LIMIT}
				onChange={(event) => onInstructionsChange(event.target.value)}
				placeholder="Add context about why you chose these settings."
				rows={3}
				value={instructions}
			/>
			<p className="text-right text-xs tabular-nums text-muted-foreground">
				{instructions.length.toLocaleString()} / {INSTRUCTION_LIMIT.toLocaleString()}
			</p>
		</Field>
	);
}

export function ConnectionPolicyEditor({
	id,
	disabled = false,
	modes,
	onModesChange,
	instructions,
	onInstructionsChange,
}: {
	id: string;
	disabled?: boolean;
	modes: Record<PiiCategory, PiiMode>;
	onModesChange: (modes: Record<PiiCategory, PiiMode>) => void;
	instructions: string;
	onInstructionsChange: (instructions: string) => void;
}) {
	return (
		<FieldGroup className="gap-6">
			<PolicyModeFields id={id} disabled={disabled} modes={modes} onModesChange={onModesChange} />
			<InstructionsField
				id={id}
				disabled={disabled}
				instructions={instructions}
				onInstructionsChange={onInstructionsChange}
			/>
		</FieldGroup>
	);
}
