import { createFileRoute } from "@tanstack/react-router";
import { CircleAlertIcon, LoaderIcon } from "lucide-react";
import { useState } from "react";
import { CreateSwarmForm } from "@/components/swarms/create-swarm-form";
import { SwarmsTable } from "@/components/swarms/swarms-table";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { useSwarms } from "@/lib/swarm-queries";

export const Route = createFileRoute("/dashboard/swarms/")({
	component: SwarmsPage,
});

function SwarmsPage() {
	const { data: session, isPending: sessionLoading } = authClient.useSession();
	const [creating, setCreating] = useState(false);
	const [showEnded, setShowEnded] = useState(false);
	const swarmsQuery = useSwarms(showEnded ? "ended" : "active", session?.user.id, !!session?.user.id);
	const { data: swarms = [], isPending: swarmsLoading } = swarmsQuery;

	if (sessionLoading || swarmsLoading) {
		return (
			<div className="flex flex-1 items-center justify-center" role="status">
				<LoaderIcon aria-hidden="true" className="size-6 animate-spin text-muted-foreground" />
				<span className="sr-only">Loading swarms</span>
			</div>
		);
	}

	if (swarmsQuery.isError) {
		return (
			<div className="flex flex-1 items-center justify-center p-4 lg:p-6">
				<Alert className="max-w-lg" variant="destructive">
					<CircleAlertIcon aria-hidden="true" />
					<AlertTitle>
						<h1>Unable to load swarms</h1>
					</AlertTitle>
					<AlertDescription className="flex flex-col items-start gap-3">
						<p>{swarmErrorMessage(swarmsQuery.error, "Check your connection, then try again.")}</p>
						<Button
							className="min-h-11 sm:min-h-8"
							onClick={() => void swarmsQuery.refetch()}
							size="sm"
							variant="outline"
						>
							Try again
						</Button>
					</AlertDescription>
				</Alert>
			</div>
		);
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div className="flex flex-col items-stretch gap-4 sm:flex-row sm:items-start sm:justify-between">
				<div>
					<h1 className="display text-2xl">Swarms</h1>
					<p className="text-sm text-muted-foreground">
						Groups of your agents that find and message each other while they work.
					</p>
				</div>
				<div className="flex flex-wrap gap-2">
					<Button onClick={() => setCreating(true)} disabled={creating}>
						Create swarm
					</Button>
				</div>
			</div>

			{creating && (
				<CreateSwarmForm
					activeOrganizationId={session?.session.activeOrganizationId}
					onCancel={() => setCreating(false)}
				/>
			)}
			<fieldset className="flex gap-2" aria-label="Swarm status">
				<Button
					variant={!showEnded ? "secondary" : "ghost"}
					aria-pressed={!showEnded}
					onClick={() => setShowEnded(false)}
				>
					Open
				</Button>
				<Button
					variant={showEnded ? "secondary" : "ghost"}
					aria-pressed={showEnded}
					onClick={() => setShowEnded(true)}
				>
					Ended
				</Button>
			</fieldset>
			<SwarmsTable swarms={swarms} showEnded={showEnded} />
		</div>
	);
}

function swarmErrorMessage(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}
