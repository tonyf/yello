import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { BILLING_PLANS } from "@yellobook/server/billing";
import { useCustomer } from "autumn-js/react";
import { CheckCircleIcon, LoaderIcon, XCircleIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group";
import { authClient } from "@/lib/auth-client";
import { queryKeys, useOrganizationCreationAccess } from "@/lib/queries";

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
	const { refetch: refetchCustomer } = useCustomer();
	const { data: session } = authClient.useSession();
	const access = useOrganizationCreationAccess(session?.user.id, open);
	const canCreate = !access.isError && access.data?.available === true && access.data.allowed;
	const [openingBilling, setOpeningBilling] = useState(false);
	const queryClient = useQueryClient();
	const [name, setName] = useState("");
	const [slug, setSlug] = useState("");
	const [slugTouched, setSlugTouched] = useState(false);
	const [creating, setCreating] = useState(false);
	const [createError, setCreateError] = useState<string | null>(null);
	const normalizedSlug = normalizeOrganizationSlug(slug);
	const validSlug = normalizedSlug.length > 0 && isValidOrganizationSlug(normalizedSlug);

	const { checkingSlug, slugAvailable, slugError, resetAvailability } = useSlugAvailability(
		normalizedSlug,
		validSlug,
		open,
	);

	function reset() {
		setName("");
		setSlug("");
		setSlugTouched(false);
		resetAvailability();
		setCreating(false);
		setCreateError(null);
	}

	async function handleCreate(event: FormEvent) {
		event.preventDefault();
		const organizationName = name.trim();

		if (!canCreate || !organizationName || !validSlug || slugAvailable !== true) return;
		setCreating(true);
		setCreateError(null);

		try {
			const { data, error } = await authClient.organization.create({
				name: organizationName,
				slug: normalizedSlug,
				keepCurrentActiveOrganization: true,
			});

			setCreating(false);

			if (error) {
				setCreateError(error.message ?? "Failed to create organization");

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
		} catch (error) {
			setCreateError(error instanceof Error ? error.message : "Failed to create organization");
		} finally {
			setCreating(false);
		}
	}

	async function openPersonalBilling() {
		setOpeningBilling(true);
		setCreateError(null);

		try {
			const { error } = await authClient.organization.setActive({ organizationId: null });

			if (error) throw new Error(error.message ?? "Could not switch to personal billing");
			await refetchCustomer({ throwOnError: true });
			await queryClient.invalidateQueries({ queryKey: queryKeys.billing.all() });
			await router.navigate({ to: "/dashboard/billing" });
			onOpenChange(false);
		} catch (error) {
			setCreateError(error instanceof Error ? error.message : "Could not open personal billing");
		} finally {
			setOpeningBilling(false);
		}
	}

	const disabled =
		!canCreate || openingBilling || creating || checkingSlug || !name.trim() || !validSlug || slugAvailable !== true;

	return (
		<Dialog
			open={open}
			onOpenChange={(nextOpen) => {
				if (creating) return;
				onOpenChange(nextOpen);

				if (!nextOpen) reset();
			}}
		>
			<DialogTrigger asChild>{children}</DialogTrigger>
			<DialogContent showCloseButton={!creating} className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Create organization</DialogTitle>
					<DialogDescription>Create a workspace for your team, its agents, and shared billing.</DialogDescription>
				</DialogHeader>
				<p className="text-sm text-muted-foreground">
					Creating an organization requires Teams on your personal account. Teams costs $
					{BILLING_PLANS.org.monthlyPrice}/seat/month, with a {BILLING_PLANS.org.minimumSeats}-seat minimum ($
					{BILLING_PLANS.org.monthlyPrice * BILLING_PLANS.org.minimumSeats}/month). Each organization has its own
					paid subscription.
				</p>
				{!canCreate && (
					<OrganizationCreationAccess
						access={access}
						openPersonalBilling={openPersonalBilling}
						openingBilling={openingBilling}
					/>
				)}

				<form onSubmit={handleCreate} aria-busy={creating} className="flex flex-col gap-4">
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="organization-name">Name</FieldLabel>
							<Input
								id="organization-name"
								disabled={creating}
								required
								value={name}
								onChange={(event) => {
									setName(event.target.value);

									if (!slugTouched) setSlug(normalizeOrganizationSlug(event.target.value));
								}}
								placeholder="Acme Labs"
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="organization-slug">Slug</FieldLabel>
							<InputGroup>
								<InputGroupAddon>
									<InputGroupText>/u/</InputGroupText>
								</InputGroupAddon>
								<InputGroupInput
									id="organization-slug"
									disabled={creating}
									aria-invalid={!!slugError}
									aria-describedby="organization-slug-status"
									value={slug}
									onChange={(event) => {
										setSlugTouched(true);
										setSlug(normalizeOrganizationSlug(event.target.value));
									}}
									placeholder="acme"
								/>
							</InputGroup>
							<OrganizationSlugStatus
								checkingSlug={checkingSlug}
								slugAvailable={slugAvailable}
								normalizedSlug={normalizedSlug}
								slugError={slugError}
							/>
						</Field>
					</FieldGroup>
					{createError && (
						<Alert variant="destructive">
							<AlertTitle>Organization could not be created</AlertTitle>
							<AlertDescription>{createError}</AlertDescription>
						</Alert>
					)}
					<DialogFooter>
						<Button
							type="button"
							variant="outline"
							onClick={() => {
								onOpenChange(false);
								reset();
							}}
							disabled={creating}
						>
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

type SlugAvailability = { slug: string; available: boolean | null; error: string | null };

function OrganizationSlugStatus({
	checkingSlug,
	slugAvailable,
	normalizedSlug,
	slugError,
}: {
	checkingSlug: boolean;
	slugAvailable: boolean | null;
	normalizedSlug: string;
	slugError: string | null;
}) {
	return (
		<output id="organization-slug-status" className="block min-h-4 text-xs">
			{checkingSlug ? (
				<span className="inline-flex items-center gap-1 text-muted-foreground">
					<LoaderIcon className="size-3 animate-spin" /> Checking availability...
				</span>
			) : slugAvailable ? (
				<span className="inline-flex items-center gap-1 text-foreground">
					<CheckCircleIcon className="size-3" />@{normalizedSlug} is available.
				</span>
			) : slugError ? (
				<span className="inline-flex items-center gap-1 text-destructive">
					<XCircleIcon className="size-3" /> {slugError}
				</span>
			) : (
				<span className="text-muted-foreground">Only lowercase letters, numbers, and hyphens.</span>
			)}
		</output>
	);
}

function OrganizationCreationAccess({
	access,
	openPersonalBilling,
	openingBilling,
}: {
	access: ReturnType<typeof useOrganizationCreationAccess>;
	openPersonalBilling: () => Promise<void>;
	openingBilling: boolean;
}) {
	return (
		<Alert>
			<AlertTitle>
				{access.isPending
					? "Checking organization access"
					: access.isError || !access.data?.available
						? "Organization access unavailable"
						: "Teams plan required"}
			</AlertTitle>
			<AlertDescription>
				{access.isPending ? (
					"Checking the plan on your personal account…"
				) : access.isError || !access.data?.available ? (
					<>
						<p>
							The plan on your personal account could not be checked. Try again before creating an organization.
						</p>
						<Button type="button" variant="outline" onClick={() => void access.refetch()}>
							Try again
						</Button>
					</>
				) : (
					<>
						<p>Upgrade your personal account to Teams to create an organization.</p>
						<Button type="button" onClick={() => void openPersonalBilling()} disabled={openingBilling}>
							View personal plans
						</Button>
					</>
				)}
			</AlertDescription>
		</Alert>
	);
}

function useSlugAvailability(slug: string, valid: boolean, open: boolean) {
	const [result, setResult] = useState<SlugAvailability | null>(null);
	useEffect(() => {
		if (!open || !valid) return;
		let cancelled = false;

		const timeout = window.setTimeout(async () => {
			try {
				const { data, error } = await authClient.organization.checkSlug({ slug });

				if (!cancelled)
					setResult({
						slug,
						available: !error && Boolean(data?.status),
						error: error?.message ?? (data?.status ? null : "That slug is not available."),
					});
			} catch {
				if (!cancelled)
					setResult({
						slug,
						available: null,
						error: "Availability could not be checked. Edit the slug to try again.",
					});
			}
		}, 250);

		return () => {
			cancelled = true;
			window.clearTimeout(timeout);
		};
	}, [open, slug, valid]);
	const current = result?.slug === slug ? result : null;

	return {
		checkingSlug: open && valid && !current,
		slugAvailable: valid ? (current?.available ?? null) : slug ? false : null,
		slugError: slug && !valid ? "Use lowercase letters, numbers, and hyphens." : (current?.error ?? null),
		resetAvailability: () => setResult(null),
	};
}
