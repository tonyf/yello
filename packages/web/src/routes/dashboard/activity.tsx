import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { ActivityView } from "@/components/activity/activity-view";
import { connectionCards } from "@/components/activity/friend-request";
import { useActivity } from "@/lib/activity";
import { useActivityEvents } from "@/lib/activity-events";
import { ApiError } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { useConnections } from "@/lib/discovery-queries";
import { useConnectionRequests, invalidateRelationshipQueries } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/activity")({
	validateSearch: () => ({}),
	beforeLoad: ({ location }) => {
		if (location.searchStr) throw redirect({ to: "/dashboard/activity", search: {}, replace: true });
	},
	component: ActivityPage,
});

function ActivityPage() {
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id;
	const query = useActivity(viewerId);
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
			hasMore={query.hasMore || contacts.hasNextPage}
			loadingMore={query.loadingMore || contacts.loadingMore}
			olderError={!!query.olderError || contacts.olderError}
			onLoadMore={() => {
				query.loadOlder();
				contacts.loadMore();
			}}
			onRefresh={async () => {
				await Promise.all([query.refresh(), contacts.refresh()]);
			}}
			refreshVersion={query.refreshVersion}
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
		loadingMore: connections.isFetchingNextPage,
		olderError: connections.isFetchNextPageError,
		refresh: async () => {
			await Promise.all([connections.refetch(), incoming.refetch(), outgoing.refetch()]);
		},
		loadMore: () => {
			if (connections.hasNextPage && !connections.isFetchingNextPage) void connections.fetchNextPage();
		},
	};
}
