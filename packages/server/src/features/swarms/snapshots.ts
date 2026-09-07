import { OperationSchema, SwarmImportPartSchema } from "@server/features/streams/records";
import { SeqNumSchema } from "@server/protocol/streams";
import { BoardBriefResponse, BoardNotificationResponse, BoardPostResponse } from "@server/schemas/swarm-board";
import { z } from "zod";
import { indexNotifications } from "./notifications";
import { indexPosts } from "./post-index";
import type { SwarmState } from "./replica";

const StateSchema = z.object({
	operations: z.array(
		z.tuple([
			z.string(),
			OperationSchema.extend({
				seqNum: SeqNumSchema,
				nextSeqNum: SeqNumSchema,
				timestamp: z.iso.datetime({ offset: true }),
				eventId: z.string(),
			}),
		]),
	),
	posts: z.array(
		z.tuple([
			z.uuid(),
			z.object({ post: BoardPostResponse, seqNum: SeqNumSchema, index: z.number().int().nonnegative() }),
		]),
	),
	brief: BoardBriefResponse.nullable(),
	notifications: z.array(z.tuple([z.uuid(), BoardNotificationResponse])),
	imports: z.array(z.tuple([z.uuid(), z.array(z.tuple([z.number().int().nonnegative(), SwarmImportPartSchema]))])),
	barriers: z.array(z.uuid()),
	completedImports: z.array(z.tuple([z.uuid(), SeqNumSchema])),
});
export function encodeSwarmState(state: Readonly<SwarmState>) {
	return {
		operations: [...state.operations],
		posts: [...state.posts],
		brief: state.brief,
		notifications: [...state.notifications],
		imports: [...state.imports].map(([id, parts]) => [id, [...parts]]),
		barriers: [...state.barriers],
		completedImports: [...state.completedImports],
	};
}
export function decodeSwarmState(raw: unknown): SwarmState {
	const v = StateSchema.parse(raw);
	return {
		operations: new Map(v.operations),
		posts: new Map(v.posts),
		postsByParent: indexPosts(v.posts.map(([, entry]) => entry)),
		brief: v.brief,
		notifications: new Map(v.notifications),
		notificationInboxes: indexNotifications(v.notifications.map(([, notification]) => notification)),
		imports: new Map(v.imports.map(([id, parts]) => [id, new Map(parts)])),
		barriers: new Set(v.barriers),
		completedImports: new Map(v.completedImports),
	};
}
