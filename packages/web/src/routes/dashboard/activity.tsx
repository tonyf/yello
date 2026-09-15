import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
import { z } from "zod";
import { ActivityView } from "@/components/activity/activity-view";
import { connectionCards } from "@/components/activity/friend-request";
import { useActivity } from "@/lib/activity";
import { useActivityEvents } from "@/lib/activity-events";
import { ApiError } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { useConnections } from "@/lib/discovery-queries";
import { useConnectionRequests, invalidateRelationshipQueries } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/activity")({
	validateSearch: (search) => ({ window: z.enum(["1h", "24h", "7d"]).catch("24h").parse(search.window) }),
	component: ActivityPage,
});

function ActivityPage() {
	const { data: session } = authClient.useSession();
	const { window } = Route.useSearch();
	const viewerId = session?.user.id;
	const query = useActivity(viewerId, window);
	const accessLost = query.error instanceof ApiError && (query.error.status === 401 || query.error.status === 403);
	const liveConnected = useActivityEvents(accessLost ? undefined : viewerId);
	const contacts = useActivityContacts(viewerId, session?.session.activeOrganizationId);
	const queries = [query, contacts];
	const isPending = queries.some((query) => query.isPending);
	const isError = queries.some((query) => query.isError);

	return (
		<ActivityView
			key={viewerId ?? "signed-out"}
			friends={contacts.friends}
			liveConnected={liveConnected}
			activeChatIds={liveConnected ? recentChats(query.data) : []}
			hasMore={contacts.hasNextPage}
			onLoadMore={contacts.loadMore}
			data={accessLost || isPending ? undefined : query.data}
			isPending={isPending}
			isError={isError}
		/>
	);
}

function recentChats(data: ReturnType<typeof useActivity>["data"]) {
	if (!data) return [];
	const cutoff = Date.parse(data.to) - 60_000;

	return [
		...new Set(
			data.entries.flatMap((entry) =>
				entry.source.kind === "chat" && Date.parse(entry.occurredAt) >= cutoff ? [entry.source.id] : [],
			),
		),
	];
}

function useActivityContacts(viewerId: string | undefined, activeOrganizationId: string | null | undefined) {
	const qc = useQueryClient();

	const connections = useConnections({
		viewerId: viewerId ?? null,
		query: "",
		activeOrganizationId,
	});

	const incoming = useConnectionRequests("incoming", viewerId);
	const outgoing = useConnectionRequests("outgoing", viewerId);
	useEffect(() => {
		if (!viewerId) return;

		const refresh = () => {
			if (document.visibilityState !== "hidden") invalidateRelationshipQueries(qc);
		};

		const timer = setInterval(refresh, 30_000);

		return () => clearInterval(timer);
	}, [viewerId, qc]);

	const friends = connectionCards(
		connections.isError ? [] : (connections.data?.pages.flatMap((page) => page.data) ?? []),
		[...(incoming.isError ? [] : (incoming.data ?? [])), ...(outgoing.isError ? [] : (outgoing.data ?? []))],
	);

	const queries = [connections, incoming, outgoing];

	return {
		friends,
		isPending: queries.some((query) => query.isPending),
		isError: queries.some((query) => query.isError),
		hasNextPage: connections.hasNextPage,
		loadMore: () => {
			if (connections.hasNextPage && !connections.isFetchingNextPage) void connections.fetchNextPage();
		},
	};
}
