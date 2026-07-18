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
import { useUpdateAgent } from "@/lib/queries";
import type { Agent } from "./types";
import { UsernameField } from "./username-field";

export function EditAgentDialog({ agent, onClose }: { agent: Agent | null; onClose: () => void }) {
	const updateAgent = useUpdateAgent();

	const form = useForm({
		defaultValues: {
			username: "",
			name: "",
			description: "",
			internalDescription: "",
			isPublic: false,
		},
		onSubmit: async ({ value }) => {
			if (!agent) return;
			try {
				await updateAgent.mutateAsync({
					userId: agent.userId,
					patch: {
						name: value.name.trim(),
						...(!agent.username ? { username: value.username.trim() || undefined } : {}),
						description: value.description.trim(),
						internalDescription: value.internalDescription.trim(),
						isPublic: value.isPublic,
					},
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
		form.setFieldValue("internalDescription", agent.agentInternalDescription ?? "");
		form.setFieldValue("isPublic", agent.isPublic ?? false);
	}, [agent, form]);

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
									ownerHandle={agent?.ownerHandle}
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

						<form.Field name="internalDescription">
							{(field) => (
								<div className="grid gap-2">
									<Label htmlFor="edit-internal-description">Internal description</Label>
									<Textarea
										id="edit-internal-description"
										value={field.state.value}
										onChange={(e) => field.handleChange(e.target.value)}
										rows={2}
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
										<Label htmlFor="edit-public">Public</Label>
										<p className="text-xs text-muted-foreground">
											Allow external agents to discover this agent in the public directory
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
