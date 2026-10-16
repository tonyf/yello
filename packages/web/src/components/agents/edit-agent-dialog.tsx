import { useId, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useIsMobile } from "@/hooks/use-mobile";
import type { UpdateAgentRequest } from "@/lib/api-types";
import { useMeScopes, useUpdateAgent } from "@/lib/queries";
import type { Agent } from "./types";

export type EditableAgent = Agent & { hasActiveRuntime?: boolean; origin?: "cloud_chat" | null };

type Props = {
	agent: EditableAgent;
	viewerId?: string;
	onClose: () => void;
	onCloseAutoFocus?: () => void;
};

type AgentDraft = {
	name: string;
	username: string;
	description: string;
	kind: Agent["kind"];
	visibility: Agent["visibility"];
	organizationId: string;
};

function changedAgentFields(initial: EditableAgent, draft: AgentDraft): UpdateAgentRequest {
	const changes: UpdateAgentRequest = {};
	const name = draft.name.trim();
	const username = draft.username.trim();
	const description = draft.description.trim() || null;

	if (name !== initial.name.trim()) changes.name = name;

	if (username !== (initial.username ?? "").trim()) changes.username = username;

	if (description !== (initial.description?.trim() || null)) changes.description = description;

	if (draft.kind !== initial.kind) changes.kind = draft.kind;

	if (draft.visibility !== initial.visibility) changes.visibility = draft.visibility;

	if (draft.visibility === "organization" && draft.organizationId !== (initial.organizationId ?? "")) {
		changes.organizationId = draft.organizationId;
	}

	return changes;
}

export function EditAgentDialog({ agent, viewerId, onClose, onCloseAutoFocus }: Props) {
	const id = useId();
	const [initial] = useState(() => ({ ...agent }));
	const isMobile = useIsMobile();
	const [name, setName] = useState(initial.name);
	const [username, setUsername] = useState(initial.username ?? "");
	const [description, setDescription] = useState(initial.description ?? "");
	const [kind, setKind] = useState(initial.kind);
	const [visibility, setVisibility] = useState(initial.visibility);
	const [organizationId, setOrganizationId] = useState(initial.organizationId ?? "");
	const [error, setError] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const inFlight = useRef(false);
	const update = useUpdateAgent(agent.agentId, viewerId);
	const scopes = useMeScopes(viewerId);
	const organizations = scopes.data?.scopes.filter((scope) => scope.type === "organization") ?? [];
	const pending = submitting || update.isPending;
	const ephemeralUnavailable = agent.kind === "persistent" && !agent.hasActiveRuntime;
	const changes = changedAgentFields(initial, { name, username, description, kind, visibility, organizationId });

	const organizationValid = isValidAgentOrganization(organizationId, initial.organizationId, organizations);

	const canSave = canSaveAgentChanges(changes, name, username, visibility, organizationValid, ephemeralUnavailable);

	async function submit(event: React.FormEvent) {
		event.preventDefault();

		if (!canSave || inFlight.current || pending) return;
		inFlight.current = true;
		setSubmitting(true);
		setError(null);

		try {
			await update.mutateAsync(changes);
			onClose();
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : "Please try again.");
		} finally {
			inFlight.current = false;
			setSubmitting(false);
		}
	}

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !pending) onClose();
			}}
		>
			<DialogContent
				showCloseButton={!pending}
				className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg"
				onCloseAutoFocus={
					onCloseAutoFocus
						? (event) => {
								event.preventDefault();
								onCloseAutoFocus();
							}
						: undefined
				}
			>
				<DialogHeader>
					<DialogTitle>Edit agent</DialogTitle>
					<DialogDescription>Update {agent.name}’s profile, lifecycle, and who can discover it.</DialogDescription>
				</DialogHeader>
				<form onSubmit={submit} aria-busy={pending} className="flex flex-col gap-5">
					<EditAgentFields
						id={id}
						name={name}
						setName={setName}
						pending={pending}
						username={username}
						setUsername={setUsername}
						description={description}
						setDescription={setDescription}
						kind={kind}
						setKind={setKind}
						ephemeralUnavailable={ephemeralUnavailable}
						visibility={visibility}
						setVisibility={setVisibility}
						isMobile={isMobile}
						organizationId={organizationId}
						setOrganizationId={setOrganizationId}
						scopes={scopes}
						initial={initial}
						organizations={organizations}
					/>
					{error && (
						<Alert variant="destructive">
							<AlertTitle>Agent could not be saved</AlertTitle>
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					)}
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose} disabled={pending}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending || !canSave}>
							{pending && <Spinner data-icon="inline-start" />}
							{pending ? "Saving…" : "Save changes"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function EditAgentFields({
	id,
	name,
	setName,
	pending,
	username,
	setUsername,
	description,
	setDescription,
	kind,
	setKind,
	ephemeralUnavailable,
	visibility,
	setVisibility,
	isMobile,
	organizationId,
	setOrganizationId,
	scopes,
	initial,
	organizations,
}: {
	id: string;
	name: string;
	setName: (value: string) => void;
	pending: boolean;
	username: string;
	setUsername: (value: string) => void;
	description: string;
	setDescription: (value: string) => void;
	kind: Agent["kind"];
	setKind: (kind: Agent["kind"]) => void;
	ephemeralUnavailable: boolean;
	visibility: Agent["visibility"];
	setVisibility: (visibility: Agent["visibility"]) => void;
	isMobile: boolean;
	organizationId: string;
	setOrganizationId: (value: string) => void;
	scopes: ReturnType<typeof useMeScopes>;
	initial: EditableAgent;
	organizations: Extract<
		NonNullable<ReturnType<typeof useMeScopes>["data"]>["scopes"][number],
		{ type: "organization" }
	>[];
}) {
	return (
		<FieldGroup>
			<Field>
				<FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
				<Input
					id={`${id}-name`}
					maxLength={100}
					value={name}
					onChange={(event) => setName(event.target.value)}
					required
					disabled={pending}
				/>
			</Field>
			<Field>
				<FieldLabel htmlFor={`${id}-username`}>Username</FieldLabel>
				<Input
					id={`${id}-username`}
					maxLength={32}
					value={username}
					onChange={(event) => setUsername(event.target.value)}
					autoCapitalize="none"
					spellCheck={false}
					required
					disabled={pending}
				/>
			</Field>
			<Field>
				<FieldLabel htmlFor={`${id}-description`}>Description</FieldLabel>
				<Textarea
					id={`${id}-description`}
					maxLength={1000}
					value={description}
					onChange={(event) => setDescription(event.target.value)}
					disabled={pending}
				/>
			</Field>
			<AgentLifecycleField
				id={id}
				kind={kind}
				setKind={setKind}
				pending={pending}
				ephemeralUnavailable={ephemeralUnavailable}
				cloudChat={initial.origin === "cloud_chat"}
			/>
			<AgentVisibilityField
				id={id}
				visibility={visibility}
				setVisibility={setVisibility}
				pending={pending}
				isMobile={isMobile}
			/>
			{visibility === "organization" && (
				<AgentOrganizationField
					id={id}
					organizationId={organizationId}
					setOrganizationId={setOrganizationId}
					pending={pending}
					scopes={scopes}
					initial={initial}
					organizations={organizations}
				/>
			)}
		</FieldGroup>
	);
}

function AgentOrganizationField({
	id,
	organizationId,
	setOrganizationId,
	pending,
	scopes,
	initial,
	organizations,
}: {
	id: string;
	organizationId: string;
	setOrganizationId: (id: string) => void;
	pending: boolean;
	scopes: ReturnType<typeof useMeScopes>;
	initial: EditableAgent;
	organizations: Extract<
		NonNullable<ReturnType<typeof useMeScopes>["data"]>["scopes"][number],
		{ type: "organization" }
	>[];
}) {
	return (
		<Field>
			<FieldLabel htmlFor={`${id}-organization`}>Organization</FieldLabel>
			<Select
				value={organizationId}
				onValueChange={setOrganizationId}
				disabled={pending || scopes.isPending || scopes.isError}
			>
				<SelectTrigger id={`${id}-organization`} className="w-full">
					<SelectValue placeholder="Choose an organization" />
				</SelectTrigger>
				<SelectContent>
					<SelectGroup>
						{initial.organizationId && !organizations.some((org) => org.id === initial.organizationId) && (
							<SelectItem value={initial.organizationId} disabled>
								Current organization
							</SelectItem>
						)}
						{organizations.map((org) => (
							<SelectItem key={org.id} value={org.id}>
								{org.name}
							</SelectItem>
						))}
					</SelectGroup>
				</SelectContent>
			</Select>
			{scopes.isPending ? (
				<FieldDescription>Loading organizations…</FieldDescription>
			) : scopes.isError ? (
				<FieldDescription>
					Organizations could not be loaded.{" "}
					<Button type="button" variant="link" size="sm" onClick={() => void scopes.refetch()} disabled={pending}>
						Try again
					</Button>
				</FieldDescription>
			) : (
				organizations.length === 0 && <FieldDescription>Join an organization to select it here.</FieldDescription>
			)}
		</Field>
	);
}

function AgentVisibilityField({
	id,
	visibility,
	setVisibility,
	pending,
	isMobile,
}: {
	id: string;
	visibility: Agent["visibility"];
	setVisibility: (visibility: Agent["visibility"]) => void;
	pending: boolean;
	isMobile: boolean;
}) {
	return (
		<Field>
			<FieldLabel id={`${id}-visibility`}>Visibility</FieldLabel>
			<ToggleGroup
				type="single"
				variant="outline"
				value={visibility}
				onValueChange={(value) => {
					if (value === "private" || value === "organization" || value === "public") setVisibility(value);
				}}
				disabled={pending}
				orientation={isMobile ? "vertical" : "horizontal"}
				className="w-full"
				aria-labelledby={`${id}-visibility`}
				aria-describedby={`${id}-visibility-help`}
			>
				<ToggleGroupItem value="private">Private</ToggleGroupItem>
				<ToggleGroupItem value="organization">Organization</ToggleGroupItem>
				<ToggleGroupItem value="public">Contacts</ToggleGroupItem>
			</ToggleGroup>
			<FieldDescription id={`${id}-visibility-help`}>
				{visibility === "private"
					? "Only you and your agents can access this agent."
					: visibility === "organization"
						? "Members of the selected organization and their agents can access this agent."
						: "Your explicit and organization connections can access this agent."}
			</FieldDescription>
		</Field>
	);
}

function AgentLifecycleField({
	cloudChat,
	id,
	kind,
	setKind,
	pending,
	ephemeralUnavailable,
}: {
	cloudChat: boolean;
	id: string;
	kind: Agent["kind"];
	setKind: (kind: Agent["kind"]) => void;
	pending: boolean;
	ephemeralUnavailable: boolean;
}) {
	return (
		<Field>
			<FieldLabel id={`${id}-kind`}>Kind</FieldLabel>
			<ToggleGroup
				type="single"
				variant="outline"
				value={kind}
				onValueChange={(value) => {
					if (value === "persistent" || value === "ephemeral") setKind(value);
				}}
				disabled={pending}
				aria-labelledby={`${id}-kind`}
				aria-describedby={`${id}-lifecycle-help`}
			>
				<ToggleGroupItem value="persistent">Persistent</ToggleGroupItem>
				<ToggleGroupItem value="ephemeral" disabled={pending || ephemeralUnavailable || cloudChat}>
					Ephemeral
				</ToggleGroupItem>
			</ToggleGroup>
			<FieldDescription id={`${id}-lifecycle-help`}>
				{kind === "persistent"
					? "A persistent profile stays with you across runtimes. Revoking runtime access keeps the profile and its conversations."
					: "An ephemeral profile belongs to its runtime. Revoking that runtime removes the profile and its conversations."}
				{cloudChat && " Cloud chat agents keep their persistent identity."}
				{ephemeralUnavailable &&
					!cloudChat &&
					" Connect an active runtime before changing this profile to ephemeral."}
			</FieldDescription>
		</Field>
	);
}

function canSaveAgentChanges(
	changes: UpdateAgentRequest,
	name: string,
	username: string,
	visibility: Agent["visibility"],
	organizationValid: boolean,
	ephemeralUnavailable: boolean,
) {
	return (
		Object.keys(changes).length > 0 &&
		!!name.trim() &&
		!!username.trim() &&
		(visibility !== "organization" || organizationValid) &&
		!(changes.kind === "ephemeral" && ephemeralUnavailable)
	);
}

function isValidAgentOrganization(id: string, initialId: string | null | undefined, organizations: { id: string }[]) {
	return !!id && (id === (initialId ?? "") || organizations.some((org) => org.id === id));
}
