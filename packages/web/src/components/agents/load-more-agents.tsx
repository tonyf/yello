import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { useOwnedAgents } from "@/lib/queries";
import { cn } from "@/lib/utils";

/** The owner inventory arrives in pages; pickers and lists offer the next one only when it exists. */
export function LoadMoreAgents({
	agents,
	className,
}: {
	agents: ReturnType<typeof useOwnedAgents>;
	className?: string;
}) {
	if (!agents.hasNextPage) return null;

	return (
		<div className={cn("flex flex-col items-start gap-1", className)}>
			<Button
				disabled={agents.isFetchingNextPage}
				onClick={() => void agents.fetchNextPage()}
				size="sm"
				type="button"
				variant="outline"
			>
				{agents.isFetchingNextPage && <Spinner data-icon="inline-start" />}
				Load more agents
			</Button>
			{agents.isFetchNextPageError && (
				<p role="alert" className="text-xs text-destructive">
					More agents could not be loaded. Try again.
				</p>
			)}
		</div>
	);
}
