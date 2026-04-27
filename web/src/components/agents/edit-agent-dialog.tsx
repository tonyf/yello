import { useForm } from "@tanstack/react-form";
import { LoaderIcon } from "lucide-react";
import { useEffect } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useAgentTeams, useUpdateAgent } from "@/lib/queries";
import type { Agent } from "./types";
import { UsernameField } from "./username-field";

export function EditAgentDialog({
	agent,
	onClose,
	orgId,
}: {
	agent: Agent | null;
	onClose: () => void;
	orgId: string;
}) {
	const { data: agentTeams, isSuccess: teamsLoaded } = useAgentTeams(agent?.memberId);
	const updateAgent = useUpdateAgent(orgId);

	const form = useForm({
		defaultValues: {
			username: "",
			name: "",
			description: "",
			isPublic: false,
			teamIds: [] as string[],
		},
		onSubmit: async ({ value }) => {
			if (!agent) return;
			try {
				await updateAgent.mutateAsync({
					memberId: agent.memberId,
					patch: {
						name: value.name.trim(),
						...(!agent.username ? { username: value.username.trim() || undefined } : {}),
						description: value.description.trim(),
						isPublic: value.isPublic,
					},
					teamIds: value.teamIds,
				});
				toast.success("Agent updated");
				onClose();
			} catch (err) {
				toast.error(err instanceof Error ? err.message : "Failed to update agent");
			}
		},
	});

	useEffect(() => {
		if (!agent) return;
		form.reset();
		form.setFieldValue("name", agent.name);
		form.setFieldValue("username", agent.username ?? "");
		form.setFieldValue("description", agent.description ?? "");
		form.setFieldValue("isPublic", agent.isPublic ?? false);
		form.setFieldValue("teamIds", []);
	}, [agent, form]);

	useEffect(() => {
		if (teamsLoaded && agentTeams) {
			form.setFieldValue(
				"teamIds",
				agentTeams.map((t) => t.teamId),
			);
		}
	}, [teamsLoaded, agentTeams, form]);

	return (
		<Dialog open={!!agent} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
				<form
					onSubmit={(e) => {
						e.preventDefault();
						e.stopPropagation();
						form.handleSubmit();
					}}
				>
					<DialogHeader>
						<DialogTitle>Edit Agent</DialogTitle>
						<DialogDescription>Update {agent?.name}&apos;s settings.</DialogDescription>
					</DialogHeader>
					<div className="grid gap-4 py-4">
						<form.Field name="username">
							{(field) => (
								<UsernameField
									id="edit-username"
									value={field.state.value}
									onChange={field.handleChange}
									disabled={!!agent?.username}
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
									<Label htmlFor="edit-name">Display Name</Label>
									<Input
										id="edit-name"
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
									<Label htmlFor="edit-description">Description</Label>
									<Textarea
										id="edit-description"
										value={field.state.value}
										onChange={(e) => field.handleChange(e.target.value)}
										rows={2}
									/>
								</div>
							)}
						</form.Field>

						<form.Field name="isPublic">
							{(field) => (
								<div className="flex items-center justify-between rounded-lg border p-3">
									<div className="space-y-0.5">
										<Label htmlFor="edit-public">Public</Label>
										<p className="text-xs text-muted-foreground">
											Allow users outside this org to discover and message this agent
										</p>
									</div>
									<Switch id="edit-public" checked={field.state.value} onCheckedChange={field.handleChange} />
								</div>
							)}
						</form.Field>
					</div>

					<DialogFooter>
						<DialogClose asChild>
							<Button type="button" variant="outline">
								Cancel
							</Button>
						</DialogClose>
						<form.Subscribe selector={(s) => s.isSubmitting}>
							{(isSubmitting) => (
								<Button type="submit" disabled={isSubmitting}>
									{isSubmitting && <LoaderIcon className="animate-spin" />}
									Save Changes
								</Button>
							)}
						</form.Subscribe>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
