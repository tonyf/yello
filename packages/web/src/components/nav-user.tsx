import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { CircleUserRoundIcon, CreditCardIcon, EllipsisVerticalIcon, LogOutIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { UserView } from "@/components/auth/user/user-view";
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
import { cn } from "@/lib/utils";

export function NavUser({
	user,
}: {
	user: {
		name: string;
		email: string;
		avatar: string;
		role?: string | null;
	};
}) {
	const { closeMobileSidebar, isMobile } = useSidebar();
	const router = useRouter();
	const queryClient = useQueryClient();
	const isAdmin = user.role === "admin";
	const [signingOut, setSigningOut] = useState(false);

	async function handleSignOut() {
		if (signingOut) return;
		setSigningOut(true);
		try {
			const { error } = await authClient.signOut();
			if (error) {
				toast.error(error.message ?? "Could not log out. Check your connection and try again.");
				return;
			}
			queryClient.clear();
			await router.navigate({ to: "/sign-in" });
		} catch {
			toast.error("Could not log out. Check your connection and try again.");
		} finally {
			setSigningOut(false);
		}
	}

	return (
		<SidebarMenu>
			<SidebarMenuItem>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<SidebarMenuButton
							size="lg"
							className={cn(
								"data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground",
								isAdmin && "border border-amber-500/30 bg-amber-500/10",
							)}
						>
							<UserView
								className={isAdmin ? "[&_span:first-child]:text-amber-500" : undefined}
								user={{ name: user.name, email: user.email, image: user.avatar }}
							/>
							<EllipsisVerticalIcon className="ml-auto size-4" />
						</SidebarMenuButton>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
						side={isMobile ? "bottom" : "right"}
						align="end"
						sideOffset={4}
					>
						<DropdownMenuLabel className="p-0 font-normal">
							<div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
								<UserView user={{ name: user.name, email: user.email, image: user.avatar }} />
							</div>
						</DropdownMenuLabel>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem asChild>
								<Link
									onClick={closeMobileSidebar}
									to="/dashboard/settings/$view"
									params={{ view: "account" }}
								>
									<CircleUserRoundIcon />
									Settings
								</Link>
							</DropdownMenuItem>
							<DropdownMenuItem asChild>
								<Link onClick={closeMobileSidebar} to="/dashboard/billing">
									<CreditCardIcon />
									Billing
								</Link>
							</DropdownMenuItem>
						</DropdownMenuGroup>
						<DropdownMenuSeparator />
						<DropdownMenuItem disabled={signingOut} onSelect={handleSignOut}>
							<LogOutIcon />
							{signingOut ? "Logging out…" : "Log out"}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</SidebarMenuItem>
		</SidebarMenu>
	);
}
