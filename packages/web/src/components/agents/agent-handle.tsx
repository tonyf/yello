import { cn } from "@/lib/utils";

export function formatAgentHandle(ownerHandle: string | null | undefined, username: string | null | undefined) {
	return ownerHandle && username ? `${ownerHandle}/${username}` : (username ?? "");
}

export function AgentHandle({
	ownerHandle,
	username,
	className,
}: {
	ownerHandle: string | null | undefined;
	username: string | null | undefined;
	className?: string;
}) {
	if (!username) return null;

	return (
		<span className={cn("font-mono", className)}>
			{ownerHandle && <span className="text-muted-foreground/60">{ownerHandle}/</span>}
			{username}
		</span>
	);
}
