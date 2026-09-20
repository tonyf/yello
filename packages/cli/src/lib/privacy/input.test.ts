import { expect, test } from "bun:test";
import { readPrivacyInput, readPrivacyJsonl } from "./input";

function stream(...parts: Uint8Array[]) {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const part of parts) controller.enqueue(part);
			controller.close();
		},
	});
}

test("input preserves BOM, embedded NUL, and final whitespace across UTF-8 chunks", async () => {
	const bytes = Buffer.from("\ufeffé\0😊\r\n");
	const text = await readPrivacyInput(stream(bytes.subarray(0, 4), bytes.subarray(4)));
	expect(text).toBe("\ufeffé\0😊\r\n");
});

test("invalid UTF-8 and excessive input fail without echoing content", async () => {
	await expect(readPrivacyInput(stream(new Uint8Array([0xc3])))).rejects.toThrow("valid UTF-8");
	await expect(readPrivacyInput(stream(new Uint8Array(1024 * 1024 + 1)))).rejects.toThrow("exceeds 1 MiB");
});

test("JSONL handles split records and preserves escaped newlines", async () => {
	const records = [];

	for await (const text of readPrivacyJsonl(
		stream(Buffer.from('{"text":"é\\n"}\r\n{"te'), Buffer.from('xt":"second"}')),
	))
		records.push(text);
	expect(records).toEqual(["é\n", "second"]);
});

test.each(['{"text":"\\ud800"}', '{"text":42}', '{"other":"secret-sentinel"}', "secret-sentinel"])(
	"invalid JSONL is rejected without exposing the record: %s",
	async (input) => {
		let error: unknown;

		try {
			for await (const _ of readPrivacyJsonl(stream(Buffer.from(input)))) {
				/* consume */
			}
		} catch (cause) {
			error = cause;
		}

		expect(error).toBeInstanceOf(Error);
		expect(String(error)).not.toContain("secret-sentinel");
	},
);
