import { createFileRoute, useRouter } from "@tanstack/react-router";
import { LoaderIcon, MonitorIcon, MoonIcon, SunIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { Scope } from "@/components/agents/types";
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
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { useTheme } from "@/components/ui/theme-provider";
import { authClient } from "@/lib/auth-client";
import { useMeScopes } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/account")({
	component: AccountPage,
});

function initials(name: string) {
	return name
		.split(" ")
		.map((n) => n[0])
		.join("")
		.toUpperCase()
		.slice(0, 2);
}

function AccountPage() {
	const { session } = Route.useRouteContext();
	const router = useRouter();
	const user = session.user;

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
						<div className="flex items-center gap-4">
							<Avatar className="size-16 rounded-md after:rounded-md">
								{user.image && <AvatarImage src={user.image} alt={user.name} className="rounded-md" />}
								<AvatarFallback className="rounded-md text-lg">{initials(user.name)}</AvatarFallback>
							</Avatar>
							<div className="min-w-0">
								<p className="font-medium">{user.name}</p>
								<p className="text-sm text-muted-foreground">{user.email}</p>
							</div>
						</div>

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

				<OrganizationsCard />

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

function OrganizationsCard() {
	const { data, isPending, error } = useMeScopes();
	const orgScopes = (data?.scopes ?? []).filter(
		(scope): scope is Extract<Scope, { type: "organization" }> => scope.type === "organization",
	);

	return (
		<Card>
			<CardHeader>
				<CardTitle>Organizations</CardTitle>
				<CardDescription>Organizations you belong to</CardDescription>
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
							<div key={scope.id} className="flex items-center justify-between gap-3 rounded-lg border p-3">
								<div className="min-w-0">
									<p className="truncate text-sm font-medium">{scope.name}</p>
									<p className="truncate font-mono text-xs text-muted-foreground">@{scope.slug}</p>
								</div>
								<Badge variant="secondary" className="capitalize">
									{scope.role}
								</Badge>
							</div>
						))}
					</div>
				)}
			</CardContent>
		</Card>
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
