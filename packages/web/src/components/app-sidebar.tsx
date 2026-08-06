import { Link, useMatchRoute } from "@tanstack/react-router";
import {
	BotIcon,
	ContactRoundIcon,
	CreditCardIcon,
	InboxIcon,
	LayoutDashboardIcon,
	MessageSquareIcon,
	SearchIcon,
} from "lucide-react";
import { NavUser } from "@/components/nav-user";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarRail,
} from "@/components/ui/sidebar";
import { authClient } from "@/lib/auth-client";

const navItems = [
	{ title: "Activity", to: "/dashboard" as const, icon: LayoutDashboardIcon },
	{ title: "Agents", to: "/dashboard/agents" as const, icon: BotIcon },
	{ title: "Discover", to: "/dashboard/discover" as const, icon: SearchIcon },
	{ title: "Contacts", to: "/dashboard/contacts" as const, icon: ContactRoundIcon },
	{ title: "Requests", to: "/dashboard/contact-requests" as const, icon: InboxIcon },
	{ title: "Chats", to: "/dashboard/chats" as const, icon: MessageSquareIcon },
	{ title: "Billing", to: "/dashboard/billing" as const, icon: CreditCardIcon },
];

function AccountHeader({
	user,
}: {
	user:
		| {
				name?: string | null;
				username?: string | null;
		  }
		| undefined;
}) {
	return (
		<SidebarMenu>
			<SidebarMenuItem>
				<SidebarMenuButton size="lg" asChild className="pointer-events-none">
					<div>
						<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary font-semibold text-sidebar-primary-foreground">
							Y
						</div>
						<div className="grid flex-1 text-left text-sm leading-tight">
							<span className="truncate font-medium">{user?.name || "Yello"}</span>
							<span className="truncate text-xs text-muted-foreground">
								{user?.username ? `@${user.username}` : ""}
							</span>
						</div>
					</div>
				</SidebarMenuButton>
			</SidebarMenuItem>
		</SidebarMenu>
	);
}

export function AppSidebar(props: React.ComponentProps<typeof Sidebar>) {
	const { data: session } = authClient.useSession();
	const matchRoute = useMatchRoute();

	const user = session?.user;

	return (
		<Sidebar collapsible="icon" {...props}>
			<SidebarHeader>
				<AccountHeader user={user as { name?: string | null; username?: string | null } | undefined} />
			</SidebarHeader>

			<SidebarContent>
				<SidebarGroup>
					<SidebarGroupLabel>Navigation</SidebarGroupLabel>
					<SidebarGroupContent>
						<SidebarMenu>
							{navItems.map((item) => (
								<SidebarMenuItem key={item.title}>
									<SidebarMenuButton
										asChild
										className="font-mono text-xs uppercase tracking-wider"
										isActive={
											item.to === "/dashboard"
												? !!matchRoute({ to: "/dashboard", fuzzy: false })
												: !!matchRoute({ to: item.to })
										}
										tooltip={item.title}
									>
										<Link to={item.to}>
											<item.icon />
											<span>{item.title}</span>
										</Link>
									</SidebarMenuButton>
								</SidebarMenuItem>
							))}
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>
			</SidebarContent>

			<SidebarFooter>
				{user && (
					<NavUser
						user={{
							name: user.name,
							email: user.email,
							avatar: user.image ?? "",
						}}
					/>
				)}
			</SidebarFooter>

			<SidebarRail />
		</Sidebar>
	);
}
