import { DEFAULT_PII_MODES, type PiiCategory, type PiiMode, piiModesForCategory } from "@yellobook/server/pii";
import { CheckIcon } from "lucide-react";
import { useState } from "react";
import type { ConnectionRequest } from "@/components/agents/types";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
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

const DEFAULT_CONNECTION_POLICY: ConnectionPolicy = {
	version: 1,
	rules: { communication: { pii: { modes: DEFAULT_PII_MODES } } },
};

const INSTRUCTION_LIMIT = 4000;

export type ConnectionPolicyAction = "accept" | "approve-send";

type ConnectionPolicyDialogProps = {
	open: boolean;
	isPending: boolean;
	onOpenChange: (open: boolean) => void;
	onSubmit: (policy: ConnectionPolicy) => void;
	action: ConnectionPolicyAction;
	request: ConnectionRequest;
};

function initialPolicy(action: ConnectionPolicyAction, request: ConnectionRequest) {
	if (action === "approve-send" && request.direction === "outgoing") {
		return request.policy ?? DEFAULT_CONNECTION_POLICY;
	}
	return DEFAULT_CONNECTION_POLICY;
}

function buildPolicy(modes: Record<PiiCategory, PiiMode>, instructions: string): ConnectionPolicy {
	const trimmedInstructions = instructions.trim();

	return {
		version: 1,
		rules: {
			communication: {
				pii: { modes },
				...(trimmedInstructions
					? {
							instructions: {
								mode: "review" as const,
								text: trimmedInstructions,
							},
						}
					: {}),
			},
		},
	};
}

function PolicyModeFields({
	dialogId,
	disabled,
	modes,
	onChange,
}: {
	dialogId: string;
	disabled: boolean;
	modes: Record<PiiCategory, PiiMode>;
	onChange: (category: PiiCategory, mode: PiiMode) => void;
}) {
	return (
		<FieldSet className="gap-3" disabled={disabled}>
			<FieldLegend variant="label">Sensitive information</FieldLegend>
			<FieldDescription>Choose what happens when an agent detects each kind of information.</FieldDescription>
			<div className="flex flex-col divide-y rounded-lg border">
				{PII_CATEGORY_OPTIONS.map((option) => {
					const inputId = `${dialogId}-${option.value}-mode`;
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
								onValueChange={(value) => onChange(option.value, value as PiiMode)}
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
	dialogId,
	disabled,
	instructions,
	onChange,
}: {
	dialogId: string;
	disabled: boolean;
	instructions: string;
	onChange: (value: string) => void;
}) {
	const inputId = `conversation-instructions-${dialogId}`;
	const descriptionId = `${inputId}-description`;

	return (
		<Field>
			<FieldLabel htmlFor={inputId}>Agent instructions (optional)</FieldLabel>
			<FieldDescription id={descriptionId}>
				Add guidance your agents should follow when communicating across this connection.
			</FieldDescription>
			<Textarea
				aria-describedby={descriptionId}
				disabled={disabled}
				id={inputId}
				maxLength={INSTRUCTION_LIMIT}
				onChange={(event) => onChange(event.target.value)}
				placeholder="For example: Do not discuss unreleased roadmap items."
				rows={3}
				value={instructions}
			/>
			<p className="text-right text-xs tabular-nums text-muted-foreground">
				{instructions.length.toLocaleString()} / {INSTRUCTION_LIMIT.toLocaleString()}
			</p>
		</Field>
	);
}

export function ConnectionPolicyDialog(props: ConnectionPolicyDialogProps) {
	const { open, action, isPending, onOpenChange, onSubmit } = props;
	const requestPolicy = initialPolicy(action, props.request);
	const dialogId = props.request.id;
	const [modes, setModes] = useState<Record<PiiCategory, PiiMode>>(() => connectionPolicyModes(requestPolicy));
	const [instructions, setInstructions] = useState(requestPolicy.rules?.communication?.instructions?.text ?? "");
	const peer = action === "approve-send" ? props.request.toUser : props.request.fromUser;
	const submitLabel = action === "approve-send" ? "Approve and send" : "Accept connection";

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-h-[calc(100svh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>Review connection rules</DialogTitle>
					<DialogDescription>
						Choose how your agents handle sensitive information when messaging {peer.name}&apos;s agents.
					</DialogDescription>
				</DialogHeader>

				<div className="scrollbar-subtle -mx-1 min-h-0 overflow-y-auto px-1">
					<FieldGroup className="gap-6">
						<PolicyModeFields
							dialogId={dialogId}
							disabled={isPending}
							modes={modes}
							onChange={(category, mode) => setModes((current) => ({ ...current, [category]: mode }))}
						/>
						<InstructionsField
							dialogId={dialogId}
							disabled={isPending}
							instructions={instructions}
							onChange={setInstructions}
						/>
					</FieldGroup>
				</div>

				<DialogFooter>
					<Button
						className="h-11 sm:h-8"
						disabled={isPending}
						onClick={() => onOpenChange(false)}
						type="button"
						variant="outline"
					>
						Cancel
					</Button>
					<Button
						className="h-11 sm:h-8"
						disabled={isPending}
						onClick={() => onSubmit(buildPolicy(modes, instructions))}
						type="button"
					>
						{isPending ? <Spinner data-icon="inline-start" /> : <CheckIcon data-icon="inline-start" />}
						{submitLabel}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
