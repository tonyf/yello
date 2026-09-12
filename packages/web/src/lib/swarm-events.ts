import { type Query, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import { SERVER } from "@/components/agents/types";
import { ApiError } from "./api-client";

const Kind = z.enum(["board", "notifications", "invitations", "swarms"]);

const Change = z.object({ swarmId: z.uuid().optional(), kinds: z.array(Kind).max(4) });

const Batch = z.object({ changes: z.array(Change).max(100) });

type Hint = z.infer<typeof Change>;

function swarmQueryMatches(query: Query, viewerId: string, hint: Hint, repair = false) {
	if (
		query.state.error instanceof ApiError &&
		query.state.error.status < 500 &&
		(repair || !hint.kinds.includes("swarms"))
	)
		return false;
	const [resource, scope, viewerOrId, detailViewer] = query.queryKey;

	if (resource === "swarms") {
		return (
			detailViewer === viewerId &&
			hint.kinds.includes("swarms") &&
			(scope === "list" || !hint.swarmId || viewerOrId === hint.swarmId)
		);
	}

	if (resource === "swarm-invitations") return scope === viewerId && hint.kinds.includes("invitations");

	if (resource !== "swarm-board" || viewerOrId !== viewerId || (hint.swarmId && scope !== hint.swarmId)) return false;

	if (query.meta?.swarmLive === false) return false;

	return query.queryKey[3] === "notifications"
		? hint.kinds.includes("notifications")
		: isCurrentBoardPage(query.queryKey) && hint.kinds.includes("board");
}

/** Historical cursors are snapshots; live hints refresh only current pages. */
function isCurrentBoardPage(key: readonly unknown[]) {
	return ["head", "selected"].includes(String(key[3])) || (key.at(-2) === "newest" && key.at(-1) === null);
}

/** One viewer connection for all queries under the swarm route. REST remains authoritative. */
export function useSwarmEvents(viewerId: string | undefined) {
	const qc = useQueryClient();
	useEffect(() => {
		if (!viewerId) return;
		const viewer = viewerId;
		let source: EventSource | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let refreshing = false;
		let stopped = false;
		const dirty = new Map<string, Hint>();
		let full = false;
		const all: Hint = { kinds: ["board", "notifications", "invitations", "swarms"] };
		const visible = () => document.visibilityState !== "hidden";

		function schedule() {
			if (!stopped && visible() && !refreshing && timer === undefined && (full || dirty.size))
				timer = setTimeout(() => void refresh(), 100);
		}

		async function refresh() {
			timer = undefined;
			refreshing = true;
			const repair = full;
			const hints = full ? [all] : [...dirty.values()];
			dirty.clear();
			full = false;
			const predicate = (query: Query) => hints.some((hint) => swarmQueryMatches(query, viewer, hint, repair));

			try {
				await qc.cancelQueries({ predicate });

				if (!stopped && visible()) await qc.invalidateQueries({ predicate });
			} finally {
				refreshing = false;
				schedule();
			}
		}

		const repair = () => {
			full = true;
			dirty.clear();
			schedule();
		};

		function connect() {
			const needed =
				visible() &&
				qc
					.getQueryCache()
					.getAll()
					.some((query) => query.isActive() && swarmQueryMatches(query, viewer, all, true));

			if (!needed) {
				source?.close();
				source = undefined;
				clearTimeout(timer);
				timer = undefined;

				return;
			}

			if (source || typeof EventSource === "undefined") return;
			source = new EventSource(`${SERVER}/api/swarm-events`, { withCredentials: true });
			source.addEventListener("ready", repair);
			source.addEventListener("swarm_changed", (event: MessageEvent<string>) => {
				try {
					if (!full)
						for (const change of Batch.parse(JSON.parse(event.data)).changes) {
							const key = change.swarmId ?? "";
							const previous = dirty.get(key);
							dirty.set(key, { ...change, kinds: [...new Set([...(previous?.kinds ?? []), ...change.kinds])] });
						}

					if (dirty.size > 100) repair();
					else schedule();
				} catch {
					repair();
				}
			});
		}

		connect();

		const unsubscribe = qc.getQueryCache().subscribe((event) => {
			if (["swarms", "swarm-board", "swarm-invitations"].includes(String(event.query.queryKey[0]))) connect();
		});

		const foreground = () => {
			connect();

			if (visible()) repair();
		};

		const interval = setInterval(repair, 5 * 60_000);
		document.addEventListener("visibilitychange", foreground);

		return () => {
			stopped = true;
			source?.close();
			unsubscribe();
			clearTimeout(timer);
			clearInterval(interval);
			document.removeEventListener("visibilitychange", foreground);
		};
	}, [viewerId, qc]);
}
