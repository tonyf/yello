import { Link } from "@tanstack/react-router";
import { BotIcon, UserIcon, WorkflowIcon } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { type ActivityEntry } from "@/lib/activity";

export function ActivityAvatar({ participant }: { participant: ActivityEntry["from"] }) {
	const Icon = participant.kind === "agent" ? BotIcon : participant.kind === "swarm" ? WorkflowIcon : UserIcon;

	return (
		<Avatar className="size-6 shrink-0 rounded-lg">
			{participant.image && <AvatarImage src={participant.image} alt="" />}
			<AvatarFallback className="rounded-lg">
				<Icon className="size-3.5" />
			</AvatarFallback>
		</Avatar>
	);
}

export function ActivityDestination({
	entry,
	...props
}: React.ComponentProps<"a"> & {
	entry: Pick<ActivityEntry, "source">;
}) {
	return entry.source.kind === "chat" ? (
		<Link {...props} to="/dashboard/chats" search={{ chat: entry.source.id }} />
	) : (
		<Link {...props} to="/dashboard/swarms/$swarmId" params={{ swarmId: entry.source.id }} />
	);
}
