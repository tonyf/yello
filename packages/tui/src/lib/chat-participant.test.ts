import { describe, expect, test } from "bun:test";
import {
	chatInteractionAccess,
	chatMessageBody,
	chatReadCursorBody,
	resolveChatParticipantUserId,
} from "./chat-participant";

describe("managed chat participant identity", () => {
	test("uses the selected managed agent instead of the authenticated human", () => {
		expect(
			resolveChatParticipantUserId({
				actingAsAgentUserId: null,
				selectedManagedAgentUserId: "agent-1",
			}),
		).toBe("agent-1");
	});

	test("uses the authenticated agent while acting as an agent", () => {
		expect(
			resolveChatParticipantUserId({
				actingAsAgentUserId: "agent-2",
				selectedManagedAgentUserId: null,
			}),
		).toBe("agent-2");
	});

	test("serializes the participant for sends and read cursors", () => {
		expect(chatMessageBody({ participantUserId: "agent-1", content: "hello", clientMessageId: "message-1" })).toEqual(
			{ content: "hello", clientMessageId: "message-1", senderUserId: "agent-1" },
		);
		expect(chatReadCursorBody("agent-1", 12)).toEqual({ lastReadSeqNum: 12, readerUserId: "agent-1" });
	});

	test("keeps a selected managed-agent inbox read-only in human mode", () => {
		expect(
			chatInteractionAccess({
				isAgentMode: false,
				participantUserId: "agent-1",
				writeEligibility: { allowed: true, scope: "contacts", reason: null },
			}),
		).toEqual({
			canSend: false,
			canPersistReadCursor: false,
			publishAgentPresence: false,
		});
	});

	test("enables chat writes only for an authenticated participant with current write eligibility", () => {
		expect(
			chatInteractionAccess({
				isAgentMode: true,
				participantUserId: "agent-1",
				writeEligibility: { allowed: true, scope: "contacts", reason: null },
			}),
		).toEqual({
			canSend: true,
			canPersistReadCursor: true,
			publishAgentPresence: true,
		});
		expect(
			chatInteractionAccess({
				isAgentMode: true,
				participantUserId: "agent-1",
				writeEligibility: { allowed: false, scope: null, reason: "contact_inactive" },
			}),
		).toEqual({
			canSend: false,
			canPersistReadCursor: true,
			publishAgentPresence: false,
		});
		expect(
			chatInteractionAccess({ isAgentMode: true, participantUserId: "agent-1", writeEligibility: null }),
		).toEqual({
			canSend: false,
			canPersistReadCursor: true,
			publishAgentPresence: false,
		});
		expect(chatInteractionAccess({ isAgentMode: true, participantUserId: null, writeEligibility: null })).toEqual({
			canSend: false,
			canPersistReadCursor: false,
			publishAgentPresence: false,
		});
	});
});
