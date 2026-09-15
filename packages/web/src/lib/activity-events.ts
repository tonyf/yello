import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { SERVER } from "@/components/agents/types";

/** Chat hints refresh the authorized snapshot; the existing poll repairs missed hints and board changes. */
export function useActivityEvents(viewerId: string | undefined) {
	const qc = useQueryClient();
	const [connection, setConnection] = useState({ viewerId, connected: false });

	if (connection.viewerId !== viewerId) setConnection({ viewerId, connected: false });
	useEffect(() => {
		if (!viewerId || typeof EventSource === "undefined") return;
		const source = new EventSource(`${SERVER}/api/chats/activity/events`, { withCredentials: true });
		let timer: ReturnType<typeof setTimeout> | undefined;
		let stopped = false;
		let dirty = false;
		let refreshing = false;
		let lastRefresh = Date.now();

		async function refresh() {
			timer = undefined;

			if (stopped || document.visibilityState === "hidden") return;
			dirty = false;
			refreshing = true;
			lastRefresh = Date.now();

			try {
				await qc.invalidateQueries({ queryKey: ["activity", viewerId, "head"] }, { cancelRefetch: false });
			} finally {
				refreshing = false;

				if (dirty) schedule();
			}
		}

		function schedule() {
			dirty = true;

			if (!stopped && !refreshing && timer === undefined && document.visibilityState !== "hidden") {
				// Activity has a bounded, comparatively expensive history read so older pages do not need to be fetched again.
				timer = setTimeout(() => void refresh(), Math.max(100, 10_000 - (Date.now() - lastRefresh)));
			}
		}

		const ready = () => {
			if (stopped) return;
			setConnection({ viewerId, connected: true });
			schedule();
		};

		const interrupted = () => {
			if (!stopped) setConnection({ viewerId, connected: false });
		};

		const visible = () => {
			if (document.visibilityState !== "hidden" && dirty) schedule();
		};

		source.addEventListener("ready", ready);
		source.addEventListener("error", interrupted);

		for (const event of ["resync", "chats_changed", "chat_activity"]) source.addEventListener(event, schedule);
		document.addEventListener("visibilitychange", visible);

		return () => {
			stopped = true;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", visible);
			source.close();
		};
	}, [viewerId, qc]);

	return !!viewerId && connection.viewerId === viewerId && connection.connected;
}
