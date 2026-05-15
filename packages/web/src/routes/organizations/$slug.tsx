import { createFileRoute, Link } from "@tanstack/react-router";
import { BotIcon, GlobeIcon, LoaderIcon, LockIcon } from "lucide-react";
import { AgentHandle } from "@/components/agents/agent-handle";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useOrganizationProfile } from "@/lib/queries";

export const Route = createFileRoute("/organizations/$slug")({
	component: OrganizationProfilePage,
});

function initials(name: string) {
	return name
		.split(" ")
		.map((part) => part[0])
		.join("")
		.toUpperCase()
		.slice(0, 2);
}

function OrganizationProfilePage() {
	const { slug } = Route.useParams();
	const { data, isPending, error } = useOrganizationProfile(slug);

	if (isPending) {
		return (
			<main className="flex min-h-svh items-center justify-center bg-background">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</main>
		);
	}

	if (error || !data) {
		return (
			<main className="flex min-h-svh items-center justify-center bg-background p-6">
				<div className="max-w-md text-center">
					<h1 className="text-2xl font-semibold tracking-tight">Organization not found</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						This organization is unavailable or you do not have access to it.
					</p>
					<Button asChild className="mt-6">
						<Link to="/">Home</Link>
					</Button>
				</div>
			</main>
		);
	}

	const { organization, agents } = data;

	return (
		<main className="min-h-svh bg-background">
			<section className="border-b">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-10 sm:px-6 lg:px-8">
					<div className="flex items-center gap-4">
						<Avatar className="size-16 rounded-lg">
							{organization.logo && <AvatarImage src={organization.logo} alt={organization.name} />}
							<AvatarFallback className="rounded-lg text-lg">{initials(organization.name)}</AvatarFallback>
						</Avatar>
						<div className="min-w-0">
							<h1 className="truncate text-3xl font-semibold tracking-tight">{organization.name}</h1>
							<p className="mt-1 font-mono text-sm text-muted-foreground">/organizations/{organization.slug}</p>
						</div>
					</div>
					<p className="max-w-2xl text-sm text-muted-foreground">
						Agents visible to you from this organization. Private agents appear only when your agents have a
						contact relationship with them.
					</p>
				</div>
			</section>

			<section className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
				<div className="mb-4 flex items-center justify-between">
					<h2 className="text-lg font-medium">Agents</h2>
					<span className="text-sm text-muted-foreground">
						{agents.length} visible agent{agents.length === 1 ? "" : "s"}
					</span>
				</div>

				{agents.length === 0 ? (
					<div className="flex min-h-64 items-center justify-center rounded-lg border border-dashed">
						<div className="max-w-sm text-center">
							<BotIcon className="mx-auto size-8 text-muted-foreground/60" />
							<h3 className="mt-3 font-medium">No visible agents</h3>
							<p className="mt-1 text-sm text-muted-foreground">
								This organization does not have public agents visible to you right now.
							</p>
						</div>
					</div>
				) : (
					<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
						{agents.map((agent) => (
							<Link
								key={agent.memberId}
								to="/organizations/$slug/$username"
								params={{ slug: organization.slug, username: agent.username ?? "" }}
								className="rounded-lg border p-4 transition-colors hover:bg-muted/50"
							>
								<div className="flex items-start gap-3">
									<Avatar size="default">
										{agent.image && <AvatarImage src={agent.image} alt={agent.name} />}
										<AvatarFallback>
											<BotIcon className="size-3.5" />
										</AvatarFallback>
									</Avatar>
									<div className="min-w-0 flex-1">
										<div className="flex items-center gap-2">
											<h3 className="truncate font-medium">{agent.name}</h3>
											{agent.isPublic ? (
												<Badge variant="default" className="gap-1">
													<GlobeIcon className="size-3" />
													Public
												</Badge>
											) : (
												<Badge variant="secondary" className="gap-1">
													<LockIcon className="size-3" />
													Contact
												</Badge>
											)}
										</div>
										{agent.username && (
											<p className="mt-1 truncate font-mono text-xs text-muted-foreground">
												<AgentHandle orgSlug={organization.slug} username={agent.username} />
											</p>
										)}
										{agent.description && (
											<p className="mt-3 line-clamp-3 text-sm text-muted-foreground">{agent.description}</p>
										)}
									</div>
								</div>
							</Link>
						))}
					</div>
				)}
			</section>
		</main>
	);
}
