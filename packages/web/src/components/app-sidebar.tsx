import { Link, useMatchRoute, useRouterState } from "@tanstack/react-router";
import { ActivityIcon, BotIcon, MessageSquareIcon, UsersRoundIcon, WorkflowIcon } from "lucide-react";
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
	{ title: "Activity", to: "/dashboard/activity" as const, icon: ActivityIcon },
	{ title: "Agents", to: "/dashboard/agents" as const, icon: BotIcon },
	{ title: "Chats", to: "/dashboard/chats" as const, icon: MessageSquareIcon },
	{ title: "Connections", to: "/dashboard/connections" as const, icon: UsersRoundIcon },
	{ title: "Swarms", to: "/dashboard/swarms" as const, icon: WorkflowIcon },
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
			<SidebarHeader className="pt-4 pb-0 group-data-[collapsible=icon]:pb-3">
				<OrgSwitcher />
			</SidebarHeader>

			<SidebarContent>
				<SidebarGroup className="pt-0">
					<SidebarGroupLabel>Workspace</SidebarGroupLabel>
					<SidebarGroupContent>
						<SidebarMenu>
							{navItems.map((item) => (
								<SidebarMenuItem key={item.title}>
									<SidebarMenuButton
										asChild
										isActive={!!matchRoute({ to: item.to, fuzzy: true })}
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
