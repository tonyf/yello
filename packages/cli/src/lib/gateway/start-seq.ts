import type { GatewayChatState } from "./state.js";

export type GatewayStartSeq = number | "tail";

export function decideGatewayStartSeq(
	stateEntry: Pick<GatewayChatState, "lastSeqNum"> | null | undefined,
	readCursor: number | null | undefined,
	fromStart: boolean,
): GatewayStartSeq {
	if (stateEntry && Number.isFinite(stateEntry.lastSeqNum)) return stateEntry.lastSeqNum + 1;
	if (readCursor !== null && readCursor !== undefined && Number.isFinite(readCursor)) return readCursor + 1;
	if (fromStart) return 0;
	return "tail";
}
