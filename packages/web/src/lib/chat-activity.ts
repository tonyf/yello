import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { z } from "zod";
import { SERVER, type Chat } from "@/components/agents/types";
import { api, ApiError, parseApiResponse } from "./api-client";

const Hint = z.object({ chatIds: z.array(z.uuid()).max(200) });

/** Mount once in the chat workspace, including while the mobile list is hidden. */
export function useChatActivity(viewerId: string | null, chats: Pick<Chat, "id">[]) {
	const qc = useQueryClient();
	const key = ["chats", "activity", viewerId] as const;
	const { data = {} } = useQuery<Record<string, string>>({ queryKey: key, queryFn: skipToken });
	const updateChats = useRef<(ids: string[]) => void>(() => {});
	const idsKey = JSON.stringify([...new Set(chats.map((chat) => chat.id))].sort());

	useEffect(() => {
		if (!viewerId) return;
		const queryKey = ["chats", "activity", viewerId] as const;
		const listKey = ["chats", "list", "viewer", viewerId];
		const watched = new Set<string>();
		const dirty = new Set<string>();
		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let refreshing = false;
		let listDirty = false;
		let stopped = false;

		const source =
			typeof EventSource === "undefined"
				? undefined
				: new EventSource(`${SERVER}/api/chats/activity/events`, { withCredentials: true });

		async function refreshBatch(batch: string[]) {
			const response = await parseApiResponse(
				api.chats.activity.cursors.$post({ json: { chatIds: batch } }, { init: { signal: controller.signal } }),
			);

			if (stopped) return;
			const returned = new Map(response.data.map((entry) => [entry.chatId, entry.cursor]));
			qc.setQueryData<Record<string, string>>(queryKey, (previous = {}) => {
				const next = { ...previous };

				for (const id of batch) {
					if (!watched.has(id) || !returned.has(id)) delete next[id];
					else {
						const cursor = returned.get(id);

						if (cursor) next[id] = cursor;
					}
				}

				return next;
			});

			if (batch.some((id) => !returned.has(id))) void qc.invalidateQueries({ queryKey: listKey });
		}

		async function refresh() {
			timer = undefined;
			refreshing = true;
			const ids = [...dirty];
			dirty.clear();
			const refreshList = listDirty;
			listDirty = false;

			try {
				if (refreshList) {
					await qc.cancelQueries({ queryKey: listKey });
					await qc.invalidateQueries({ queryKey: listKey });
				}

				for (let offset = 0; offset < ids.length && !stopped; offset += 100) {
					const batch = ids.slice(offset, offset + 100).filter((id) => watched.has(id));

					if (!batch.length) continue;
					await refreshBatch(batch);
				}
			} catch (error) {
				if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
					stop();
					qc.setQueryData(queryKey, {});
				}
				// Reconnect and the shared repair timer recover transient failures.
			} finally {
				refreshing = false;
				schedule();
			}
		}

		function schedule() {
			if (!stopped && !refreshing && timer === undefined && (dirty.size || listDirty))
				timer = setTimeout(() => void refresh(), 100);
		}

		const repair = () => {
			for (const id of watched) dirty.add(id);
			listDirty = true;
			schedule();
		};

		const repairTimer = setInterval(repair, 300_000);

		function stop() {
			stopped = true;
			clearTimeout(timer);
			clearInterval(repairTimer);
			controller.abort();
			source?.close();
		}

		updateChats.current = (ids) => {
			const next = new Set(ids);

			for (const id of watched)
				if (!next.has(id)) {
					watched.delete(id);
					dirty.delete(id);
				}

			for (const id of next)
				if (!watched.has(id)) {
					watched.add(id);
					dirty.add(id);
				}

			qc.setQueryData<Record<string, string>>(queryKey, (previous = {}) =>
				Object.fromEntries(Object.entries(previous).filter(([id]) => next.has(id))),
			);
			schedule();
		};

		source?.addEventListener("ready", repair);
		source?.addEventListener("resync", repair);
		source?.addEventListener("chats_changed", repair);
		source?.addEventListener("chat_activity", (event: MessageEvent<string>) => {
			try {
				for (const id of Hint.parse(JSON.parse(event.data)).chatIds) {
					if (watched.has(id)) dirty.add(id);
					else listDirty = true;
				}

				schedule();
			} catch {
				repair();
			}
		});

		return () => {
			stop();
			updateChats.current = () => {};

			qc.removeQueries({ queryKey, exact: true });
		};
	}, [viewerId, qc]);

	useEffect(() => {
		updateChats.current(JSON.parse(idsKey));
	}, [idsKey, viewerId]);

	return viewerId ? data : {};
}
