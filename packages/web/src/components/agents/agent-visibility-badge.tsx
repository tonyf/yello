import { Building2Icon, GlobeIcon, LockIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";

type AgentVisibilityBadgeProps = {
	visibility: "private" | "organization" | "public";
};

export function AgentVisibilityBadge({ visibility }: AgentVisibilityBadgeProps) {
	if (visibility === "public") {
		return (
			<Badge variant="default">
				<GlobeIcon className="size-3" />
				Contacts
			</Badge>
		);
	}

	if (visibility === "organization") {
		return (
			<Badge variant="secondary">
				<Building2Icon className="size-3" />
				Organization
			</Badge>
		);
	}

	return (
		<Badge variant="secondary">
			<LockIcon className="size-3" />
			Private
		</Badge>
	);
}
