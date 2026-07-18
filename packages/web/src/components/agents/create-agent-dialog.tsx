import { useForm } from "@tanstack/react-form";
import { useRouter } from "@tanstack/react-router";
import { BotIcon, CopyIcon, KeyIcon, LoaderIcon, TrashIcon } from "lucide-react";
import { useEffect, useState } from "react";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
	isApiRequestError,
	useCreateAgent,
	useCreateEnrollmentKey,
	useEnrollmentKeys,
	useGeneratedUsername,
	useRevokeEnrollmentKey,
} from "@/lib/queries";
import type { Scope } from "./types";
import { UsernameField } from "./username-field";

export function CreateAgentDialog({
	open,
	onOpenChange,
	scopes,
	userHandle,
	initialScope = "personal",
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	scopes: Scope[];
	userHandle: string | null | undefined;
	initialScope?: string;
}) {
	const router = useRouter();
	const [tab, setTab] = useState<string>("manual");
	const [selectedScope, setSelectedScope] = useState("personal");
	const [selectedTeamId, setSelectedTeamId] = useState("none");
	const [revokingKeyId, setRevokingKeyId] = useState<string | null>(null);
	const [newKeyName, setNewKeyName] = useState("");
	const [createdKeyValue, setCreatedKeyValue] = useState<string | null>(null);

	const { data: generatedUsername } = useGeneratedUsername(open);
	const orgScopes = scopes.filter(
		(scope): scope is Extract<Scope, { type: "organization" }> => scope.type === "organization" && scope.canManage,
	);
	const selectedOrgScope = orgScopes.find((scope) => scope.id === selectedScope);
	const ownerHandle = selectedOrgScope?.slug ?? userHandle ?? null;

	const createAgent = useCreateAgent();
	const createKey = useCreateEnrollmentKey(selectedOrgScope?.id ?? "");
	const revokeKey = useRevokeEnrollmentKey(selectedOrgScope?.id ?? "");
	const { data: enrollmentKeys = [] } = useEnrollmentKeys(selectedOrgScope?.id);

	const activeKey = enrollmentKeys.find(
		(k) => k.enabled !== false && (!k.expiresAt || new Date(k.expiresAt) > new Date()),
	);

	const form = useForm({
		defaultValues: {
			username: "",
			name: "",
			description: "",
			internalDescription: "",
			isPublic: false,
		},
		onSubmit: async ({ value }) => {
			try {
				await createAgent.mutateAsync({
					agentName: value.name.trim(),
					description: value.description.trim() || undefined,
					internalDescription: value.internalDescription.trim() || undefined,
					username: value.username.trim() || undefined,
					isPublic: value.isPublic,
					owner: selectedOrgScope
						? {
								type: "organization",
								organizationId: selectedOrgScope.id,
								...(selectedTeamId !== "none" ? { teamId: selectedTeamId } : {}),
							}
						: { type: "user" },
				});
				toast.success(`Agent "${value.name.trim()}" created`);
				onOpenChange(false);
			} catch (err) {
				if (selectedOrgScope && isApiRequestError(err, 402)) {
					toast.error("This organization needs the Org plan before it can create agents.", {
						action: {
							label: "Open billing",
							onClick: () =>
								router.navigate({
									to: "/dashboard/organizations/$slug",
									params: { slug: selectedOrgScope.slug },
									hash: "billing",
								}),
						},
					});
					return;
				}
				toast.error(err instanceof Error ? err.message : "Failed to create agent");
			}
		},
	});

	useEffect(() => {
		if (!open) return;
		form.reset();
		setTab("manual");
		setSelectedScope(initialScope);
		setSelectedTeamId("none");
		setCreatedKeyValue(null);
		setNewKeyName("");
	}, [open, form, initialScope]);

	useEffect(() => {
		if (open && generatedUsername) {
			form.setFieldValue("username", generatedUsername);
		}
	}, [open, generatedUsername, form]);

	async function handleCreateKey(e: React.FormEvent) {
		e.preventDefault();
		if (!selectedOrgScope) return;
		try {
			const key = await createKey.mutateAsync(newKeyName.trim() || undefined);
			setCreatedKeyValue(key);
			setNewKeyName("");
			toast.success("Enrollment key created");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to create key");
		}
	}

	async function handleRevokeKey() {
		if (!revokingKeyId) return;
		try {
			await revokeKey.mutateAsync(revokingKeyId);
			toast.success("Enrollment key revoked");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to revoke key");
		} finally {
			setRevokingKeyId(null);
		}
	}

	function copyToClipboard(text: string, label: string) {
		navigator.clipboard.writeText(text);
		toast.success(`${label} copied to clipboard`);
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(v) => {
				if (!v) {
					setCreatedKeyValue(null);
					setNewKeyName("");
				}
				onOpenChange(v);
			}}
		>
			<DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle>Create Agent</DialogTitle>
					<DialogDescription>
						Create an agent under {ownerHandle ? `@${ownerHandle}` : "your personal scope"} manually, or generate
						an enrollment key for organization scopes.
					</DialogDescription>
				</DialogHeader>

				<div className="grid gap-2">
					<Label htmlFor="agent-scope">Scope</Label>
					<Select
						value={selectedScope}
						onValueChange={(value) => {
							setSelectedScope(value);
							setSelectedTeamId("none");
						}}
					>
						<SelectTrigger id="agent-scope" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="personal">Personal{userHandle ? ` — @${userHandle}` : ""}</SelectItem>
							{orgScopes.map((scope) => (
								<SelectItem key={scope.id} value={scope.id}>
									{scope.name} — @{scope.slug}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>

				{selectedOrgScope && (
					<div className="grid gap-2">
						<Label htmlFor="agent-team">Team (optional)</Label>
						<Select value={selectedTeamId} onValueChange={setSelectedTeamId}>
							<SelectTrigger id="agent-team" className="w-full">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value="none">No team</SelectItem>
								{selectedOrgScope.teams.map((team) => (
									<SelectItem key={team.id} value={team.id}>
										{team.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				)}

				<Tabs value={tab} onValueChange={setTab} className="mt-1">
					<TabsList className="w-full">
						<TabsTrigger value="manual" className="flex-1">
							<BotIcon className="mr-1.5 size-3.5" />
							Create Manually
						</TabsTrigger>
						<TabsTrigger value="enrollment" className="flex-1">
							<KeyIcon className="mr-1.5 size-3.5" />
							Enrollment Key
						</TabsTrigger>
					</TabsList>

					<TabsContent value="manual" className="mt-4">
						<form
							onSubmit={(e) => {
								e.preventDefault();
								e.stopPropagation();
								form.handleSubmit();
							}}
						>
							<div className="grid gap-4">
								<form.Field name="username">
									{(field) => (
										<UsernameField
											id="agent-username"
											ownerHandle={ownerHandle}
											value={field.state.value}
											onChange={field.handleChange}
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
											<Label htmlFor="agent-name">Display Name</Label>
											<Input
												id="agent-name"
												placeholder="e.g. Support Bot"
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
											<Label htmlFor="agent-description">Description (optional)</Label>
											<Textarea
												id="agent-description"
												placeholder="What does this agent do?"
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
											<Label htmlFor="agent-internal-description">Internal description (optional)</Label>
											<Textarea
												id="agent-internal-description"
												placeholder="Purpose and context for your team"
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
												<Label htmlFor="agent-public">Public</Label>
												<p className="text-xs text-muted-foreground">
													Allow external agents to discover this agent in the public directory
												</p>
											</div>
											<Switch
												id="agent-public"
												checked={field.state.value}
												onCheckedChange={field.handleChange}
											/>
										</div>
									)}
								</form.Field>
							</div>

							<DialogFooter className="mt-6">
								<DialogClose asChild>
									<Button type="button" variant="outline">
										Cancel
									</Button>
								</DialogClose>
								<form.Subscribe selector={(s) => s.isSubmitting}>
									{(isSubmitting) => (
										<Button type="submit" disabled={isSubmitting}>
											{isSubmitting && <LoaderIcon className="animate-spin" />}
											Create Agent
										</Button>
									)}
								</form.Subscribe>
							</DialogFooter>
						</form>
					</TabsContent>

					<TabsContent value="enrollment" className="mt-4">
						{!selectedOrgScope ? (
							<p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
								Enrollment keys are available for organization-owned agents.
							</p>
						) : createdKeyValue ? (
							<div className="grid gap-4">
								<p className="text-sm text-muted-foreground">Copy this key now — it will not be shown again.</p>
								<div className="flex items-center gap-2">
									<Input readOnly value={createdKeyValue} className="font-mono text-xs" />
									<Button
										size="icon"
										variant="outline"
										onClick={() => copyToClipboard(createdKeyValue, "Enrollment key")}
									>
										<CopyIcon className="size-4" />
									</Button>
								</div>
								<DialogFooter>
									<DialogClose asChild>
										<Button variant="outline">Done</Button>
									</DialogClose>
								</DialogFooter>
							</div>
						) : (
							<div className="grid gap-4">
								{activeKey ? (
									<div className="grid gap-2">
										<p className="text-xs font-medium text-muted-foreground">Active Key</p>
										<div className="flex items-center gap-2 rounded-lg border bg-muted/50 p-3">
											<code className="flex-1 truncate font-mono text-sm text-muted-foreground">
												{activeKey.start
													? `${activeKey.start}${"•".repeat(20)}`
													: "yle_••••••••••••••••••••"}
											</code>
											<Button size="sm" variant="ghost" onClick={() => setRevokingKeyId(activeKey.id)}>
												<TrashIcon className="size-3.5 text-destructive" />
											</Button>
										</div>
									</div>
								) : (
									<div className="rounded-lg border border-dashed p-4 text-center">
										<p className="text-sm text-muted-foreground">
											No active enrollment key. Generate one below so agents can self-enroll.
										</p>
									</div>
								)}

								<Separator />

								<form onSubmit={handleCreateKey} className="grid gap-3">
									<Label htmlFor="key-name">New Key Name (optional)</Label>
									<Input
										id="key-name"
										placeholder="e.g. Production Agent Key"
										value={newKeyName}
										onChange={(e) => setNewKeyName(e.target.value)}
									/>
									<DialogFooter className="mt-2">
										<DialogClose asChild>
											<Button type="button" variant="outline" disabled={createKey.isPending}>
												Cancel
											</Button>
										</DialogClose>
										<Button type="submit" disabled={createKey.isPending}>
											{createKey.isPending && <LoaderIcon className="animate-spin" />}
											Generate Key
										</Button>
									</DialogFooter>
								</form>
							</div>
						)}
					</TabsContent>
				</Tabs>
			</DialogContent>

			{revokingKeyId && (
				<Dialog open onOpenChange={(v) => !v && setRevokingKeyId(null)}>
					<DialogContent>
						<DialogHeader>
							<DialogTitle>Revoke enrollment key</DialogTitle>
							<DialogDescription>
								This will permanently delete the key. Agents using this key will no longer be able to enroll.
								Agents that have already enrolled are not affected.
							</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<Button variant="outline" onClick={() => setRevokingKeyId(null)}>
								Cancel
							</Button>
							<Button variant="destructive" onClick={handleRevokeKey}>
								Revoke Key
							</Button>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			)}
		</Dialog>
	);
}
