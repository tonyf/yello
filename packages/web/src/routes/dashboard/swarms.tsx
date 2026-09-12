import { createFileRoute, Outlet } from "@tanstack/react-router";
import { useSession } from "@/lib/auth-client";
import { useSwarmEvents } from "@/lib/swarm-events";

function SwarmsRoute() {
	const { data: session } = useSession();
	useSwarmEvents(session?.user.id);

	return <Outlet />;
}

export const Route = createFileRoute("/dashboard/swarms")({
	component: SwarmsRoute,
});
