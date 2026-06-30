import { describe, expect, test } from "bun:test";
import { formatJson, formatJsonError, formatJsonLine } from "./json-output";

describe("json output helpers", () => {
	test("formatJson emits a pretty-printed document with stable keys", () => {
		expect(formatJson({ id: "chat_1", count: 2 })).toBe(`{\n  "id": "chat_1",\n  "count": 2\n}`);
		expect(formatJson([])).toBe("[]");
	});

	test("formatJsonLine emits compact single-line records for NDJSON", () => {
		const line = formatJsonLine({ seqNum: 3, content: "hi\nthere" });
		expect(line).toBe('{"seqNum":3,"content":"hi\\nthere"}');
		expect(line).not.toContain("\n");
	});

	test("formatJsonError wraps Error messages", () => {
		expect(formatJsonError(new Error("Chat ID is required."))).toBe(
			'{"formatVersion":1,"ok":false,"error":{"message":"Chat ID is required."}}',
		);
	});

	test("formatJsonError stringifies non-Error values", () => {
		expect(formatJsonError("boom")).toBe('{"formatVersion":1,"ok":false,"error":{"message":"boom"}}');
		expect(formatJsonError(42)).toBe('{"formatVersion":1,"ok":false,"error":{"message":"42"}}');
	});
});
