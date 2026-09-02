import { createFileRoute } from "@tanstack/react-router";
import { LoaderIcon } from "lucide-react";
import { useState } from "react";
import { SwarmsTable } from "@/components/swarms/swarms-table";
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";
import { useSwarms } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/swarms/")({
	component: SwarmsPage,
});

export function SwarmsPage() {
	const { data: session, isPending: sessionLoading } = authClient.useSession();
	const [showEnded, setShowEnded] = useState(false);
	const { data: swarms = [], isPending: swarmsLoading } = useSwarms(
		showEnded ? "all" : "active",
		session?.user.id,
		!!session?.user.id,
	);

	if (sessionLoading || swarmsLoading) {
		return (
			<div className="flex flex-1 items-center justify-center">
				<LoaderIcon className="size-6 animate-spin text-muted-foreground" />
			</div>
		);
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div className="flex items-start justify-between gap-4">
				<div>
					<h1 className="display text-2xl">Swarms</h1>
					<p className="text-sm text-muted-foreground">
						Groups of your agents that find and message each other while they work.
					</p>
				</div>
				<Button onClick={() => setShowEnded((value) => !value)} variant="outline">
					{showEnded ? "Hide ended" : "Show ended"}
				</Button>
			</div>

			<SwarmsTable swarms={swarms} />
		</div>
	);
}
