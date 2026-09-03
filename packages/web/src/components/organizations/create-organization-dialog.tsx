import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { CheckCircleIcon, LoaderIcon, XCircleIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import { authClient } from "@/lib/auth-client";
import { queryKeys } from "@/lib/queries";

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

export function CreateOrganizationDialog({
	open,
	onOpenChange,
	children,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	children: ReactNode;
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
		if (!normalizedSlug || !validSlug) {
			setCheckingSlug(false);
			setSlugAvailable(normalizedSlug ? false : null);
			setSlugError(normalizedSlug ? "Use lowercase letters, numbers, and hyphens." : null);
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
			setSlugAvailable(!error && Boolean(data?.status));
			setSlugError(error?.message ?? (data?.status ? null : "That slug is not available."));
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

	async function handleCreate(event: FormEvent) {
		event.preventDefault();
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
		await queryClient.invalidateQueries({ queryKey: queryKeys.scopes.me() });
		await queryClient.invalidateQueries({ queryKey: queryKeys.organizations.list() });
		toast.success("Organization created");
		onOpenChange(false);
		reset();
		void router.navigate({
			to: "/dashboard/settings/organizations/$slug",
			params: { slug: data?.slug ?? normalizedSlug },
			hash: "billing",
		});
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
					<DialogDescription>Create a shared scope for organization-owned agents and members.</DialogDescription>
				</DialogHeader>
				<form onSubmit={handleCreate} className="grid gap-4">
					<div className="grid gap-2">
						<Label htmlFor="organization-name">Name</Label>
						<Input
							id="organization-name"
							value={name}
							onChange={(event) => {
								setName(event.target.value);
								if (!slugTouched) setSlug(normalizeOrganizationSlug(event.target.value));
							}}
							placeholder="Acme Labs"
							autoFocus
						/>
					</div>
					<div className="grid gap-2">
						<Label htmlFor="organization-slug">Slug</Label>
						<div className="flex h-9 items-center rounded-md border border-input px-3 shadow-xs focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50">
							<span className="pointer-events-none shrink-0 font-mono text-sm text-muted-foreground/60">
								/u/
							</span>
							<Input
								id="organization-slug"
								className="h-auto flex-1 border-0 p-0 font-mono text-sm shadow-none focus-visible:ring-0"
								value={slug}
								onChange={(event) => {
									setSlugTouched(true);
									setSlug(normalizeOrganizationSlug(event.target.value));
								}}
								placeholder="acme"
							/>
						</div>
						<div role="status" className="min-h-4 text-xs">
							{checkingSlug ? (
								<span className="inline-flex items-center gap-1 text-muted-foreground">
									<LoaderIcon className="size-3 animate-spin" /> Checking availability...
								</span>
							) : slugAvailable ? (
								<span className="inline-flex items-center gap-1 text-emerald-600">
									<CheckCircleIcon className="size-3" />@{normalizedSlug} is available.
								</span>
							) : slugError ? (
								<span className="inline-flex items-center gap-1 text-destructive">
									<XCircleIcon className="size-3" /> {slugError}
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
							{creating && <LoaderIcon className="animate-spin" />} Create organization
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
