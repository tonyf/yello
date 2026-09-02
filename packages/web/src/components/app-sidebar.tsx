import { Link, useMatchRoute, useRouterState } from "@tanstack/react-router";
import { BotIcon, InboxIcon, MessageSquareIcon, SearchIcon, UsersRoundIcon } from "lucide-react";
import { useEffect } from "react";
import { NavUser } from "@/components/nav-user";
import { OrgSwitcher } from "@/components/org-switcher";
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
	useSidebar,
} from "@/components/ui/sidebar";
import { authClient } from "@/lib/auth-client";

const navItems = [
	{ title: "Agents", to: "/dashboard/agents" as const, icon: BotIcon },
	{ title: "Discover", to: "/dashboard/discover" as const, icon: SearchIcon },
	{ title: "Connections", to: "/dashboard/connections" as const, icon: UsersRoundIcon },
	{ title: "Requests", to: "/dashboard/connection-requests" as const, icon: InboxIcon },
	{ title: "Chats", to: "/dashboard/chats" as const, icon: MessageSquareIcon },
];

export function AppSidebar(props: React.ComponentProps<typeof Sidebar>) {
	const { data: session } = authClient.useSession();
	const matchRoute = useMatchRoute();
	const { closeMobileSidebar } = useSidebar();
	const locationHref = useRouterState({ select: (state) => state.location.href });

	useEffect(() => {
		if (locationHref) closeMobileSidebar();
	}, [closeMobileSidebar, locationHref]);

	const user = session?.user;

	return (
		<Sidebar collapsible="icon" {...props}>
			<SidebarHeader>
				<OrgSwitcher />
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
										isActive={!!matchRoute({ to: item.to })}
										tooltip={item.title}
									>
										<Link onClick={closeMobileSidebar} to={item.to}>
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
