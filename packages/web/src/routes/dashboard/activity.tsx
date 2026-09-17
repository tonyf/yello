import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { ActivityView } from "@/components/activity/activity-view";
import { useActivity } from "@/lib/activity";
import { useActivityChatUpdates } from "@/lib/activity-chat-updates";
import { useActivityContacts } from "@/lib/activity-contacts";
import { mergeAuthorizedChatUpdates, useActivityEvents } from "@/lib/activity-events";
import { ApiError } from "@/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { useSetupStatus } from "@/lib/setup";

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
	const [visibleChatIds, setVisibleChatIds] = useState<string[]>([]);

	const updateVisible = useCallback(
		(ids: string[]) =>
			setVisibleChatIds((previous) => (JSON.stringify(previous) === JSON.stringify(ids) ? previous : ids)),
		[],
	);

	const setup = useSetupStatus(viewerId);
	const query = useActivity(viewerId);
	const accessLost = query.error instanceof ApiError && (query.error.status === 401 || query.error.status === 403);

	const updates = useActivityChatUpdates(
		accessLost ? undefined : viewerId,
		visibleChatIds,
		!accessLost,
		query.refreshVersion,
	);

	const events = useActivityEvents(accessLost ? undefined : viewerId, query.data, query.dataUpdatedAt);
	const contacts = useActivityContacts(viewerId);

	const chatUpdates = mergeAuthorizedChatUpdates(query.data, events.entries, updates.entries);

	return (
		<ActivityView
			key={viewerId ?? "signed-out"}
			setup={{
				status: setup.data,
				isPending: setup.isPending,
				isError: setup.isError,
				isFetching: setup.isFetching,
				onRefresh: setup.refetch,
				viewerId,
			}}
			friends={contacts.friends}
			activeChatIds={updates.activeChatIds}
			chatUpdates={chatUpdates}
			deniedChatIds={[...events.denied, ...updates.denied]}
			onVisibleChatsChange={updateVisible}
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
			data={accessLost ? undefined : query.data}
			isPending={query.isPending}
			isError={query.isError || contacts.isError}
		/>
	);
}
