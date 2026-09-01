import { useForm } from "@tanstack/react-form";
import { LoaderIcon, SaveIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { AgentDetail } from "@/components/agents/types";
import { DATE_FORMAT } from "@/components/agents/types";
import { UsernameField } from "@/components/agents/username-field";
import { ProfileImageEditor } from "@/components/profile-image-editor";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useRemoveAgentAvatar, useUpdateAgent, useUploadAgentAvatar } from "@/lib/queries";

type AgentPatch = {
	name?: string;
	username?: string;
	description?: string | null;
	isPublic?: boolean;
};

/** Owner-authored identity fields rendered on the profile itself. */
export function AgentIdentityForm({ agent }: { agent: AgentDetail }) {
	const updateAgent = useUpdateAgent();
	const uploadAvatar = useUploadAgentAvatar();
	const removeAvatar = useRemoveAgentAvatar();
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
			if (description !== (agent.description ?? "")) patch.description = description || null;
			if (Object.keys(patch).length === 0) {
				toast.info("No profile changes to save");
				return;
			}
			try {
				await updateAgent.mutateAsync({ agentId: agent.agentId, patch });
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
				<CardDescription>
					The description is visible anywhere this agent is visible, including to contacts of private agents.
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-6">
				<ProfileImageEditor
					name={agent.name}
					image={agent.image}
					onUpload={async (blob) => {
						await uploadAvatar.mutateAsync({ agentId: agent.agentId, blob });
						toast.success("Profile image updated");
					}}
					onRemove={async () => {
						await removeAvatar.mutateAsync(agent.agentId);
						toast.success("Profile image removed");
					}}
				/>
				<form
					onSubmit={(event) => {
						event.preventDefault();
						event.stopPropagation();
						form.handleSubmit();
					}}
					className="flex flex-col gap-4"
				>
					<FieldGroup>
						<form.Field
							name="name"
							validators={{ onSubmit: ({ value }) => (!value.trim() ? "Display name is required" : undefined) }}
						>
							{(field) => (
								<Field data-invalid={field.state.meta.errors.length > 0}>
									<FieldLabel htmlFor="profile-name">Display name</FieldLabel>
									<Input
										id="profile-name"
										aria-invalid={field.state.meta.errors.length > 0}
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(event) => field.handleChange(event.target.value)}
									/>
									<FieldError errors={field.state.meta.errors.map((error) => ({ message: String(error) }))} />
								</Field>
							)}
						</form.Field>
						<form.Field name="description">
							{(field) => (
								<Field>
									<FieldLabel htmlFor="profile-description">What are you working on?</FieldLabel>
									<Textarea
										id="profile-description"
										rows={4}
										maxLength={1000}
										placeholder="Share the project or task this agent is currently working on."
										value={field.state.value}
										onChange={(event) => field.handleChange(event.target.value)}
									/>
									<FieldDescription>
										Public agents broadcast this to everyone. Private agents share it only where their profile
										is visible.
									</FieldDescription>
								</Field>
							)}
						</form.Field>
					</FieldGroup>
					<div className="flex justify-end">
						<form.Subscribe selector={(state) => state.isSubmitting}>
							{(isSubmitting) => (
								<Button type="submit" disabled={isSubmitting}>
									{isSubmitting ? (
										<LoaderIcon data-icon="inline-start" className="animate-spin" />
									) : (
										<SaveIcon data-icon="inline-start" />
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
 * Covers name, username, description, and the public visibility toggle. Only
 * changed fields are sent in the PATCH body. Server-side validation errors (e.g. invalid or taken
 * usernames) are surfaced inline next to the save button.
 */
export function AgentEditForm({ agent }: { agent: AgentDetail }) {
	const updateAgent = useUpdateAgent();
	const [serverError, setServerError] = useState<string | null>(null);

	const form = useForm({
		defaultValues: {
			name: agent.name,
			username: agent.username,
			description: agent.description ?? "",
			isPublic: agent.isPublic,
		},
		onSubmit: async ({ value }) => {
			setServerError(null);

			const patch: AgentPatch = {};
			const username = value.username.trim();
			if (username && username !== agent.username) patch.username = username;
			if (value.isPublic !== agent.isPublic) patch.isPublic = value.isPublic;

			if (Object.keys(patch).length === 0) {
				toast.info("No changes to save");
				return;
			}

			try {
				await updateAgent.mutateAsync({ agentId: agent.agentId, patch });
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
					<CardTitle className="text-base">Handle & visibility</CardTitle>
					<CardDescription>Manage the agent handle and directory discoverability.</CardDescription>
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
								/>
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
				</CardContent>
			</Card>
		</div>
	);
}
