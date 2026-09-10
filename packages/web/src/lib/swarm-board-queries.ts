import { type InfiniteData, type QueryClient, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api, parseApiResponse } from "@/lib/api-client";

export const swarmBoardKey = (swarmId: string, viewerId: string) => ["swarm-board", swarmId, viewerId];

export const swarmBoardReadOptions = {
	staleTime: 30_000,
	gcTime: 10 * 60_000,
	refetchIntervalInBackground: false,
	retry: (failures: number, error: Error) => failures < 1 && !(error instanceof ApiError && error.status < 500),
};

export function swarmPollInterval(error: Error | null, active: boolean) {
	return active && !(error instanceof ApiError && error.status < 500) ? 30_000 : false;
}

export const loadSwarmBoard = (swarmId: string, beforeId?: string, signal?: AbortSignal) =>
	parseApiResponse(
		api.swarms[":swarmId"].board.$get(
			{ param: { swarmId }, query: { includeReplies: "true", beforeId: beforeId || undefined } },
			{ init: { signal } },
		),
	);

export type SwarmBoardData = Awaited<ReturnType<typeof loadSwarmBoard>>;

type BasePost = Omit<SwarmBoardData["posts"][number], "replyPreview">;

export type SwarmBoardPost = BasePost & { replyPreview?: { replies: BasePost[]; hasMore: boolean } };

/** Only the newest page polls. Historical pages have a stable cursor and stay cached. */
export function useSwarmFeed(swarmId: string, viewerId: string, active: boolean, visible: boolean) {
	const key = swarmBoardKey(swarmId, viewerId);
	const qc = useQueryClient();
	const [anchor, setAnchor] = useState<SwarmBoardData | null>(null);

	const head = useQuery({
		...swarmBoardReadOptions,
		queryKey: [...key, "head"],
		queryFn: ({ signal }) => loadSwarmBoard(swarmId, undefined, signal),
		enabled: visible,
		refetchInterval: (query) => swarmPollInterval(query.state.error, active && visible),
	});

	const history = useInfiniteQuery({
		...swarmBoardReadOptions,
		queryKey: [...key, "history", anchor?.posts.at(-1)?.id ?? null],
		initialPageParam: anchor?.posts.at(-1)?.id,
		queryFn: ({ pageParam, signal }) => loadSwarmBoard(swarmId, pageParam, signal),
		getNextPageParam: (last) => (last.hasMore ? last.posts.at(-1)?.id : undefined),
		enabled: visible && !!anchor,
		staleTime: Infinity,
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
	});

	const posts = combineSwarmPages(anchor, head.data, history.data?.pages);

	return {
		...head,
		posts,
		newPosts: !!anchor && head.data?.posts[0]?.id !== anchor.posts[0]?.id,
		hasOlder: anchor ? !history.data || history.hasNextPage : head.data?.hasMore,
		loadingOlder: !!anchor && history.isFetching,
		olderError: anchor ? history.error : null,
		loadOlder: () => {
			if (anchor) void history.fetchNextPage();
			else if (head.data?.hasMore) setAnchor(head.data);
		},
		refresh: () => {
			setAnchor(null);
			void qc.invalidateQueries({ queryKey: [...key, "history"], refetchType: "none" });
			void head.refetch();
		},
		recordReply: (reply: BasePost) => setAnchor((page) => (page ? withSwarmReply(page, reply) : page)),
		resetHistory: () => setAnchor(null),
	};
}

export const withSwarmReply = (page: SwarmBoardData, reply: BasePost): SwarmBoardData => ({
	...page,
	posts: page.posts.map((post: SwarmBoardPost) => {
		if (post.id !== reply.parentId) return post;
		const previous = post.replyPreview;
		const replies = [reply, ...(previous?.replies ?? []).filter((item) => item.id !== reply.id)];

		return {
			...post,
			replyPreview: { replies: replies.slice(0, 2), hasMore: previous?.hasMore || replies.length > 2 },
		};
	}),
});

/** Reply responses already contain the data needed by previews; no feed-wide refetch. */
export function cacheSwarmReply(qc: QueryClient, key: string[], reply: BasePost) {
	qc.setQueryData<SwarmBoardData>([...key, "head"], (page) => (page ? withSwarmReply(page, reply) : page));
	qc.setQueriesData<{ post: BasePost; replies: BasePost[]; hasMore: boolean }>(
		{ queryKey: [...key, "selected"] },
		(data) =>
			data && data.post.id === reply.parentId
				? { ...data, replies: [reply, ...data.replies.filter((item) => item.id !== reply.id)] }
				: data,
	);
	qc.setQueriesData<InfiniteData<SwarmBoardData>>({ queryKey: [...key, "history"] }, (data) =>
		data ? { ...data, pages: data.pages.map((page) => withSwarmReply(page, reply)) } : data,
	);
}

function combineSwarmPages(
	anchor: SwarmBoardData | null,
	head: SwarmBoardData | undefined,
	history: SwarmBoardData[] | undefined,
) {
	const pages = [anchor ?? head, ...(anchor ? (history ?? []) : [])].filter((page): page is SwarmBoardData => !!page);

	// Refresh previews on overlapping head rows without inserting new posts above the reader.
	const currentHead = new Map(head?.posts.map((post) => [post.id, post]));

	const posts = [
		...new Map<string, SwarmBoardPost>(
			pages.flatMap((page) => page.posts).map((post) => [post.id, currentHead.get(post.id) ?? post]),
		).values(),
	];

	return posts;
}
