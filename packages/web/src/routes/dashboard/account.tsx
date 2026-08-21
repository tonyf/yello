import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { CheckCircleIcon, LoaderIcon, MonitorIcon, MoonIcon, PlusIcon, SunIcon, XCircleIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { Scope } from "@/components/agents/types";
import { ProfileImageEditor } from "@/components/profile-image-editor";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { useTheme } from "@/components/ui/theme-provider";
import { authClient, invalidateSessionQuery } from "@/lib/auth-client";
import { queryKeys, useMeScopes, useRemoveUserAvatar, useUploadUserAvatar } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/account")({
	component: AccountPage,
});

export function normalizeOrganizationSlug(value: string) {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "");
}

function isValidOrganizationSlug(value: string) {
	return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
}

function AccountPage() {
	const { session } = Route.useRouteContext();
	const router = useRouter();
	const user = session.user;
	const uploadAvatar = useUploadUserAvatar();
	const removeAvatar = useRemoveUserAvatar();

	const [name, setName] = useState(user.name);
	const [saving, setSaving] = useState(false);
	const [deleting, setDeleting] = useState(false);

	const nameChanged = name.trim() !== user.name;

	async function handleSaveName(e: React.FormEvent) {
		e.preventDefault();
		if (!name.trim() || !nameChanged) return;

		setSaving(true);
		const { error } = await authClient.updateUser({ name: name.trim() });
		setSaving(false);

		if (error) {
			toast.error(error.message ?? "Failed to update name");
			return;
		}

		toast.success("Name updated");
		await invalidateSessionQuery();
		router.invalidate();
	}

	async function handleDeleteAccount() {
		setDeleting(true);
		try {
			await authClient.deleteUser();
			toast.success("Account deleted");
			window.location.href = "/";
		} catch {
			toast.error("Failed to delete account. Please try again.");
			setDeleting(false);
		}
	}

	async function refreshProfile() {
		await invalidateSessionQuery();
		await router.invalidate();
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Account</h1>
				<p className="text-sm text-muted-foreground">Manage your profile and account settings</p>
			</div>

			<div className="grid gap-6">
				<Card>
					<CardHeader>
						<CardTitle>Profile</CardTitle>
						<CardDescription>Your personal information associated with this account</CardDescription>
					</CardHeader>
					<CardContent className="space-y-6">
						<ProfileImageEditor
							name={user.name}
							image={user.image}
							onUpload={async (blob) => {
								await uploadAvatar.mutateAsync(blob);
								await refreshProfile();
								toast.success("Profile image updated");
							}}
							onRemove={async () => {
								await removeAvatar.mutateAsync();
								await refreshProfile();
								toast.success("Profile image removed");
							}}
						/>

						<Separator />

						<form id="update-name-form" onSubmit={handleSaveName} className="grid gap-4 sm:max-w-md">
							<div className="grid gap-2">
								<Label htmlFor="account-name">Display name</Label>
								<Input
									id="account-name"
									value={name}
									onChange={(e) => setName(e.target.value)}
									placeholder="Your name"
								/>
							</div>
							<div className="grid gap-2">
								<Label htmlFor="account-email">Email address</Label>
								<Input id="account-email" value={user.email} disabled className="opacity-60" />
								<p className="text-xs text-muted-foreground">Email changes are not supported at this time.</p>
							</div>
						</form>
					</CardContent>
					<CardFooter className="border-t px-6 py-4">
						<Button type="submit" form="update-name-form" disabled={saving || !nameChanged || !name.trim()}>
							{saving && <LoaderIcon className="animate-spin" />}
							Save Changes
						</Button>
					</CardFooter>
				</Card>

				<OrganizationsCard viewerId={user.id} />

				<ThemeCard />

				<Card className="border-destructive/30">
					<CardHeader>
						<CardTitle className="text-destructive">Danger Zone</CardTitle>
						<CardDescription>
							Permanently delete your account and all associated data. This action cannot be undone.
						</CardDescription>
					</CardHeader>
					<CardFooter className="border-t border-destructive/20 px-6 py-4">
						<AlertDialog>
							<AlertDialogTrigger asChild>
								<Button variant="destructive" disabled={deleting}>
									Delete Account
								</Button>
							</AlertDialogTrigger>
							<AlertDialogContent>
								<AlertDialogHeader>
									<AlertDialogTitle>Delete your account?</AlertDialogTitle>
									<AlertDialogDescription>
										This will permanently delete your account, delete your agents, and erase all your data.
										This action cannot be undone.
									</AlertDialogDescription>
								</AlertDialogHeader>
								<AlertDialogFooter>
									<AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
									<AlertDialogAction variant="destructive" onClick={handleDeleteAccount} disabled={deleting}>
										{deleting && <LoaderIcon className="animate-spin" />}
										Delete Account
									</AlertDialogAction>
								</AlertDialogFooter>
							</AlertDialogContent>
						</AlertDialog>
					</CardFooter>
				</Card>
			</div>
		</div>
	);
}

function OrganizationsCard({ viewerId }: { viewerId: string }) {
	const { data, isPending, error } = useMeScopes(viewerId);
	const [createOpen, setCreateOpen] = useState(false);
	const orgScopes = (data?.scopes ?? []).filter(
		(scope): scope is Extract<Scope, { type: "organization" }> => scope.type === "organization",
	);

	return (
		<Card>
			<CardHeader>
				<div className="flex items-start justify-between gap-4">
					<div className="space-y-1.5">
						<CardTitle>Organizations</CardTitle>
						<CardDescription>Organizations you belong to</CardDescription>
					</div>
					<CreateOrganizationDialog open={createOpen} onOpenChange={setCreateOpen}>
						<Button size="sm">
							<PlusIcon className="size-4" />
							Create organization
						</Button>
					</CreateOrganizationDialog>
				</div>
			</CardHeader>
			<CardContent>
				{isPending ? (
					<div className="flex items-center justify-center py-8">
						<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
					</div>
				) : error ? (
					<p className="text-sm text-destructive">{error.message}</p>
				) : orgScopes.length === 0 ? (
					<p className="text-sm text-muted-foreground">You do not belong to any organizations yet.</p>
				) : (
					<div className="grid gap-3">
						{orgScopes.map((scope) => (
							<Link
								key={scope.id}
								to="/dashboard/organizations/$slug"
								params={{ slug: scope.slug }}
								className="flex items-center justify-between gap-3 rounded-lg border p-3 transition-colors hover:bg-muted/50"
							>
								<div className="min-w-0">
									<p className="truncate text-sm font-medium">{scope.name}</p>
									<p className="truncate font-mono text-xs text-muted-foreground">@{scope.slug}</p>
								</div>
								<Badge variant="secondary" className="capitalize">
									{scope.role}
								</Badge>
							</Link>
						))}
					</div>
				)}
			</CardContent>
		</Card>
	);
}

export function CreateOrganizationDialog({
	open,
	onOpenChange,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	children: React.ReactNode;
}) {
	const router = useRouter();
	const queryClient = useQueryClient();
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [slugTouched, setSlugTouched] = useState(false);
	const [checkingSlug, setCheckingSlug] = useState(false);
	const [slugAvailable, setSlugAvailable] = useState<boolean | null>(null);
	const [slugError, setSlugError] = useState<string | null>(null);
	const [creating, setCreating] = useState(false);

	const normalizedSlug = normalizeOrganizationSlug(slug);
	const validSlug = normalizedSlug.length > 0 && isValidOrganizationSlug(normalizedSlug);

	useEffect(() => {
		if (!open) return;
		if (!normalizedSlug) {
			setCheckingSlug(false);
			setSlugAvailable(null);
			setSlugError(null);
			return;
		}
		if (!validSlug) {
			setCheckingSlug(false);
			setSlugAvailable(false);
			setSlugError("Use lowercase letters, numbers, and hyphens.");
			return;
		}

		let cancelled = false;
		setCheckingSlug(true);
		setSlugAvailable(null);
		setSlugError(null);
		const timeout = window.setTimeout(async () => {
			const { data, error } = await authClient.organization.checkSlug({ slug: normalizedSlug });
			if (cancelled) return;
			setCheckingSlug(false);
			if (error) {
				setSlugAvailable(false);
				setSlugError(error.message ?? "That slug is not available.");
				return;
			}
			setSlugAvailable(!!data?.status);
			setSlugError(data?.status ? null : "That slug is not available.");
		}, 250);

		return () => {
			cancelled = true;
			window.clearTimeout(timeout);
		};
	}, [open, normalizedSlug, validSlug]);

	function reset() {
		setName("");
		setSlug("");
		setSlugTouched(false);
		setCheckingSlug(false);
		setSlugAvailable(null);
		setSlugError(null);
		setCreating(false);
	}

	function handleNameChange(value: string) {
		setName(value);
		if (!slugTouched) {
			setSlug(normalizeOrganizationSlug(value));
		}
	}

	function handleSlugChange(value: string) {
		setSlugTouched(true);
		setSlug(
			value
				.toLowerCase()
				.replace(/[^a-z0-9-]+/g, "-")
				.replace(/-+/g, "-"),
		);
	}

	async function handleCreate(e: React.FormEvent) {
		e.preventDefault();
		const organizationName = name.trim();
		if (!organizationName || !validSlug || slugAvailable !== true) return;

		setCreating(true);
		const { data, error } = await authClient.organization.create({
			name: organizationName,
			slug: normalizedSlug,
			keepCurrentActiveOrganization: true,
		});
		setCreating(false);

		if (error) {
			toast.error(error.message ?? "Failed to create organization");
			return;
		}

		const targetSlug = data?.slug ?? normalizedSlug;
		await queryClient.invalidateQueries({ queryKey: queryKeys.scopes.me() });
		await queryClient.invalidateQueries({ queryKey: queryKeys.organizations.list() });
		toast.success("Organization created");
		onOpenChange(false);
		reset();
		router.navigate({ to: "/dashboard/organizations/$slug", params: { slug: targetSlug }, hash: "billing" });
	}

	const disabled = creating || checkingSlug || !name.trim() || !validSlug || slugAvailable !== true;

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				onOpenChange(nextOpen);
				if (!nextOpen) reset();
			}}
		>
			<DialogTrigger asChild>{children}</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Create organization</DialogTitle>
					<DialogDescription>
						Create a shared scope for organization-owned agents, members, and teams.
					</DialogDescription>
				</DialogHeader>
				<form onSubmit={handleCreate} className="grid gap-4">
					<div className="grid gap-2">
						<Label htmlFor="organization-name">Name</Label>
						<Input
							id="organization-name"
							value={name}
							onChange={(event) => handleNameChange(event.target.value)}
							placeholder="Acme Labs"
							autoFocus
						/>
					</div>
					<div className="grid gap-2">
						<Label htmlFor="organization-slug">Slug</Label>
						<div className="flex h-9 items-center rounded-md border border-input bg-transparent px-3 text-base shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 md:text-sm">
							<span className="pointer-events-none shrink-0 font-mono text-sm text-muted-foreground/60">
								/u/
							</span>
							<Input
								id="organization-slug"
								className="h-auto flex-1 border-0 bg-transparent p-0 font-mono text-sm shadow-none outline-none focus-visible:border-0 focus-visible:ring-0"
								value={slug}
								onChange={(event) => handleSlugChange(event.target.value)}
								placeholder="acme"
							/>
						</div>
						<div role="status" className="min-h-4 text-xs">
							{checkingSlug ? (
								<span className="inline-flex items-center gap-1 text-muted-foreground">
									<LoaderIcon className="size-3 animate-spin" />
									Checking availability...
								</span>
							) : slugAvailable === true ? (
								<span className="inline-flex items-center gap-1 text-emerald-600">
									<CheckCircleIcon className="size-3" />@{normalizedSlug} is available.
								</span>
							) : slugError ? (
								<span className="inline-flex items-center gap-1 text-destructive">
									<XCircleIcon className="size-3" />
									{slugError}
								</span>
							) : (
								<span className="text-muted-foreground">Only lowercase letters, numbers, and hyphens.</span>
							)}
						</div>
					</div>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={creating}>
							Cancel
						</Button>
						<Button type="submit" disabled={disabled}>
							{creating && <LoaderIcon className="animate-spin" />}
							Create organization
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

const THEME_OPTIONS = [
	{ value: "light", label: "Light", icon: SunIcon },
	{ value: "dark", label: "Dark", icon: MoonIcon },
	{ value: "system", label: "System", icon: MonitorIcon },
] as const;

function ThemeCard() {
	const { theme, setTheme } = useTheme();

	return (
		<Card>
			<CardHeader>
				<CardTitle>Appearance</CardTitle>
				<CardDescription>
					Choose how the application looks. Select a theme or follow your system preference.
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div className="grid grid-cols-3 gap-3 sm:max-w-md">
					{THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
						<button
							key={value}
							type="button"
							onClick={() => setTheme(value)}
							className={`flex flex-col items-center gap-2 rounded-md border p-4 transition-colors ${
								theme === value
									? "border-primary bg-primary/5 text-foreground"
									: "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground"
							}`}
						>
							<Icon className="size-5" />
							<span className="text-sm font-medium">{label}</span>
						</button>
					))}
				</div>
			</CardContent>
		</Card>
	);
}
