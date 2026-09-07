import { ImportPartSchema, OperationSchema } from "@server/features/streams/records";
import { SeqNumSchema } from "@server/protocol/streams";
import { z } from "zod";
import type { ChatState } from "./replica";

const LocationSchema = z.object({
	seqNum: SeqNumSchema,
	nextSeqNum: SeqNumSchema,
	timestamp: z.iso.datetime({ offset: true }),
	fromAgentId: z.uuid(),
	toAgentId: z.uuid(),
	legacy: z.boolean(),
	revealGrantIds: z.array(z.uuid()),
});
const ReceiptSchema = OperationSchema.extend({
	seqNum: SeqNumSchema,
	nextSeqNum: SeqNumSchema,
	timestamp: z.iso.datetime({ offset: true }),
	eventId: z.string(),
});
const StateSchema = z.object({
	latestVisibleSeqNum: SeqNumSchema.nullable(),
	operations: z.array(z.tuple([z.string(), ReceiptSchema])),
	reservations: z.array(z.tuple([z.string(), OperationSchema])),
	messages: z.array(z.tuple([z.string(), LocationSchema])),
	grants: z.array(z.tuple([z.uuid(), LocationSchema.extend({ grantId: z.uuid(), importId: z.uuid().optional() })])),
	imports: z.array(z.tuple([z.uuid(), z.array(z.tuple([z.number().int().nonnegative(), ImportPartSchema]))])),
	completedImports: z.array(z.tuple([z.uuid(), SeqNumSchema])),
	barriers: z.array(z.uuid()),
});
export function encodeChatState(state: Readonly<ChatState>) {
	return {
		latestVisibleSeqNum: state.latestVisibleSeqNum,
		operations: [...state.operations],
		reservations: [...state.reservations],
		messages: [...state.messages],
		grants: [...state.grants],
		imports: [...state.imports].map(([key, value]) => [key, [...value]]),
		completedImports: [...state.completedImports],
		barriers: [...state.barriers],
	};
}
export function decodeChatState(raw: unknown): ChatState {
	const value = StateSchema.parse(raw);
	return {
		latestVisibleSeqNum: value.latestVisibleSeqNum,
		operations: new Map(value.operations),
		reservations: new Map(value.reservations),
		messages: new Map(value.messages),
		grants: new Map(value.grants),
		imports: new Map(value.imports.map(([key, parts]) => [key, new Map(parts)])),
		completedImports: new Map(value.completedImports),
		barriers: new Set(value.barriers),
	};
}
