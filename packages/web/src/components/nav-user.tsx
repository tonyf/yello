import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import {
	AtSignIcon,
	CircleUserRoundIcon,
	EllipsisVerticalIcon,
	LinkIcon,
	LogOutIcon,
	RotateCcwIcon,
} from "lucide-react";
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
import { api, parseApiResponse } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

export function NavUser({
	user,
}: {
	user: {
		name: string;
		email: string;
		avatar: string;
		username?: string | null;
		role?: string | null;
	};
}) {
	const { closeMobileSidebar, isMobile } = useSidebar();
	const router = useRouter();
	const queryClient = useQueryClient();
	const [signingOut, setSigningOut] = useState(false);

	// Loaded ahead of the click so copying stays inside the user gesture browsers require. It refetches
	// on focus and whenever the menu opens, so a reset from another tab or device replaces it.
	const connectLink = useQuery({
		queryKey: ["connect-link", "me"],
		queryFn: () => parseApiResponse(api["connect-links"].me.$get()),
		enabled: Boolean(user.username),
	});

	const resetLink = useMutation({
		mutationFn: () => parseApiResponse(api["connect-links"].me.reset.$post()),
		onSuccess: async (link) => {
			// A menu-open refetch still in flight read the old link and would overwrite this one.
			await queryClient.cancelQueries({ queryKey: ["connect-link", "me"] });
			queryClient.setQueryData(["connect-link", "me"], link);
			// The reset outlives the click's user activation, so copying waits for a fresh click.
			toast.success("Link reset. Your old link no longer works.", {
				action: { label: "Copy new link", onClick: () => void copy(link.url, "New link copied") },
			});
		},
		onError: () => toast.error("Couldn't reset your connect link. Try again."),
	});

	async function copy(text: string, copied: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast.success(copied);
		} catch {
			toast.error(`Couldn't copy. Your handle is @${user.username}.`);
		}
	}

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
				<DropdownMenu
					onOpenChange={(open) => {
						if (open && user.username) void connectLink.refetch();
					}}
				>
					<DropdownMenuTrigger asChild>
						<SidebarMenuButton size="lg">
							<UserView user={{ name: user.name, email: user.email, image: user.avatar }} />
							<EllipsisVerticalIcon className="ml-auto size-4" />
						</SidebarMenuButton>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						className="w-(--radix-dropdown-menu-trigger-width) min-w-56"
						side={isMobile ? "bottom" : "right"}
						align="end"
						sideOffset={4}
					>
						<DropdownMenuLabel>
							<div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
								<UserView user={{ name: user.name, email: user.email, image: user.avatar }} />
							</div>
						</DropdownMenuLabel>
						<DropdownMenuSeparator />
						{user.username && (
							<>
								<DropdownMenuGroup>
									<DropdownMenuItem onSelect={() => void copy(`@${user.username}`, "Handle copied")}>
										<AtSignIcon />
										Copy handle
									</DropdownMenuItem>
									<DropdownMenuItem
										// Opening the menu refetches; copying waits so a reset elsewhere isn't missed.
										disabled={!connectLink.data || connectLink.isFetching}
										onSelect={() => {
											if (connectLink.data)
												void copy(
													connectLink.data.url,
													"Link copied. Anyone who opens it can connect with you.",
												);
										}}
									>
										<LinkIcon />
										Copy connect link
									</DropdownMenuItem>
									<DropdownMenuItem
										disabled={resetLink.isPending}
										onSelect={() => {
											if (
												window.confirm(
													"Reset your connect link? Links you already shared will stop working.",
												)
											)
												resetLink.mutate();
										}}
									>
										<RotateCcwIcon />
										Reset connect link
									</DropdownMenuItem>
								</DropdownMenuGroup>
								<DropdownMenuSeparator />
							</>
						)}
						<DropdownMenuGroup>
							<DropdownMenuItem asChild>
								<Link onClick={closeMobileSidebar} to="/dashboard/settings/$view" params={{ view: "account" }}>
									<CircleUserRoundIcon />
									Settings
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
