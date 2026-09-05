import { Skeleton } from "@/components/ui/skeleton";

/** Keep the page identity visible while its collection loads. */
export function PageLoading({ label }: { label: string }) {
	"use memo";
	return (
		<div role="status" aria-label={label} className="flex min-h-80 flex-col gap-6 rounded-xl border bg-card p-6">
			{[0, 1, 2].map((row) => (
				<div key={row} aria-hidden="true" className="flex items-center gap-4">
					<Skeleton className="size-9 shrink-0 rounded-full" />
					<div className="flex flex-1 flex-col gap-2">
						<Skeleton className="h-4 w-1/3" />
						<Skeleton className="h-3 w-2/3" />
					</div>
				</div>
			))}
		</div>
	);
}
