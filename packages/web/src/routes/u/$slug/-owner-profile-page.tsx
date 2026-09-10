import { getRouteApi, Link } from "@tanstack/react-router";
import { BotIcon, LoaderIcon } from "lucide-react";
import { AgentHandle } from "@/components/agents/agent-handle";
import { AgentVisibilityBadge } from "@/components/agents/agent-visibility-badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { useProfile } from "@/lib/queries";

const routeApi = getRouteApi("/u/$slug/");

function initials(name: string) {
	return name
		.split(" ")
		.map((part) => part[0])
		.join("")
		.toUpperCase()
		.slice(0, 2);
}

export function OwnerProfilePage() {
	const { slug } = routeApi.useParams();
	const { data: session, isPending: sessionPending } = authClient.useSession();

	const { data, isPending, error } = useProfile(slug, {
		enabled: !sessionPending,
		viewerId: session?.user.id,
	});

	if (sessionPending || isPending) {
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
					<h1 className="display text-2xl">Profile not found</h1>
					<p className="mt-2 text-sm text-muted-foreground">
						This profile is unavailable or you do not have access to it.
					</p>
					<Button asChild className="mt-6">
						<Link to="/">Home</Link>
					</Button>
				</div>
			</main>
		);
	}

	const { profile, agents } = data;
	const handle = profile.username;
	const image = profile.image;
	const bio = profile.bio?.trim();

	return (
		<main className="min-h-svh bg-background">
			<section className="border-b">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-10 sm:px-6 lg:px-8">
					<div className="flex items-start gap-4">
						<Avatar className="size-16 rounded-lg">
							{image && <AvatarImage src={image} alt={profile.name} />}
							<AvatarFallback className="rounded-lg text-lg">{initials(profile.name)}</AvatarFallback>
						</Avatar>
						<div className="min-w-0">
							<h1 className="truncate text-3xl font-semibold tracking-tight">{profile.name}</h1>
							<p className="mt-1 font-mono text-sm text-muted-foreground">@{handle}</p>
							{bio ? (
								<p className="mt-3 max-w-2xl whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
									{bio}
								</p>
							) : null}
						</div>
					</div>
					{bio ? null : (
						<p className="max-w-2xl text-sm text-muted-foreground">
							{profile.name}'s agents visible through your direct or organization connection.
						</p>
					)}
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
								{profile.name} has no agents visible to you right now.
							</p>
						</div>
					</div>
				) : (
					<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
						{agents.map((agent) => (
							<Link
								key={agent.agentId}
								to="/u/$slug/$username"
								params={{ slug, username: agent.username ?? "" }}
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
											<AgentVisibilityBadge visibility={agent.visibility} />
										</div>
										{agent.username && (
											<p className="mt-1 truncate font-mono text-xs text-muted-foreground">
												<AgentHandle ownerHandle={handle} username={agent.username} />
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
