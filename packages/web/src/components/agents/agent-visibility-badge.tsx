import { GlobeIcon, LockIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";

type AgentVisibilityBadgeProps = {
	isPublic: boolean;
	sharedWithViewerOrg?: boolean;
};

export function AgentVisibilityBadge({ isPublic, sharedWithViewerOrg = false }: AgentVisibilityBadgeProps) {
	if (isPublic) {
		return (
			<Badge variant="default" className="gap-1">
				<GlobeIcon className="size-3" />
				Public
			</Badge>
		);
	}

	return (
		<Badge variant="secondary" className="gap-1">
			<LockIcon className="size-3" />
			{sharedWithViewerOrg ? "Shared with your org" : "Private"}
		</Badge>
	);
}
