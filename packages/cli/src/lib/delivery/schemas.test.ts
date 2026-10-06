import { expect, test } from "bun:test";
import { AcknowledgeBatchInput, ReadBatchInput } from "./schemas";

const chat = "442cf79f-9356-4137-8579-1b0b2e3e762d";

test("a batch selector names exactly one source, and only chat batches take a reply", () => {
	expect(ReadBatchInput.safeParse({ chat, batch: "b", receipt: "r" }).success).toBe(true);
	expect(ReadBatchInput.safeParse({ inbox: true, batch: "b", receipt: "r" }).success).toBe(true);
	expect(ReadBatchInput.safeParse({ batch: "b", receipt: "r" }).success).toBe(false);
	expect(ReadBatchInput.safeParse({ chat, inbox: true, batch: "b", receipt: "r" }).success).toBe(false);

	expect(AcknowledgeBatchInput.safeParse({ chat, batch: "b", receipt: "r", reply: "Thanks" }).success).toBe(true);
	expect(AcknowledgeBatchInput.safeParse({ inbox: true, batch: "b", receipt: "r", reply: "Thanks" }).success).toBe(
		false,
	);
});
