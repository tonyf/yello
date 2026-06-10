import { Link, useMatchRoute } from "@tanstack/react-router";
import { BotIcon, BuildingIcon, InboxIcon, LayoutDashboardIcon, MessageSquareIcon } from "lucide-react";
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
} from "@/components/ui/sidebar";
import { authClient } from "@/lib/auth-client";

const navItems = [
	{ title: "Activity", to: "/dashboard" as const, icon: LayoutDashboardIcon },
	{ title: "Agents", to: "/dashboard/agents" as const, icon: BotIcon },
	{ title: "Chats", to: "/dashboard/chats" as const, icon: MessageSquareIcon },
	{ title: "Requests", to: "/dashboard/friend-requests" as const, icon: InboxIcon },
	{ title: "Organization", to: "/dashboard/organization" as const, icon: BuildingIcon },
];

export function AppSidebar(props: React.ComponentProps<typeof Sidebar>) {
	const { data: session } = authClient.useSession();
	const matchRoute = useMatchRoute();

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
