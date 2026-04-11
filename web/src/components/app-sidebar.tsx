import type * as React from "react"

import { NavMain } from "@/components/nav-main"
import { NavUser } from "@/components/nav-user"
import { TeamSwitcher } from "@/components/team-switcher"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
} from "@/components/ui/sidebar"
import { PlayIcon, DatabaseIcon, KeyRoundIcon, UsersIcon, BoxIcon } from "lucide-react"

interface AppSidebarUser {
  name: string
  email: string
  image?: string | null
}

const navItems = [
  {
    title: "Jobs",
    url: "/dashboard/new-job",
    icon: <PlayIcon />,
  },
  {
    title: "Models",
    url: "/dashboard/models",
    icon: <BoxIcon />,
  },
  {
    title: "Datasets",
    url: "/dashboard/datasets",
    icon: <DatabaseIcon />,
  },
  {
    title: "Secrets",
    url: "/dashboard/secrets",
    icon: <KeyRoundIcon />,
  },
  {
    title: "Team",
    url: "/dashboard/team",
    icon: <UsersIcon />,
  },
]

export function AppSidebar({ user, ...props }: React.ComponentProps<typeof Sidebar> & { user: AppSidebarUser }) {
  return (
    <Sidebar collapsible="offcanvas" {...props}>
      <SidebarHeader>
        <TeamSwitcher />
      </SidebarHeader>
      <SidebarContent>
        <NavMain items={navItems} />
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={{ name: user.name, email: user.email, avatar: user.image ?? "" }} />
      </SidebarFooter>
    </Sidebar>
  )
}
