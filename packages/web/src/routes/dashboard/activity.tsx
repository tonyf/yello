import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { ActivityView } from "@/components/activity/activity-view";
import { useActivity } from "@/lib/activity";
import { ApiError } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/dashboard/activity")({
	validateSearch: (search) => ({ window: z.enum(["1h", "24h", "7d"]).catch("24h").parse(search.window) }),
	component: ActivityPage,
});

function ActivityPage() {
	const { data: session } = authClient.useSession();
	const { window } = Route.useSearch();
	const navigate = useNavigate({ from: "/dashboard/activity" });
	const [autoRefresh, setAutoRefresh] = useState(true);
	const query = useActivity(session?.user.id, window, autoRefresh);
	const accessLost = query.error instanceof ApiError && (query.error.status === 401 || query.error.status === 403);

	return (
		<ActivityView
			data={accessLost ? undefined : query.data}
			isPending={query.isPending}
			isFetching={query.isFetching}
			isError={query.isError}
			window={window}
			onWindow={(window) => void navigate({ search: { window }, replace: true })}
			autoRefresh={autoRefresh}
			onAutoRefresh={() => setAutoRefresh((value) => !value)}
			onRefresh={() => void query.refetch()}
		/>
	);
}
