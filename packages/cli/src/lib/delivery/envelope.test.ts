import { expect, test } from "bun:test";
import { MAX_CONTENT_CHARS } from "./constants";
import { COMPACT_INSTRUCTIONS, DELIVERY_INSTRUCTIONS, deliveryContent, probeContent, STOP_PREAMBLE } from "./envelope";
import { attempt, baseline, deadline, enqueue, fixture, selected } from "./fixtures/journal";

function row() {
	const { journal } = fixture();
	const receiver = selected(journal);
	const a = attempt(journal, receiver);
	baseline(journal, receiver, a);
	enqueue(journal, receiver, a);
	const head = journal.head(receiver.id, deadline());
	if (!head) throw new Error("Expected head");
	return { head, receiver };
}

test("full envelope exposes references and exact instructions without bodies or tail", () => {
	const { head, receiver } = row();
	const content = JSON.parse(deliveryContent(head, receiver));
	expect(content).toEqual({
		type: "yello.delivery",
		batchId: head.id,
		receiverId: receiver.id,
		identityId: receiver.identity_id,
		assignmentRevision: receiver.assignment_revision,
		redelivery: false,
		readCommand: `yello delivery read --receiver ${receiver.id} --batch ${head.id} --revision ${receiver.assignment_revision}`,
		replyCommand: `yello delivery reply --receiver ${receiver.id} --batch ${head.id} --revision ${receiver.assignment_revision}`,
		acknowledgeCommand: `yello delivery ack --receiver ${receiver.id} --batch ${head.id} --revision ${receiver.assignment_revision}`,
		instructions: DELIVERY_INSTRUCTIONS,
		chatId: head.chat_id,
		generation: head.generation,
		position: head.start,
		message: { messageId: "message-0", fromAgentId: receiver.runtime_id, createdAt: head.generation },
	});
	expect(JSON.parse(deliveryContent({ ...head, offers: 1 }, receiver)).redelivery).toBe(true);
});

test("full envelope falls back to compact after serialization without truncating addressing", () => {
	const { head, receiver } = row();
	const content = JSON.parse(deliveryContent({ ...head, generation: "g".repeat(MAX_CONTENT_CHARS) }, receiver));
	expect(content.instructions).toBe(COMPACT_INSTRUCTIONS);
	expect(content.batchId).toBe(head.id);
	expect(content.receiverId).toBe(receiver.id);
	expect(Object.keys(content).sort()).toEqual(
		[
			"type",
			"batchId",
			"receiverId",
			"assignmentRevision",
			"redelivery",
			"readCommand",
			"replyCommand",
			"acknowledgeCommand",
			"instructions",
		].sort(),
	);
});

test("UTF-16 final carrier includes escaped JSON and Stop preamble before measuring", () => {
	const { head, receiver } = row();
	const empty = deliveryContent({ ...head, generation: "" }, receiver);
	const boundary = { ...head, generation: "x".repeat(MAX_CONTENT_CHARS - empty.length) };
	expect(deliveryContent(boundary, receiver)).toHaveLength(MAX_CONTENT_CHARS);
	const stop = deliveryContent(boundary, receiver, "Stop");
	expect(stop.startsWith(`${STOP_PREAMBLE}\n`)).toBe(true);
	expect(stop.length).toBeLessThanOrEqual(MAX_CONTENT_CHARS);
	expect(JSON.parse(stop.slice(STOP_PREAMBLE.length + 1)).instructions).toBe(COMPACT_INSTRUCTIONS);
	const unicode = deliveryContent(
		{ ...head, generation: "🦊".repeat((MAX_CONTENT_CHARS - empty.length) / 2) },
		receiver,
	);
	expect(unicode.length).toBeLessThanOrEqual(MAX_CONTENT_CHARS);
	expect(JSON.parse(unicode)).toHaveProperty("generation");
	const escaped = deliveryContent({ ...head, generation: "\u0000".repeat(MAX_CONTENT_CHARS / 6) }, receiver);
	expect(JSON.parse(escaped).instructions).toBe(COMPACT_INSTRUCTIONS);
});

test("even compact too large throws content_too_large", () => {
	const { head, receiver } = row();
	expect(() => deliveryContent(head, { ...receiver, assignment_revision: "x".repeat(MAX_CONTENT_CHARS) })).toThrow(
		expect.objectContaining({ code: "content_too_large", disposition: "stop" }),
	);
});

test("probe content contains exact generation-bound receipt command", () => {
	expect(JSON.parse(probeContent("receiver", "revision", "generation"))).toEqual({
		type: "yello.probe",
		probeId: "probe-generation",
		receiverId: "receiver",
		assignmentRevision: "revision",
		connectionGeneration: "generation",
		acknowledgeCommand:
			"yello delivery ack --receiver receiver --batch probe-generation --revision revision --connection generation",
	});
});
