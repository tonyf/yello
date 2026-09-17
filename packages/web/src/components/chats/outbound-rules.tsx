import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	MAX_OUTBOUND_RULES,
	requiresRuleAuthoring,
	requiresRuleEditing,
	OutboundRules,
	type OutboundRule,
	type OutboundRuleSet,
	type RuleEvaluation,
	type RuleResult,
} from "@yellobook/server/outbound-rules";
import { PlusIcon, TrashIcon } from "lucide-react";
import { useEffect } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
	ruleKeys,
	type RuleDirection,
	useOutboundRejections,
	useOutboundRules,
	useSaveOutboundRules,
	useTestOutboundRules,
} from "@/lib/outbound-rule-queries";
import { OutboundRuleAvailability } from "./outbound-rule-access";

type RulesProps = RuleDirection & { senderName: string; recipientName: string };

type RuleDraft = { base: OutboundRuleSet; rules: OutboundRule[]; sample: string };

export function OutboundRulesTab(props: RulesProps) {
	const saved = useOutboundRules(props);

	if (saved.isError) return <RuleLoadError onRetry={() => void saved.refetch()} />;

	if (!saved.data) return <output className="py-6 text-sm text-muted-foreground">Loading outbound rules…</output>;

	return <RulesEditor {...props} saved={saved.data} />;
}

function RuleLoadError({ onRetry }: { onRetry: () => void }) {
	return (
		<Alert variant="destructive">
			<AlertTitle>Outbound rules could not be loaded</AlertTitle>
			<AlertDescription>
				<Button variant="outline" onClick={onRetry}>
					Try again
				</Button>
			</AlertDescription>
		</Alert>
	);
}

function useRuleDraft(direction: RuleDirection, saved: OutboundRuleSet) {
	const qc = useQueryClient();
	const key = ruleKeys.draft(direction);

	// Memory-only, viewer-scoped drafts survive tab and chat navigation until sign-out.
	const { data: draft } = useQuery<RuleDraft>({
		queryKey: key,
		enabled: false,
		gcTime: Infinity,
		initialData: { base: saved, rules: saved.rules, sample: "" },
	});

	const edited = JSON.stringify(draft.rules) !== JSON.stringify(draft.base.rules);
	const current = edited ? draft : { ...draft, base: saved, rules: saved.rules };
	const update = (next: RuleDraft) => qc.setQueryData(key, next);
	useEffect(() => {
		if (!edited) return;

		const warn = (event: BeforeUnloadEvent) => {
			event.preventDefault();
		};

		window.addEventListener("beforeunload", warn);

		return () => window.removeEventListener("beforeunload", warn);
	}, [edited]);

	return { current, update, edited };
}

function RulesEditor(props: RulesProps & { saved: OutboundRuleSet }) {
	const { saved } = props;
	const { current, update, edited } = useRuleDraft(props, saved);
	const save = useSaveOutboundRules(props);
	const conflict = edited && current.base.revision !== saved.revision;
	const valid = OutboundRules.safeParse(current.rules);

	const canSave =
		valid.success &&
		!conflict &&
		(saved.authoringAvailable || !requiresRuleAuthoring(saved.rules, current.rules)) &&
		(saved.access.status === "included" || !requiresRuleEditing(saved.rules, current.rules));

	const replaceRules = (rules: OutboundRule[]) => update({ ...current, rules });

	async function handleSave() {
		if (!valid.success || !canSave) return;

		try {
			const next = await save.mutateAsync({ expectedRevision: current.base.revision, rules: valid.data });
			update({ ...current, base: next, rules: next.rules });
			toast.success("Outbound rules saved");
		} catch {
			/* The error is shown inline; the draft remains intact. */
		}
	}

	return (
		<div className="flex flex-col gap-5 py-3">
			<div className="flex flex-col gap-2">
				<p className="font-medium">
					Messages from {props.senderName} to {props.recipientName}
				</p>
				<p className="text-sm text-muted-foreground">
					Every enabled rule must pass before a message is sent. Write one requirement per rule. Previous messages
					and external facts are not included.
				</p>
			</div>
			<OutboundRuleAvailability saved={saved} />
			{conflict && (
				<RuleConflict
					saved={saved}
					onUseSaved={() => update({ ...current, base: saved, rules: saved.rules })}
					onKeepDraft={() => update({ ...current, base: saved })}
				/>
			)}
			<fieldset disabled={save.isPending} className="flex min-w-0 flex-col gap-4">
				<RuleList rules={current.rules} authoringAvailable={saved.authoringAvailable} replaceRules={replaceRules} />
				{!valid.success && (
					<p role="alert" className="text-sm text-destructive">
						{valid.error.issues[0]?.message}
					</p>
				)}
				{edited && !current.rules.some(ruleEnabled) && saved.rules.some(ruleEnabled) && (
					<Alert>
						<AlertTitle>Custom rule checking will stop</AlertTitle>
						<AlertDescription>
							Saving disables custom rule checking for messages from {props.senderName} to {props.recipientName}.
						</AlertDescription>
					</Alert>
				)}
				<div className="flex flex-wrap items-center gap-3">
					<Button disabled={!edited || !canSave} onClick={() => void handleSave()}>
						{save.isPending ? "Saving…" : "Save rules"}
					</Button>
					<span className="text-xs text-muted-foreground">
						{edited ? "Unsaved draft · kept while you navigate" : `Saved revision ${saved.revision}`}
					</span>
				</div>
			</fieldset>
			{save.isError && (
				<Alert variant="destructive">
					<AlertTitle>Rules were not saved</AlertTitle>
					<AlertDescription>{save.error.message}</AlertDescription>
				</Alert>
			)}
			<p className="text-xs text-muted-foreground">
				New sends use saved rules. Messages already being checked may finish under the prior rules.
			</p>
			<RuleTester
				direction={props}
				draft={current}
				disabled={
					!valid.success || conflict || (saved.access.status !== "included" && current.rules.some(ruleEnabled))
				}
				onSample={(sample) => update({ ...current, sample })}
			/>
			<RejectionHistory direction={props} senderName={props.senderName} rules={current.rules} />
		</div>
	);
}

function RuleFields({
	rule,
	onChange,
	onRemove,
}: {
	rule: OutboundRule;
	onChange: (rule: OutboundRule) => void;
	onRemove: () => void;
}) {
	return (
		<div className="rounded-lg border p-4">
			<FieldGroup id={`outbound-rule-${rule.id}`}>
				<div className="flex items-center justify-between gap-3">
					<Field orientation="horizontal">
						<Switch
							id={`enabled-${rule.id}`}
							checked={rule.enabled}
							onCheckedChange={(enabled) => onChange({ ...rule, enabled })}
						/>
						<FieldLabel htmlFor={`enabled-${rule.id}`}>Enabled</FieldLabel>
					</Field>
					<Button variant="ghost" size="icon-sm" aria-label={`Remove ${rule.title || "rule"}`} onClick={onRemove}>
						<TrashIcon />
					</Button>
				</div>
				<Field>
					<FieldLabel htmlFor={`title-${rule.id}`}>Title</FieldLabel>
					<Input
						id={`title-${rule.id}`}
						value={rule.title}
						maxLength={80}
						onChange={(event) => onChange({ ...rule, title: event.target.value })}
					/>
				</Field>
				<Field>
					<FieldLabel htmlFor={`instruction-${rule.id}`}>Instruction</FieldLabel>
					<Textarea
						id={`instruction-${rule.id}`}
						value={rule.instruction}
						maxLength={2000}
						rows={3}
						onChange={(event) => onChange({ ...rule, instruction: event.target.value })}
					/>
				</Field>
			</FieldGroup>
		</div>
	);
}

function RuleConflict({
	saved,
	onUseSaved,
	onKeepDraft,
}: {
	saved: OutboundRuleSet;
	onUseSaved: () => void;
	onKeepDraft: () => void;
}) {
	return (
		<Alert>
			<AlertTitle>Saved rules changed elsewhere</AlertTitle>
			<AlertDescription className="flex flex-col items-start">
				<p>Your draft is kept below. Review revision {saved.revision} before saving again.</p>
				<ul className="flex flex-col gap-2">
					{saved.rules.map((rule) => (
						<li key={rule.id}>
							<strong>{rule.title}</strong>
							{!rule.enabled && " (disabled)"}: {rule.instruction}
						</li>
					))}
					{!saved.rules.length && <li>No saved rules.</li>}
				</ul>
				<div className="flex flex-wrap gap-2">
					<Button variant="outline" onClick={onUseSaved}>
						Use saved rules
					</Button>
					<Button variant="outline" onClick={onKeepDraft}>
						Keep my draft and use this revision
					</Button>
				</div>
			</AlertDescription>
		</Alert>
	);
}

function RuleTester({
	direction,
	draft,
	disabled,
	onSample,
}: {
	direction: RuleDirection;
	draft: RuleDraft;
	disabled: boolean;
	onSample: (sample: string) => void;
}) {
	const test = useTestOutboundRules(direction);
	const input = { content: draft.sample, draftRules: draft.rules, expectedRevision: draft.base.revision };
	const stale = test.variables !== undefined && JSON.stringify(test.variables) !== JSON.stringify(input);

	return (
		<div className="flex flex-col gap-3 border-t pt-4">
			<Field>
				<FieldLabel htmlFor="rule-test-message">Test a message</FieldLabel>
				<Textarea
					id="rule-test-message"
					rows={4}
					value={draft.sample}
					onChange={(event) => onSample(event.target.value)}
				/>
				<FieldDescription>
					Tests this draft without saving rules, sending a message, or requesting sharing approval.
				</FieldDescription>
			</Field>
			<Button
				className="self-start"
				variant="outline"
				disabled={disabled || !draft.sample.trim() || test.isPending}
				onClick={() => test.mutate(input)}
			>
				{test.isPending ? "Testing…" : "Test message"}
			</Button>
			{stale && (
				<output className="text-sm text-muted-foreground">
					Result is out of date. Test again after your changes.
				</output>
			)}
			{test.isError && (
				<Alert variant="destructive">
					<AlertTitle>Validation unavailable</AlertTitle>
					<AlertDescription>{test.error.message}</AlertDescription>
				</Alert>
			)}
			{test.data && <TestResult result={test.data} />}
		</div>
	);
}

function resultLabel(rule: RuleResult) {
	if (rule.outcome === "complies") return "Pass";

	if (rule.outcome === "violates") return "Blocked";

	return rule.reasonCode === "insufficient_context"
		? "Could not verify: missing context"
		: "Could not verify: uncertain result";
}

function TestResult({ result }: { result: RuleEvaluation }) {
	if (result.outcome === "sharing_required" || result.outcome === "sharing_denied")
		return (
			<Alert>
				<AlertTitle>
					{result.outcome === "sharing_required" ? "Sharing approval required" : "Sharing is blocked"}
				</AlertTitle>
				<AlertDescription>
					Sharing checks must pass before outbound rules can be tested. No approval request was created.
					Categories: {result.sharingCategories?.join(", ")}
				</AlertDescription>
			</Alert>
		);

	return (
		<div aria-live="polite" className="flex flex-col gap-2">
			<p className="text-sm font-medium">
				{result.outcome === "allowed" ? "All checks passed. Nothing was sent." : "No message would be sent."}
			</p>
			{result.results.map((rule) => (
				<div key={rule.id} className="flex flex-col gap-1 rounded-lg border p-3">
					<span className="font-medium">{rule.title}</span>
					<Badge className="self-start" variant={rule.outcome === "violates" ? "destructive" : "outline"}>
						{resultLabel(rule)}
					</Badge>
					<p className="text-sm text-muted-foreground">{rule.instruction}</p>
				</div>
			))}
		</div>
	);
}

function RejectionHistory({
	direction,
	senderName,
	rules,
}: {
	direction: RuleDirection;
	senderName: string;
	rules: OutboundRule[];
}) {
	const history = useOutboundRejections(direction);
	const entries = history.data?.pages.flatMap((page) => page.data) ?? [];

	return (
		<div className="flex flex-col gap-3 border-t pt-4">
			<p className="font-medium">Recent blocked sends</p>
			<p className="text-xs text-muted-foreground">Private to you. Message text is not retained.</p>
			{history.isError && (
				<Alert variant="destructive">
					<AlertTitle>History could not be loaded</AlertTitle>
					<AlertDescription>
						<Button variant="outline" onClick={() => void history.refetch()}>
							Try again
						</Button>
					</AlertDescription>
				</Alert>
			)}
			{history.isPending && <output>Loading history…</output>}
			{!history.isPending && !history.isError && entries.length === 0 && (
				<p className="text-sm text-muted-foreground">
					{history.hasNextPage
						? "No blocked sends in these attempts. Load older attempts to look further back."
						: "No blocked sends."}
				</p>
			)}
			{entries.map((entry) => (
				<div key={entry.id} className="flex flex-col gap-2 rounded-lg border p-3 text-sm">
					<div className="flex flex-wrap justify-between gap-2">
						<span>
							{senderName} · revision {entry.policyRevision}
						</span>
						<time dateTime={entry.createdAt} className="text-xs text-muted-foreground">
							{new Date(entry.createdAt).toLocaleString()}
						</time>
					</div>
					<span>
						{entry.outcome === "plan_required"
							? "Paid plan required"
							: entry.outcome === "unavailable"
								? "Validation unavailable"
								: entry.outcome === "too_large"
									? "Message too large to validate"
									: entry.outcome === "uncertain"
										? "Could not verify"
										: "Blocked"}{" "}
						· No message was sent
					</span>
					{entry.results
						.filter((rule) => rule.outcome !== "complies")
						.map((rule) => (
							<p key={rule.id}>
								{rules.some((current) => current.id === rule.id) ? (
									<a className="underline underline-offset-4" href={`#outbound-rule-${rule.id}`}>
										{rule.title}
									</a>
								) : (
									<span>{rule.title} (removed)</span>
								)}
								: {resultLabel(rule)}
							</p>
						))}
				</div>
			))}
			{history.hasNextPage && (
				<Button
					variant="outline"
					disabled={history.isFetchingNextPage}
					onClick={() => void history.fetchNextPage()}
				>
					Load older attempts
				</Button>
			)}
		</div>
	);
}

function RuleList({
	rules,
	authoringAvailable,
	replaceRules,
}: {
	rules: OutboundRule[];
	authoringAvailable: boolean;
	replaceRules: (rules: OutboundRule[]) => void;
}) {
	return (
		<>
			{rules.length === 0 && (
				<p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
					No custom rules. For example: “Do not offer discounts or make pricing commitments” or “When proposing a
					change, include how it will be validated.”
				</p>
			)}
			{rules.map((rule) => (
				<RuleFields
					key={rule.id}
					rule={rule}
					onChange={(next) => replaceRules(rules.map((item) => (item.id === rule.id ? next : item)))}
					onRemove={() => replaceRules(rules.filter((item) => item.id !== rule.id))}
				/>
			))}
			<Button
				className="self-start"
				variant="outline"
				disabled={rules.length >= MAX_OUTBOUND_RULES || !authoringAvailable}
				onClick={() =>
					replaceRules([...rules, { id: crypto.randomUUID(), title: "", instruction: "", enabled: true }])
				}
			>
				<PlusIcon />
				Add rule
			</Button>
		</>
	);
}

function ruleEnabled(rule: OutboundRule) {
	return rule.enabled;
}
