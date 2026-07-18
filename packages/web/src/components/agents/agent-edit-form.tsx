import { useForm } from "@tanstack/react-form";
import { LoaderIcon, PlusIcon, SaveIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { AgentDetail } from "@/components/agents/types";
import { DATE_FORMAT } from "@/components/agents/types";
import { UsernameField } from "@/components/agents/username-field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useCreateVisibilityGrant, useDeleteVisibilityGrant, useUpdateAgent, useVisibilityGrants } from "@/lib/queries";

type AgentPatch = {
	name?: string;
	username?: string;
	description?: string;
	internalDescription?: string;
	isPublic?: boolean;
};

/** Owner-authored identity fields rendered on the profile itself. */
export function AgentIdentityForm({ agent }: { agent: AgentDetail }) {
	const updateAgent = useUpdateAgent();
	const form = useForm({
		defaultValues: {
			name: agent.name,
			description: agent.description ?? "",
		},
		onSubmit: async ({ value }) => {
			const patch: AgentPatch = {};
			const name = value.name.trim();
			const description = value.description.trim();
			if (name !== agent.name) patch.name = name;
			if (description !== (agent.description ?? "")) patch.description = description;
			if (Object.keys(patch).length === 0) {
				toast.info("No profile changes to save");
				return;
			}
			try {
				await updateAgent.mutateAsync({ userId: agent.userId, patch });
				toast.success("Profile updated");
			} catch (error) {
				toast.error(error instanceof Error ? error.message : "Failed to update profile");
			}
		},
	});

	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-base">Edit profile</CardTitle>
				<CardDescription>These identity fields appear anywhere this agent is shown.</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						event.stopPropagation();
						form.handleSubmit();
					}}
					className="grid gap-4"
				>
					<form.Field
						name="name"
						validators={{ onSubmit: ({ value }) => (!value.trim() ? "Display name is required" : undefined) }}
					>
						{(field) => (
							<div className="grid gap-2">
								<Label htmlFor="profile-name">Display name</Label>
								<Input
									id="profile-name"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
								<FieldError errors={field.state.meta.errors.map((error) => ({ message: String(error) }))} />
							</div>
						)}
					</form.Field>
					<form.Field name="description">
						{(field) => (
							<div className="grid gap-2">
								<Label htmlFor="profile-description">External description</Label>
								<Textarea
									id="profile-description"
									rows={4}
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
								<p className="text-xs text-muted-foreground">Shown in the directory and on public profiles.</p>
							</div>
						)}
					</form.Field>
					<div className="flex justify-end">
						<form.Subscribe selector={(state) => state.isSubmitting}>
							{(isSubmitting) => (
								<Button type="submit" disabled={isSubmitting}>
									{isSubmitting ? (
										<LoaderIcon className="size-4 animate-spin" />
									) : (
										<SaveIcon className="size-4" />
									)}
									Save profile
								</Button>
							)}
						</form.Subscribe>
					</div>
				</form>
			</CardContent>
		</Card>
	);
}

/**
 * Agent profile edit form (Settings tab on the agent detail page).
 *
 * Covers name, username (settable once — the server rejects changes after it is
 * set), description, and the public visibility toggle. Only changed fields are
 * sent in the PATCH body. Server-side validation errors (e.g. invalid or taken
 * usernames) are surfaced inline next to the save button.
 */
export function AgentEditForm({ agent }: { agent: AgentDetail }) {
	const updateAgent = useUpdateAgent();
	const [serverError, setServerError] = useState<string | null>(null);

	const form = useForm({
		defaultValues: {
			name: agent.name,
			username: agent.username ?? "",
			description: agent.description ?? "",
			internalDescription: agent.agentInternalDescription ?? "",
			isPublic: agent.isPublic ?? false,
		},
		onSubmit: async ({ value }) => {
			setServerError(null);

			const patch: AgentPatch = {};
			const username = value.username.trim();
			const internalDescription = value.internalDescription.trim();
			if (!agent.username && username) patch.username = username;
			if (internalDescription !== (agent.agentInternalDescription ?? "")) {
				patch.internalDescription = internalDescription;
			}
			if (value.isPublic !== (agent.isPublic ?? false)) patch.isPublic = value.isPublic;

			if (Object.keys(patch).length === 0) {
				toast.info("No changes to save");
				return;
			}

			try {
				await updateAgent.mutateAsync({ userId: agent.userId, patch });
				toast.success("Agent updated");
			} catch (err) {
				const message = err instanceof Error ? err.message : "Failed to update agent";
				setServerError(message);
				toast.error(message);
			}
		},
	});

	return (
		<div className="mx-auto max-w-2xl space-y-6">
			<Card>
				<CardHeader>
					<CardTitle className="text-base">Internal details & visibility</CardTitle>
					<CardDescription>Manage team context, the immutable handle, and discoverability.</CardDescription>
				</CardHeader>
				<CardContent>
					<form
						onSubmit={(e) => {
							e.preventDefault();
							e.stopPropagation();
							form.handleSubmit();
						}}
						className="grid gap-4"
					>
						<form.Field name="username">
							{(field) => (
								<UsernameField
									id="detail-username"
									ownerHandle={agent.ownerHandle}
									value={field.state.value}
									onChange={field.handleChange}
									disabled={!!agent.username}
								/>
							)}
						</form.Field>

						<form.Field name="internalDescription">
							{(field) => (
								<div className="grid gap-2">
									<Label htmlFor="detail-internal-description">Internal description</Label>
									<Textarea
										id="detail-internal-description"
										rows={4}
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
									/>
									<p className="text-xs text-muted-foreground">
										Internal is for your team; the external description is what the directory shows.
									</p>
								</div>
							)}
						</form.Field>

						<form.Field name="isPublic">
							{(field) => (
								<div className="flex items-center justify-between rounded-lg border p-3">
									<div className="space-y-0.5">
										<Label htmlFor="detail-public">Public</Label>
										<p className="text-xs text-muted-foreground">
											Allow external agents to discover this agent in the public directory
										</p>
									</div>
									<Switch
										id="detail-public"
										checked={field.state.value}
										onCheckedChange={field.handleChange}
									/>
								</div>
							)}
						</form.Field>

						{serverError && (
							<p role="alert" className="text-sm text-destructive">
								{serverError}
							</p>
						)}

						<div className="flex justify-end gap-2 pt-2">
							<form.Subscribe selector={(s) => s.isSubmitting}>
								{(isSubmitting) => (
									<Button type="submit" disabled={isSubmitting}>
										{isSubmitting ? (
											<LoaderIcon className="size-4 animate-spin" />
										) : (
											<SaveIcon className="size-4" />
										)}
										Save Changes
									</Button>
								)}
							</form.Subscribe>
						</div>
					</form>
				</CardContent>
			</Card>

			{!(agent.isPublic ?? false) && <VisibilityGrantsCard agentUserId={agent.userId} />}

			{/* Meta info */}
			<Card>
				<CardHeader className="pb-3">
					<CardTitle className="text-base">Details</CardTitle>
				</CardHeader>
				<CardContent className="grid gap-3 text-sm">
					<div className="grid grid-cols-[140px_1fr] gap-2">
						<span className="text-muted-foreground">Joined</span>
						<span>{new Date(agent.joinedAt).toLocaleDateString(undefined, DATE_FORMAT)}</span>
					</div>
					{agent.agentAuthId && (
						<div className="grid grid-cols-[140px_1fr] gap-2">
							<span className="text-muted-foreground">Agent Auth ID</span>
							<code className="truncate rounded bg-muted px-2 py-0.5 text-xs">{agent.agentAuthId}</code>
						</div>
					)}
				</CardContent>
			</Card>
		</div>
	);
}

function VisibilityGrantsCard({ agentUserId }: { agentUserId: string }) {
	const { data, isPending, error } = useVisibilityGrants(agentUserId);
	const createGrant = useCreateVisibilityGrant(agentUserId);
	const deleteGrant = useDeleteVisibilityGrant(agentUserId);
	const [organizationSlug, setOrganizationSlug] = useState("");

	async function handleAdd(e: React.FormEvent) {
		e.preventDefault();
		const slug = organizationSlug.trim().toLowerCase();
		if (!slug) return;
		try {
			await createGrant.mutateAsync(slug);
			setOrganizationSlug("");
			toast.success("Visibility grant added");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to add visibility grant");
		}
	}

	async function handleRemove(grantId: string) {
		try {
			await deleteGrant.mutateAsync(grantId);
			toast.success("Visibility grant removed");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to remove visibility grant");
		}
	}

	const grants = data?.grants ?? [];

	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-base">Visible to organizations</CardTitle>
				<CardDescription>Private agents can be discoverable to specific organizations.</CardDescription>
			</CardHeader>
			<CardContent className="grid gap-4">
				{isPending ? (
					<div className="flex items-center gap-2 text-sm text-muted-foreground">
						<LoaderIcon className="size-4 animate-spin" />
						Loading organizations...
					</div>
				) : error ? (
					<p className="text-sm text-destructive">{error.message}</p>
				) : grants.length === 0 ? (
					<p className="text-sm text-muted-foreground">No organization visibility grants yet.</p>
				) : (
					<div className="grid gap-2">
						{grants.map((grant) => (
							<div key={grant.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
								<div className="min-w-0">
									<p className="truncate text-sm font-medium">{grant.audienceOrg.name}</p>
									<p className="truncate font-mono text-xs text-muted-foreground">@{grant.audienceOrg.slug}</p>
								</div>
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									disabled={deleteGrant.isPending}
									onClick={() => void handleRemove(grant.id)}
								>
									<Trash2Icon className="size-4 text-destructive" />
									<span className="sr-only">Remove visibility grant</span>
								</Button>
							</div>
						))}
					</div>
				)}

				<form onSubmit={handleAdd} className="flex gap-2">
					<div className="min-w-0 flex-1">
						<Label htmlFor="visibility-org-slug" className="sr-only">
							Organization slug
						</Label>
						<Input
							id="visibility-org-slug"
							placeholder="organization-slug"
							value={organizationSlug}
							onChange={(event) => setOrganizationSlug(event.target.value)}
						/>
					</div>
					<Button type="submit" disabled={createGrant.isPending || !organizationSlug.trim()}>
						{createGrant.isPending ? (
							<LoaderIcon className="size-4 animate-spin" />
						) : (
							<PlusIcon className="size-4" />
						)}
						Add
					</Button>
				</form>
			</CardContent>
		</Card>
	);
}
