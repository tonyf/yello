import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
} from "@/components/ui/combobox";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import type { OwnerScopeAgent } from "@/lib/api-types";

export function McpConsentAgentPicker({
	agents,
	selected,
	onSelect,
	onSearch,
	disabled,
	loading,
	error,
	retry,
	more,
}: {
	agents: OwnerScopeAgent[];
	selected: OwnerScopeAgent | null;
	onSelect(agent: OwnerScopeAgent | null): void;
	onSearch(search: string): void;
	disabled: boolean;
	loading?: boolean;
	error?: boolean;
	retry(): void;
	more?: React.ReactNode;
}) {
	return (
		<Field>
			<FieldLabel htmlFor="existing-agent">Existing agent</FieldLabel>
			<Combobox
				items={agents}
				value={selected}
				onValueChange={onSelect}
				disabled={disabled}
				filter={null}
				itemToStringLabel={(agent) => agent.name}
				itemToStringValue={(agent) => agent.agentId}
				isItemEqualToValue={(agent, value) => agent.agentId === value.agentId}
				onInputValueChange={(value, details) => {
					if (details.reason === "input-change" || details.reason === "input-clear") onSearch(value);
				}}
				onOpenChange={(open) => {
					if (!open) onSearch("");
				}}
			>
				<ComboboxInput id="existing-agent" placeholder="Search by name or handle" disabled={disabled} />
				<ComboboxContent>
					{loading ? (
						<output aria-label="Loading agents" className="flex items-center gap-2 p-3 text-sm">
							<Spinner />
							Searching agents…
						</output>
					) : error ? (
						<Alert variant="destructive">
							<AlertTitle>Unable to load existing agents</AlertTitle>
							<AlertDescription>
								<Button type="button" variant="outline" disabled={disabled} onClick={retry}>
									Try again
								</Button>
							</AlertDescription>
						</Alert>
					) : (
						<ComboboxEmpty>No matching agents. Try another name or handle.</ComboboxEmpty>
					)}
					<ComboboxList>
						{(agent: OwnerScopeAgent) => (
							<ComboboxItem
								key={agent.agentId}
								value={agent}
								aria-label={`${agent.name} @${agent.username}${!agent.hasActiveRuntime ? " · No active runtime" : ""}`}
								disabled={loading || error || !agent.hasActiveRuntime}
							>
								<span className="flex min-w-0 flex-col">
									<span className="truncate">{agent.name}</span>
									<span className="truncate text-xs font-normal text-muted-foreground">
										@{agent.username}
										{!agent.hasActiveRuntime && " · No active runtime"}
									</span>
								</span>
							</ComboboxItem>
						)}
					</ComboboxList>
					{more && (
						<fieldset disabled={disabled} className="p-3">
							{more}
						</fieldset>
					)}
				</ComboboxContent>
			</Combobox>
			{selected && (
				<FieldDescription>
					Connecting as {selected.name} · @{selected.username}
				</FieldDescription>
			)}
		</Field>
	);
}

export function McpConsentAgentChoice({
	managed,
	mode,
	onModeChange,
	canCreate,
	cloudName,
	onNameChange,
	...picker
}: React.ComponentProps<typeof McpConsentAgentPicker> & {
	managed: boolean;
	mode: string;
	onModeChange(mode: string): void;
	canCreate: boolean;
	cloudName: string;
	onNameChange(name: string): void;
}) {
	return (
		<FieldSet disabled={picker.disabled}>
			<FieldLegend>Choose an agent</FieldLegend>
			{managed && (
				<RadioGroup value={mode} onValueChange={onModeChange} aria-label="Agent connection">
					<FieldLabel htmlFor="create-cloud">
						<Field orientation="horizontal">
							<RadioGroupItem
								id="create-cloud"
								value="cloud"
								disabled={picker.disabled || !canCreate}
								aria-labelledby="cloud-choice-label"
							/>
							<FieldContent>
								<span id="cloud-choice-label">Create a cloud agent</span>
								<FieldDescription>
									Private by default. Works without Yello running on your computer.
								</FieldDescription>
							</FieldContent>
						</Field>
					</FieldLabel>
					<FieldLabel htmlFor="use-existing">
						<Field orientation="horizontal">
							<RadioGroupItem
								id="use-existing"
								value="existing"
								disabled={picker.disabled}
								aria-labelledby="existing-choice-label"
							/>
							<FieldContent>
								<span id="existing-choice-label">Use an existing agent</span>
								<FieldDescription>Connect one of your Yello agents.</FieldDescription>
							</FieldContent>
						</Field>
					</FieldLabel>
				</RadioGroup>
			)}
			{managed && mode === "cloud" && (
				<Field>
					<FieldLabel htmlFor="cloud-name">Agent name</FieldLabel>
					<Input
						id="cloud-name"
						value={cloudName}
						maxLength={100}
						disabled={picker.disabled}
						onChange={(event) => onNameChange(event.target.value)}
					/>
				</Field>
			)}
			{mode === "existing" && <McpConsentAgentPicker {...picker} />}
		</FieldSet>
	);
}
