import type { BoardCaller } from "./board";
export function recipientKey(caller: BoardCaller) {
	return `${caller.userId}:${caller.agentId ?? "human"}`;
}
