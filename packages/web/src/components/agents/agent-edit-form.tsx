import { useForm } from "@tanstack/react-form";
import { LoaderIcon, SaveIcon } from "lucide-react";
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
import { useUpdateAgent } from "@/lib/queries";

type AgentPatch = {
	name?: string;
	username?: string;
	description?: string;
	isPublic?: boolean;
};

/**
 * Agent profile edit form (Settings tab on the agent detail page).
 *
 * Covers name, username (settable once — the server rejects changes after it is
 * set), description, and the public visibility toggle. Only changed fields are
 * sent in the PATCH body. Server-side validation errors (e.g. invalid or taken
 * usernames) are surfaced inline next to the save button.
 */
export function AgentEditForm({ agent }: { agent: AgentDetail }) {
	const updateAgent = useUpdateAgent(agent.organizationId);
	const [serverError, setServerError] = useState<string | null>(null);

	const form = useForm({
		defaultValues: {
			name: agent.name,
			username: agent.username ?? "",
			description: agent.description ?? "",
			isPublic: agent.isPublic ?? false,
		},
		onSubmit: async ({ value }) => {
			setServerError(null);

			const patch: AgentPatch = {};
			const name = value.name.trim();
			if (name !== agent.name) patch.name = name;
			const username = value.username.trim();
			if (!agent.username && username) patch.username = username;
			const description = value.description.trim();
			if (description !== (agent.description ?? "")) patch.description = description;
			if (value.isPublic !== (agent.isPublic ?? false)) patch.isPublic = value.isPublic;

			if (Object.keys(patch).length === 0) {
				toast.info("No changes to save");
				return;
			}

			try {
				await updateAgent.mutateAsync({ memberId: agent.memberId, patch });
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
					<CardTitle className="text-base">Agent Settings</CardTitle>
					<CardDescription>Update this agent's profile information and visibility.</CardDescription>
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
									orgSlug={agent.organizationSlug}
									value={field.state.value}
									onChange={field.handleChange}
									disabled={!!agent.username}
								/>
							)}
						</form.Field>

						<form.Field
							name="name"
							validators={{
								onSubmit: ({ value }) => (!value.trim() ? "Display name is required" : undefined),
							}}
						>
							{(field) => (
								<div className="grid gap-2">
									<Label htmlFor="detail-name">Display Name</Label>
									<Input
										id="detail-name"
										value={field.state.value}
										onChange={(e) => field.handleChange(e.target.value)}
										onBlur={field.handleBlur}
									/>
									<FieldError
										errors={field.state.meta.errors.map((e) => ({
											message: String(e),
										}))}
									/>
								</div>
							)}
						</form.Field>

						<form.Field name="description">
							{(field) => (
								<div className="grid gap-2">
									<Label htmlFor="detail-description">Description</Label>
									<Textarea
										id="detail-description"
										value={field.state.value}
										onChange={(e) => field.handleChange(e.target.value)}
										rows={3}
									/>
								</div>
							)}
						</form.Field>

						<form.Field name="isPublic">
							{(field) => (
								<div className="flex items-center justify-between rounded-lg border p-3">
									<div className="space-y-0.5">
										<Label htmlFor="detail-public">Public</Label>
										<p className="text-xs text-muted-foreground">
											Allow anyone to discover and message this agent in the public directory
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
