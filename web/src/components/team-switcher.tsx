import * as React from "react"
import { ChevronsUpDown, Plus, Building2, LoaderIcon } from "lucide-react"
import { useRouter } from "@tanstack/react-router"
import { toast } from "sonner"
import { authClient } from "@/lib/auth-client"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

export function TeamSwitcher() {
  const { isMobile } = useSidebar()
  const router = useRouter()
  const { data: organizations, isPending: isLoadingOrgs } =
    authClient.useListOrganizations()
  const { data: activeOrg } = authClient.useActiveOrganization()

  const [showCreate, setShowCreate] = React.useState(false)
  const [creating, setCreating] = React.useState(false)
  const [orgName, setOrgName] = React.useState("")
  const [orgSlug, setOrgSlug] = React.useState("")

  async function handleSetActive(orgId: string) {
    const { error } = await authClient.organization.setActive({
      organizationId: orgId,
    })
    if (error) {
      toast.error(error.message ?? "Failed to switch organization")
      return
    }
    router.invalidate()
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!orgName.trim() || !orgSlug.trim()) return

    setCreating(true)
    const { error } = await authClient.organization.create({
      name: orgName.trim(),
      slug: orgSlug.trim().toLowerCase().replace(/\s+/g, "-"),
    })
    setCreating(false)

    if (error) {
      toast.error(error.message ?? "Failed to create organization")
      return
    }

    toast.success("Organization created")
    setShowCreate(false)
    setOrgName("")
    setOrgSlug("")
    router.invalidate()
  }

  function handleNameChange(value: string) {
    setOrgName(value)
    setOrgSlug(
      value
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, "")
        .replace(/\s+/g, "-"),
    )
  }

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                size="lg"
                className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
              >
                <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                  <Building2 className="size-4" />
                </div>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">
                    {activeOrg?.name ?? "No organization"}
                  </span>
                  <span className="truncate text-xs">
                    {activeOrg?.slug ?? "Select one"}
                  </span>
                </div>
                <ChevronsUpDown className="ml-auto" />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
              align="start"
              side={isMobile ? "bottom" : "right"}
              sideOffset={4}
            >
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                Organizations
              </DropdownMenuLabel>
              {isLoadingOrgs ? (
                <DropdownMenuItem disabled className="gap-2 p-2">
                  <LoaderIcon className="size-4 animate-spin" />
                  Loading…
                </DropdownMenuItem>
              ) : organizations && organizations.length > 0 ? (
                organizations.map((org) => (
                  <DropdownMenuItem
                    key={org.id}
                    onClick={() => handleSetActive(org.id)}
                    className="gap-2 p-2"
                  >
                    <div className="flex size-6 items-center justify-center rounded-md border">
                      <Building2 className="size-3.5 shrink-0" />
                    </div>
                    <span className="flex-1 truncate">{org.name}</span>
                    {activeOrg?.id === org.id && (
                      <span className="size-2 rounded-full bg-primary" />
                    )}
                  </DropdownMenuItem>
                ))
              ) : (
                <DropdownMenuItem disabled className="gap-2 p-2 text-muted-foreground">
                  No organizations yet
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="gap-2 p-2"
                onClick={() => setShowCreate(true)}
              >
                <div className="flex size-6 items-center justify-center rounded-md border bg-transparent">
                  <Plus className="size-4" />
                </div>
                <div className="font-medium text-muted-foreground">
                  Create organization
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>

      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Create organization</DialogTitle>
            <DialogDescription>
              Add a new organization to collaborate with your team.
            </DialogDescription>
          </DialogHeader>
          <form id="create-org-form" onSubmit={handleCreate} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="org-name">Name</Label>
              <Input
                id="org-name"
                placeholder="Acme Inc"
                value={orgName}
                onChange={(e) => handleNameChange(e.target.value)}
                autoFocus
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="org-slug">Slug</Label>
              <Input
                id="org-slug"
                placeholder="acme-inc"
                value={orgSlug}
                onChange={(e) => setOrgSlug(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Used in URLs. Only lowercase letters, numbers, and hyphens.
              </p>
            </div>
          </form>
          <DialogFooter>
            <Button
              type="submit"
              form="create-org-form"
              disabled={creating || !orgName.trim() || !orgSlug.trim()}
            >
              {creating && (
                <LoaderIcon className="animate-spin" data-icon="inline-start" />
              )}
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
