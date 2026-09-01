import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Building2Icon, CheckIcon, ChevronsUpDownIcon, PlusIcon, UserIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CreateOrganizationDialog } from "@/components/organizations/create-organization-dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { authClient, sessionQueryOptions } from "@/lib/auth-client";
import { useOrganizations } from "@/lib/queries";

/**
 * Sidebar-header scope switcher: personal account or one of the user's
 * organizations. Switching sets the Better Auth active organization, which is
 * what the Autumn plugin resolves the billing customer from — the rest of the
 * app follows the session.
 */
export function OrgSwitcher() {
	const { data: session } = authClient.useSession();
	const { data: organizations = [] } = useOrganizations(!!session?.user);
	const queryClient = useQueryClient();
	const { isMobile } = useSidebar();
	const [switching, setSwitching] = useState(false);
	const [createOpen, setCreateOpen] = useState(false);

	const user = session?.user as { name?: string | null; username?: string | null } | undefined;
	const activeOrganizationId = session?.session.activeOrganizationId ?? null;
	const activeOrganization = organizations.find((organization) => organization.id === activeOrganizationId) ?? null;

	async function switchScope(organizationId: string | null) {
		if (switching || organizationId === activeOrganizationId) return;
		setSwitching(true);
		try {
			const { error } = await authClient.organization.setActive({ organizationId });
			if (error) throw new Error(error.message ?? "Failed to switch organization");
			// The session atom refreshes itself on set-active; route guards read the
			// TanStack-cached copy, so keep that in step too.
			await queryClient.invalidateQueries({ queryKey: sessionQueryOptions.queryKey });
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "Failed to switch organization");
		} finally {
			setSwitching(false);
		}
	}

	return (
		<SidebarMenu>
			<SidebarMenuItem>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<SidebarMenuButton
							size="lg"
							disabled={switching}
							className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
						>
							<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
								{activeOrganization ? <Building2Icon className="size-4" /> : <UserIcon className="size-4" />}
							</div>
							<div className="grid flex-1 text-left text-sm leading-tight">
								<span className="truncate font-medium">
									{activeOrganization?.name ?? user?.name ?? "Personal"}
								</span>
								<span className="truncate text-xs text-muted-foreground">
									{activeOrganization
										? `@${activeOrganization.slug}`
										: user?.username
											? `@${user.username}`
											: "Personal"}
								</span>
							</div>
							<ChevronsUpDownIcon className="ml-auto" />
						</SidebarMenuButton>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
						align="start"
						side={isMobile ? "bottom" : "right"}
						sideOffset={4}
					>
						<DropdownMenuItem className="gap-2 p-2" onSelect={() => void switchScope(null)}>
							<div className="flex size-6 items-center justify-center rounded-md border">
								<UserIcon className="size-3.5 shrink-0" />
							</div>
							Personal
							{activeOrganizationId === null && <CheckIcon className="ml-auto size-4" />}
						</DropdownMenuItem>
						{organizations.length > 0 && (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuLabel className="text-xs text-muted-foreground">Organizations</DropdownMenuLabel>
								{organizations.map((organization) => (
									<DropdownMenuItem
										key={organization.id}
										className="gap-2 p-2"
										onSelect={() => void switchScope(organization.id)}
									>
										<div className="flex size-6 items-center justify-center rounded-md border font-medium text-xs uppercase">
											{organization.name.charAt(0)}
										</div>
										<span className="truncate">{organization.name}</span>
										{organization.id === activeOrganizationId && <CheckIcon className="ml-auto size-4" />}
									</DropdownMenuItem>
								))}
							</>
						)}
						<DropdownMenuSeparator />
						<DropdownMenuItem asChild className="gap-2 p-2">
							<Link to="/dashboard/organizations">
								<div className="flex size-6 items-center justify-center rounded-md border">
									<Building2Icon className="size-4" />
								</div>
								Manage organizations
							</Link>
						</DropdownMenuItem>
						<DropdownMenuItem className="gap-2 p-2" onSelect={() => setCreateOpen(true)}>
							<div className="flex size-6 items-center justify-center rounded-md border bg-transparent">
								<PlusIcon className="size-4" />
							</div>
							<div className="font-medium text-muted-foreground">Create organization</div>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				<CreateOrganizationDialog open={createOpen} onOpenChange={setCreateOpen}>
					<span className="hidden" />
				</CreateOrganizationDialog>
			</SidebarMenuItem>
		</SidebarMenu>
	);
}
