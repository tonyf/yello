import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { ActivityView } from "@/components/activity/activity-view";
import { useActivity } from "@/lib/activity";
import { useActivityChatUpdates } from "@/lib/activity-chat-updates";
import { useActivityContacts } from "@/lib/activity-contacts";
import { ApiError } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/dashboard/activity")({
	validateSearch: () => ({}),
	beforeLoad: ({ location }) => {
		if (location.searchStr) throw redirect({ to: "/dashboard/activity", search: {}, replace: true });
	},
	component: ActivityPage,
});

function ActivityPage() {
	const qc = useQueryClient();
	const { data: session } = authClient.useSession();
	const viewerId = session?.user.id;
	const { view, setView, visibleChatIds, setVisibleChatIds, feedVisible, liveVisible } = useFeedVisibility();

	const query = useActivity(viewerId);
	const live = useActivity(viewerId, true, view === "live");
	const accessLost = query.error instanceof ApiError && (query.error.status === 401 || query.error.status === 403);

	const updates = useActivityChatUpdates(
		accessLost ? undefined : viewerId,
		visibleChatIds,
		!accessLost,
		query.refreshVersion + live.refreshVersion,
	);

	const contacts = useActivityContacts(viewerId, session?.session.activeOrganizationId);
	const queries = [query, contacts];
	const isPending = queries.some((query) => query.isPending);
	const isError = queries.some((query) => query.isError);

	return (
		<ActivityView
			key={viewerId ?? "signed-out"}
			friends={contacts.friends}
			view={view}
			onViewChange={(next) => {
				setVisibleChatIds([]);
				setView(next);
			}}
			liveConnected={updates.connected}
			activeChatIds={updates.activeChatIds}
			chatUpdates={updates.entries}
			deniedChatIds={updates.denied}
			onFeedVisibleChatsChange={feedVisible}
			onLiveVisibleChatsChange={liveVisible}
			live={{
				data: live.data,
				isPending: live.isPending,
				isError: live.isError || updates.isError,
				hasMore: live.hasMore,
				loadingMore: live.loadingMore,
				olderError: !!live.olderError,
				onLoadMore: live.loadOlder,
			}}
			hasMore={query.hasMore || contacts.hasNextPage}
			loadingMore={query.loadingMore || contacts.loadingMore}
			olderError={!!query.olderError || contacts.olderError}
			onLoadMore={() => {
				query.loadOlder();
				contacts.loadMore();
			}}
			onRefresh={async () => {
				await Promise.all([
					query.refresh(),
					contacts.refresh(),
					qc.invalidateQueries({ queryKey: ["activity-chat-previews", viewerId] }),
				]);
			}}
			refreshVersion={query.refreshVersion}
			data={accessLost || isPending ? undefined : query.data}
			isPending={isPending}
			isError={isError}
		/>
	);
}

function useFeedVisibility() {
	const [view, setView] = useState("feed");
	const [visibleChatIds, setVisibleChatIds] = useState<string[]>([]);

	const updateVisible = useCallback(
		(ids: string[]) =>
			setVisibleChatIds((previous) => (JSON.stringify(previous) === JSON.stringify(ids) ? previous : ids)),
		[],
	);

	const feedVisible = useCallback(
		(ids: string[]) => {
			if (view === "feed") updateVisible(ids);
		},
		[view, updateVisible],
	);

	const liveVisible = useCallback(
		(ids: string[]) => {
			if (view === "live") updateVisible(ids);
		},
		[view, updateVisible],
	);

	return { view, setView, visibleChatIds, setVisibleChatIds, feedVisible, liveVisible };
}
