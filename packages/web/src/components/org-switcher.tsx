import { Link } from "@tanstack/react-router";
import { Building2Icon, CheckIcon, ChevronsUpDownIcon, PlusIcon, UserIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { CreateOrganizationDialog } from "@/components/organizations/create-organization-dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { authClient } from "@/lib/auth-client";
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
	const { closeMobileSidebar, isMobile } = useSidebar();
	const [switching, setSwitching] = useState(false);
	const [createOpen, setCreateOpen] = useState(false);

	const user = session?.user as { name?: string | null; username?: string | null } | undefined;
	const activeOrganizationId = session?.session.activeOrganizationId ?? null;
	const activeOrganization = organizations.find((organization) => organization.id === activeOrganizationId) ?? null;

	async function switchScope(organizationId: string | null) {
		if (switching) return;
		if (organizationId === activeOrganizationId) {
			closeMobileSidebar();
			return;
		}
		setSwitching(true);
		try {
			const { error } = await authClient.organization.setActive({ organizationId });
			if (error) throw new Error(error.message ?? "Failed to switch organization");
			closeMobileSidebar();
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
							aria-label={`Switch organization. Current organization: ${activeOrganization?.name ?? "Personal"}`}
							size="lg"
							disabled={switching}
							tooltip="Switch organization"
							className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
						>
							<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
								{activeOrganization ? <Building2Icon /> : <UserIcon />}
							</div>
							<div className="grid flex-1 gap-0.5 text-left leading-tight">
								<span className="truncate font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
									Organization
								</span>
								<span className="truncate text-sm font-medium">{activeOrganization?.name ?? "Personal"}</span>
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
						<DropdownMenuLabel>Switch organization</DropdownMenuLabel>
						<DropdownMenuGroup>
							<DropdownMenuItem className="gap-2 p-2" onSelect={() => void switchScope(null)}>
								<div className="flex size-6 items-center justify-center rounded-md border">
									<UserIcon />
								</div>
								<div className="flex min-w-0 flex-1 flex-col">
									<span className="truncate">Personal</span>
									{user?.name ? (
										<span className="truncate text-xs text-muted-foreground">{user.name}</span>
									) : null}
								</div>
								{activeOrganizationId === null && <CheckIcon className="ml-auto" />}
							</DropdownMenuItem>
						</DropdownMenuGroup>
						{organizations.length > 0 && (
							<>
								<DropdownMenuSeparator />
								<DropdownMenuLabel>Organizations</DropdownMenuLabel>
								<DropdownMenuGroup>
									{organizations.map((organization) => (
										<DropdownMenuItem
											key={organization.id}
											className="gap-2 p-2"
											onSelect={() => void switchScope(organization.id)}
										>
											<div className="flex size-6 items-center justify-center rounded-md border text-xs font-medium uppercase">
												{organization.name.charAt(0)}
											</div>
											<span className="truncate">{organization.name}</span>
											{organization.id === activeOrganizationId && <CheckIcon className="ml-auto" />}
										</DropdownMenuItem>
									))}
								</DropdownMenuGroup>
							</>
						)}
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem asChild className="gap-2 p-2">
								<Link
									onClick={closeMobileSidebar}
									to="/dashboard/settings/$view"
									params={{ view: "organizations" }}
								>
									<div className="flex size-6 items-center justify-center rounded-md border">
										<Building2Icon />
									</div>
									Manage organizations
								</Link>
							</DropdownMenuItem>
							<DropdownMenuItem className="gap-2 p-2" onSelect={() => setCreateOpen(true)}>
								<div className="flex size-6 items-center justify-center rounded-md border bg-transparent">
									<PlusIcon />
								</div>
								<div className="font-medium text-muted-foreground">Create organization</div>
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>
				<CreateOrganizationDialog open={createOpen} onOpenChange={setCreateOpen}>
					<span className="hidden" />
				</CreateOrganizationDialog>
			</SidebarMenuItem>
		</SidebarMenu>
	);
}
