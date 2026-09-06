import type { S2Basin } from "@s2-dev/streamstore";
import { decodeRecord } from "@server/features/streams/records";
import type { StreamReplica } from "@server/features/streams/replica";
import {
	describeSource,
	provisionConversationSource,
	resolveConversationSource,
} from "@server/features/streams/source";
import { extractPiiRevealTokenIds } from "@server/protocol/pii";
import type { SourceDescriptor } from "@server/protocol/streams";
import { verifyChatMessage, verifyConversationRecord } from "./chat-message";
import { type ChatState, chatReplica } from "./replica";

export type RevealGrant = { id: string; chatId: string; fromAgentId: string; toAgentId: string };
/** The index locates the proof; only the verified canonical record can authorize a reveal. */
export async function verifyGrantProof(
	replica: StreamReplica<ChatState>,
	source: SourceDescriptor,
	grant: RevealGrant,
): Promise<"legacy" | "v2" | "import" | null> {
	if (source.kind !== "chat" || source.id !== grant.chatId) return null;
	await replica.fresh();
	const proof = replica.inspect((state) => state.grants.get(grant.id));
	if (!proof || proof.fromAgentId !== grant.fromAgentId || proof.toAgentId !== grant.toAgentId) return null;
	const row = (await replica.backend.read(proof.seqNum, 1))[0];
	if (!row || row.seqNum !== proof.seqNum) return null;
	const decoded = decodeRecord(source, row);
	if (decoded.type !== "message") return null;
	const { message, envelope } = decoded;
	if (
		message.fromAgentId !== grant.fromAgentId ||
		message.toAgentId !== grant.toAgentId ||
		!extractPiiRevealTokenIds(message.content).includes(grant.id) ||
		!(await verifyChatMessage(message))
	)
		return null;
	if (!envelope)
		return proof.importId && replica.inspect((state) => state.completedImports.has(proof.importId ?? ""))
			? "import"
			: "legacy";
	if (
		!envelope.payload.revealGrantIds.includes(grant.id) ||
		!envelope.audience.agentIds?.includes(grant.toAgentId) ||
		!(await verifyConversationRecord(envelope))
	)
		return null;
	return "v2";
}
export async function committedGrantProof(basin: S2Basin, grant: RevealGrant) {
	const source = await resolveConversationSource("chat", grant.chatId);
	await provisionConversationSource(source, basin);
	return verifyGrantProof(await chatReplica(basin, source), describeSource(source), grant);
}
