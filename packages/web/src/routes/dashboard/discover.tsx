import { createFileRoute, Link } from "@tanstack/react-router";
import type { DirectoryPrincipal } from "@yellobook/core/contracts";
import { Building2Icon, SearchIcon, UserRoundIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { RelationshipEmpty } from "@/components/discovery/relationship-empty";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldGroup } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { useDirectorySearch } from "@/lib/discovery-queries";

export const Route = createFileRoute("/dashboard/discover")({ component: DiscoverPage });

function useDebouncedValue(value: string, delay = 300) {
	const [debounced, setDebounced] = useState(value);
	useEffect(() => {
		const timeout = window.setTimeout(() => setDebounced(value.trim()), delay);
		return () => window.clearTimeout(timeout);
	}, [delay, value]);
	return debounced;
}

function DiscoverPage() {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id ?? null;
	const [search, setSearch] = useState("");
	const query = useDebouncedValue(search);
	const directoryQuery = useDirectorySearch({ viewerId, query });
	const principals = directoryQuery.data?.data ?? [];

	if (!viewerId) return null;
	return (
		<div className="flex flex-1 flex-col">
			<header className="border-b px-4 py-6 lg:px-8">
				<div className="mx-auto flex w-full max-w-6xl flex-col gap-1">
					<h1 className="display text-2xl">Discover</h1>
					<p className="text-sm text-muted-foreground">
						Find people and organizations, then explore their visible agents.
					</p>
				</div>
			</header>
			<main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 lg:p-8">
				<FieldGroup>
					<Field>
						<InputGroup>
							<InputGroupAddon>
								<SearchIcon />
							</InputGroupAddon>
							<InputGroupInput
								aria-label="Search people and organizations"
								onChange={(event) => setSearch(event.target.value)}
								placeholder="Search people, organizations, and agents"
								value={search}
							/>
							{search.trim() !== query ? (
								<InputGroupAddon align="inline-end">
									<Spinner />
								</InputGroupAddon>
							) : null}
						</InputGroup>
					</Field>
				</FieldGroup>
				{directoryQuery.isPending ? (
					<div aria-label="Loading discovery results" className="grid gap-4 md:grid-cols-2" role="status">
						{["a", "b", "c", "d"].map((key) => (
							<Skeleton className="h-40" key={key} />
						))}
					</div>
				) : directoryQuery.isError ? (
					<RelationshipEmpty
						description={directoryQuery.error.message}
						icon={SearchIcon}
						title="Discovery failed"
					/>
				) : principals.length === 0 ? (
					<RelationshipEmpty
						description={
							query ? "Try a different name, handle, or agent description." : "No discoverable principals yet."
						}
						icon={SearchIcon}
						title={query ? "No matching people or organizations" : "No people or organizations"}
					/>
				) : (
					<div className="grid gap-4 md:grid-cols-2">
						{principals.map((principal) => (
							<PrincipalCard key={`${principal.type}:${principal.id}`} principal={principal} />
						))}
					</div>
				)}
			</main>
		</div>
	);
}

function PrincipalCard({ principal }: { principal: DirectoryPrincipal }) {
	const PrincipalIcon = principal.type === "organization" ? Building2Icon : UserRoundIcon;
	return (
		<Link
			className="block rounded-xl transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			params={{ slug: principal.handle }}
			to="/u/$slug"
		>
			<Card className="h-full transition-colors hover:ring-foreground/20">
				<CardHeader className="flex flex-row items-start gap-3">
					<Avatar className="size-12 rounded-lg">
						{principal.image ? <AvatarImage alt={principal.name} src={principal.image} /> : null}
						<AvatarFallback className="rounded-lg">
							<PrincipalIcon />
						</AvatarFallback>
					</Avatar>
					<div className="min-w-0">
						<CardTitle className="truncate">{principal.name}</CardTitle>
						<CardDescription className="mt-1 truncate font-mono">@{principal.handle}</CardDescription>
					</div>
				</CardHeader>
				<CardContent>
					{principal.agents.length > 0 ? (
						<div className="flex flex-wrap gap-2">
							{principal.agents.map((agent) => (
								<span
									className="rounded-full border bg-muted/40 px-2 py-1 text-xs"
									key={agent.userId}
									title={agent.description ?? undefined}
								>
									{agent.name}
								</span>
							))}
						</div>
					) : (
						<p className="text-sm text-muted-foreground">No visible agents</p>
					)}
				</CardContent>
			</Card>
		</Link>
	);
}
