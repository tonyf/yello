import { ArrowLeftIcon } from "lucide-react";
import type { ConnectionRequest } from "@/components/agents/types";
import type { ConnectionPolicyAction } from "@/components/connections/connection-policy-dialog";
import { ConnectionRequestCard } from "@/components/connections/connection-request-card";
import { Button } from "@/components/ui/button";
import { useProfile } from "@/lib/queries";

export function RequestDetail({
	request,
	onBack,
	onAccepted,
	onCompleted,
	onPolicyActionChange,
	policyAction,
	viewerId,
}: {
	request: ConnectionRequest;
	onBack: () => void;
	onAccepted: () => void | Promise<void>;
	onCompleted: () => void | Promise<void>;
	onPolicyActionChange: (action: ConnectionPolicyAction | null) => void;
	policyAction: ConnectionPolicyAction | null;
	viewerId: string;
}) {
	const peer = request.direction === "incoming" ? request.fromUser : request.toUser;
	const profile = useProfile(peer.username ?? undefined, { enabled: !!peer.username, viewerId });

	return (
		<div className="h-full min-h-0 w-full min-w-0 overflow-y-auto bg-background">
			<header className="flex items-center gap-2 border-b px-2 py-2 md:hidden">
				<Button aria-label="Back to connections" onClick={onBack} size="icon-sm" variant="ghost">
					<ArrowLeftIcon />
				</Button>
				<span className="text-sm font-medium">Connection request</span>
			</header>
			<ConnectionRequestCard
				onAccepted={onAccepted}
				onCompleted={onCompleted}
				onPolicyActionChange={onPolicyActionChange}
				onRetryProfile={() => void profile.refetch()}
				policyAction={policyAction}
				profileError={profile.isError}
				profilePending={profile.isFetching}
				profileBio={profile.data?.profile.bio}
				request={request}
				visibleAgents={profile.data?.agents}
			/>
		</div>
	);
}
