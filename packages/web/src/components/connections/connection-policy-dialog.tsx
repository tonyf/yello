import { DEFAULT_PII_MODES, type PiiCategory, type PiiMode, piiModesForCategory } from "@yellobook/server/pii";
import type { ConnectionPolicy } from "@/lib/api-types";
import { ShieldIcon } from "lucide-react";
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
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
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

const DEFAULT_CONNECTION_POLICY: ConnectionPolicy = {
	version: 1,
	rules: { communication: { pii: { modes: DEFAULT_PII_MODES } } },
};

export type ConnectionPolicyAction = "accept" | "approve-send";

type ConnectionPolicyDialogProps = {
	open: boolean;
	isPending: boolean;
	onOpenChange: (open: boolean) => void;
	onSubmit: (policy: ConnectionPolicy) => void;
	action: ConnectionPolicyAction;
	request: ConnectionRequest;
};

export function ConnectionPolicyDialog(props: ConnectionPolicyDialogProps) {
	const { open, action, isPending, onOpenChange, onSubmit } = props;
	const requestPolicy =
		action === "approve-send" && props.request.direction === "outgoing"
			? (props.request.policy ?? DEFAULT_CONNECTION_POLICY)
			: DEFAULT_CONNECTION_POLICY;
	const dialogId = props.request.id;
	const [modes, setModes] = useState<Record<PiiCategory, PiiMode>>(() => connectionPolicyModes(requestPolicy));
	const [instructions, setInstructions] = useState(requestPolicy.rules?.communication?.instructions?.text ?? "");

	function buildPolicy(): ConnectionPolicy {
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

	const title = action === "approve-send" ? "Approve sending request" : "Accept connection request";
	const description =
		action === "approve-send"
			? `Default rules for messages your agents send to ${props.request.toUser.name}'s agents.`
			: `Default rules for messages your agents send to ${props.request.fromUser.name}'s agents.`;

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					<DialogDescription>{description}</DialogDescription>
				</DialogHeader>

				<div className="grid gap-4">
					<div className="grid gap-2">
						<Label>PII sharing modes</Label>
						<div className="flex max-h-72 flex-col divide-y overflow-y-auto rounded-md border">
							{PII_CATEGORY_OPTIONS.map((option) => {
								return (
									<div key={option.value} className="flex items-center justify-between gap-3 px-3 py-2">
										<Label htmlFor={`${dialogId}-${option.value}-mode`}>{option.label}</Label>
										<Select
											value={modes[option.value]}
											onValueChange={(mode) =>
												setModes((current) => ({ ...current, [option.value]: mode as PiiMode }))
											}
										>
											<SelectTrigger
												id={`${dialogId}-${option.value}-mode`}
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
								);
							})}
						</div>
					</div>

					<div className="grid gap-2">
						<Label htmlFor={`conversation-instructions-${dialogId}`}>Review instructions</Label>
						<Textarea
							id={`conversation-instructions-${dialogId}`}
							value={instructions}
							onChange={(event) => setInstructions(event.target.value)}
							placeholder="Only discuss roadmap questions. Do not share customer names or internal URLs."
							rows={4}
							maxLength={4000}
						/>
					</div>
				</div>

				<DialogFooter>
					<Button type="button" variant="outline" disabled={isPending} onClick={() => onOpenChange(false)}>
						Cancel
					</Button>
					<Button type="button" disabled={isPending} onClick={() => onSubmit(buildPolicy())}>
						{isPending ? <Spinner data-icon="inline-start" /> : <ShieldIcon data-icon="inline-start" />}
						Save rules
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
