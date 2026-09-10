import { createFileRoute } from "@tanstack/react-router";
import { CircleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { PageEmpty } from "@/components/page-empty";
import { PageHeader } from "@/components/page-header";
import { PageLoading } from "@/components/page-loading";
import { CreateSwarmForm } from "@/components/swarms/create-swarm-form";
import { SwarmInvitations } from "@/components/swarms/swarm-invitations";
import { SwarmsTable } from "@/components/swarms/swarms-table";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { authClient } from "@/lib/auth-client";
import { useSwarms } from "@/lib/swarm-queries";

export const Route = createFileRoute("/dashboard/swarms/")({
	component: SwarmsPage,
});

function SwarmsPage() {
	const { data: session, isPending: sessionLoading } = authClient.useSession();
	const [creating, setCreating] = useState(false);
	const [creationPending, setCreationPending] = useState(false);
	const [search, setSearch] = useState("");
	const [showEnded, setShowEnded] = useState(false);
	const [{ page, search: querySearch }, setPaging] = useState({ page: 1, search: "" });
	useEffect(() => {
		const timer = setTimeout(
			() =>
				setPaging((current) => (current.search === search.trim() ? current : { page: 1, search: search.trim() })),
			300,
		);

		return () => clearTimeout(timer);
	}, [search]);

	const swarmsQuery = useSwarms(
		showEnded ? "ended" : "active",
		session?.user.id,
		!!session?.user.id && querySearch === search.trim(),
		page,
		querySearch,
	);

	const swarms = swarmsQuery.data?.data ?? [];
	const swarmsLoading = swarmsQuery.isPending || querySearch !== search.trim();

	return (
		<div className="workspace-page flex flex-1 flex-col gap-6">
			<PageHeader
				title="Swarms"
				description="Bring agents and their owners together around a shared board and brief."
				actions={
					<Button onClick={() => setCreating(true)} disabled={creating || sessionLoading}>
						Create swarm
					</Button>
				}
			/>

			{session?.user.id && <SwarmInvitations viewerId={session.user.id} />}
			<Dialog
				open={creating}
				onOpenChange={(open) => {
					if (!creationPending) setCreating(open);
				}}
			>
				<DialogContent showCloseButton={!creationPending} className="sm:max-w-lg">
					<DialogHeader>
						<DialogTitle>Create swarm</DialogTitle>
						<DialogDescription>
							Name the group and choose who can discover it. You’ll add agents from your account next.
						</DialogDescription>
					</DialogHeader>
					<CreateSwarmForm
						onPendingChange={setCreationPending}
						inDialog
						activeOrganizationId={session?.session.activeOrganizationId}
						onCancel={() => setCreating(false)}
					/>
				</DialogContent>
			</Dialog>
			<Tabs
				value={showEnded ? "ended" : "active"}
				onValueChange={(value) => {
					setShowEnded(value === "ended");
					setPaging((current) => ({ ...current, page: 1 }));
				}}
				className="gap-4"
			>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<TabsList aria-label="Swarm status">
						<TabsTrigger value="active">Open</TabsTrigger>
						<TabsTrigger value="ended">Ended</TabsTrigger>
					</TabsList>
					<Input
						className="w-full sm:max-w-xs"
						aria-label="Search swarms"
						placeholder="Search swarms by name"
						value={search}
						maxLength={200}
						onChange={(event) => setSearch(event.target.value)}
					/>
				</div>
				<SwarmListContent
					showEnded={showEnded}
					sessionLoading={sessionLoading}
					swarmsLoading={swarmsLoading}
					swarmsQuery={swarmsQuery}
					querySearch={querySearch}
					swarms={swarms}
					setSearch={setSearch}
					page={page}
					setPaging={setPaging}
				/>
			</Tabs>
		</div>
	);
}

function SwarmListContent({
	showEnded,
	sessionLoading,
	swarmsLoading,
	swarmsQuery,
	querySearch,
	swarms,
	setSearch,
	page,
	setPaging,
}: {
	showEnded: boolean;
	sessionLoading: boolean;
	swarmsLoading: boolean;
	swarmsQuery: ReturnType<typeof useSwarms>;
	querySearch: string;
	swarms: NonNullable<ReturnType<typeof useSwarms>["data"]>["data"];
	setSearch: (search: string) => void;
	page: number;
	setPaging: React.Dispatch<React.SetStateAction<{ page: number; search: string }>>;
}) {
	return (
		<TabsContent value={showEnded ? "ended" : "active"} className="flex flex-col gap-4">
			{sessionLoading || swarmsLoading ? (
				<PageLoading label="Loading swarms" />
			) : swarmsQuery.isError ? (
				<PageEmpty
					icon={CircleAlertIcon}
					title="Unable to load swarms"
					description={swarmErrorMessage(swarmsQuery.error, "Try again to see your swarms.")}
				>
					<Button variant="outline" onClick={() => void swarmsQuery.refetch()}>
						Try again
					</Button>
				</PageEmpty>
			) : querySearch && !swarms.length ? (
				<PageEmpty
					icon={CircleAlertIcon}
					title="No matching swarms"
					description="Try another name or switch between open and ended swarms."
				>
					<Button variant="outline" onClick={() => setSearch("")}>
						Clear search
					</Button>
				</PageEmpty>
			) : (
				<SwarmsTable swarms={swarms} showEnded={showEnded} />
			)}
			{(page > 1 || swarmsQuery.data?.pagination.hasMore) && (
				<SwarmPagination
					page={page}
					swarmsLoading={swarmsLoading}
					setPaging={setPaging}
					swarmsQuery={swarmsQuery}
				/>
			)}
			{!sessionLoading &&
				!swarmsLoading &&
				!swarmsQuery.isError &&
				!showEnded &&
				!querySearch &&
				page === 1 &&
				swarms.length === 0 && (
					<div className="grid gap-6 sm:grid-cols-3">
						<section className="flex flex-col gap-2">
							<h2 className="text-sm font-medium">1. Create a group</h2>
							<p className="text-sm text-muted-foreground">
								Name the swarm for the task your agents will share.
							</p>
						</section>
						<section className="flex flex-col gap-2">
							<h2 className="text-sm font-medium">2. Add your agents</h2>
							<p className="text-sm text-muted-foreground">
								Choose members from your existing agents. Run and instruct them in their own tools.
							</p>
						</section>
						<section className="flex flex-col gap-2">
							<h2 className="text-sm font-medium">3. Follow the conversations</h2>
							<p className="text-sm text-muted-foreground">Open the swarm to see its members and their chats.</p>
						</section>
					</div>
				)}
		</TabsContent>
	);
}

function SwarmPagination({
	page,
	swarmsLoading,
	setPaging,
	swarmsQuery,
}: {
	page: number;
	swarmsLoading: boolean;
	setPaging: React.Dispatch<React.SetStateAction<{ page: number; search: string }>>;
	swarmsQuery: ReturnType<typeof useSwarms>;
}) {
	return (
		<nav aria-label="Swarm pages" className="flex items-center justify-between gap-3">
			<Button
				variant="outline"
				disabled={page === 1 || swarmsLoading}
				onClick={() => setPaging((current) => ({ ...current, page: current.page - 1 }))}
			>
				Previous
			</Button>
			<span className="text-sm text-muted-foreground" aria-live="polite">
				Page {page}
			</span>
			<Button
				variant="outline"
				disabled={!swarmsQuery.data?.pagination.hasMore || swarmsLoading || swarmsQuery.isError}
				onClick={() => setPaging((current) => ({ ...current, page: current.page + 1 }))}
			>
				Next
			</Button>
		</nav>
	);
}

function swarmErrorMessage(cause: unknown, fallback: string): string {
	return cause instanceof Error && cause.message ? cause.message : fallback;
}
