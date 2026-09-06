import { createFileRoute } from "@tanstack/react-router";
import { CircleAlertIcon } from "lucide-react";
import { useState } from "react";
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
	const swarmsQuery = useSwarms(showEnded ? "ended" : "active", session?.user.id, !!session?.user.id);
	const { data: swarms = [], isPending: swarmsLoading } = swarmsQuery;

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
				onValueChange={(value) => setShowEnded(value === "ended")}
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
						onChange={(event) => setSearch(event.target.value)}
					/>
				</div>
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
					) : search.trim() &&
						!swarms.some((swarm) => swarm.swarm.name.toLowerCase().includes(search.trim().toLowerCase())) ? (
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
						<SwarmsTable
							swarms={swarms.filter((swarm) =>
								swarm.swarm.name.toLowerCase().includes(search.trim().toLowerCase()),
							)}
							showEnded={showEnded}
						/>
					)}
					{!sessionLoading && !swarmsLoading && !swarmsQuery.isError && !showEnded && swarms.length === 0 && (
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
								<p className="text-sm text-muted-foreground">
									Open the swarm to see its members and their chats.
								</p>
							</section>
						</div>
					)}
				</TabsContent>
			</Tabs>
		</div>
	);
}

function swarmErrorMessage(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}
