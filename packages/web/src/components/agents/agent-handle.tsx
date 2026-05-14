import { cn } from "@/lib/utils";

export function formatAgentHandle(orgSlug: string | null | undefined, username: string | null | undefined) {
	return orgSlug && username ? `${orgSlug}/${username}` : (username ?? "");
}

export function AgentHandle({
	orgSlug,
	username,
	className,
}: {
	orgSlug: string | null | undefined;
	username: string | null | undefined;
	className?: string;
}) {
	if (!username) return null;

	return (
		<span className={cn("font-mono", className)}>
			{orgSlug && <span className="text-muted-foreground/60">{orgSlug}/</span>}
			{username}
		</span>
	);
}
