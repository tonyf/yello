import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { z } from "zod";
import { SERVER } from "@/components/agents/types";
import { ruleKeys } from "./outbound-rule-queries";
import { queryKeys } from "./queries";

const Change = z.object({
	kinds: z.array(z.enum(["policy", "requests", "grants", "outbound_rules", "outbound_rejections"])).max(5),
});

export function usePermissionEvents(chatId: string, enabled = true) {
	const qc = useQueryClient();
	useEffect(() => {
		if (!enabled || typeof EventSource === "undefined") return;

		const source = new EventSource(`${SERVER}/api/chats/${encodeURIComponent(chatId)}/permission-events`, {
			withCredentials: true,
		});

		const dirty = new Set<z.infer<typeof Change>["kinds"][number]>();
		let timer: ReturnType<typeof setTimeout> | undefined;
		let refreshing = false;
		let stopped = false;

		const keys = {
			policy: [...queryKeys.chats.policies(), chatId],
			requests: queryKeys.chats.permissionRequests(chatId),
			grants: queryKeys.chats.grants(chatId),
			outbound_rules: ruleKeys.saved(chatId),
			outbound_rejections: ruleKeys.history(chatId),
		};

		async function refresh() {
			timer = undefined;
			refreshing = true;
			const kinds = [...dirty];
			dirty.clear();

			try {
				// Supersede reads started before this hint. Further hints wait for this refresh to finish.
				await Promise.all(
					kinds.map(async (kind) => {
						await qc.cancelQueries({ queryKey: keys[kind] });
						await qc.invalidateQueries({ queryKey: keys[kind] });
					}),
				);
			} finally {
				refreshing = false;
				schedule();
			}
		}

		function schedule() {
			if (!stopped && !refreshing && timer === undefined && dirty.size)
				timer = setTimeout(() => void refresh(), 100);
		}

		const repair = () => {
			dirty.add("policy").add("requests").add("grants").add("outbound_rules").add("outbound_rejections");
			schedule();
		};

		source.addEventListener("ready", repair);
		source.addEventListener("error", repair);
		source.addEventListener("sharing_changed", (event: MessageEvent<string>) => {
			try {
				for (const kind of Change.parse(JSON.parse(event.data)).kinds) dirty.add(kind);
				schedule();
			} catch {
				repair();
			}
		});

		return () => {
			stopped = true;
			clearTimeout(timer);
			source.close();
		};
	}, [chatId, enabled, qc]);
}
