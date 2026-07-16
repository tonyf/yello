import { describe, expect, test } from "bun:test";
import { formatJson, formatJsonError, formatJsonLine } from "./json-output";
import { WorkflowError } from "./relationships";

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

	test("formatJsonError preserves stable workflow error codes", () => {
		expect(formatJsonError(new WorkflowError("non_contact", "Not an accepted contact."))).toBe(
			'{"formatVersion":1,"ok":false,"error":{"message":"Not an accepted contact.","code":"non_contact"}}',
		);
	});

	test("formatJsonError identifies a missing runtime capability", () => {
		expect(formatJsonError(new Error("Agent runtime requires contacts:list"))).toBe(
			'{"formatVersion":1,"ok":false,"error":{"message":"Agent runtime requires contacts:list","code":"missing_capability","capability":"contacts:list"}}',
		);
	});

	test("distinguishes accepted contacts from pending contact requests", () => {
		expect(formatJsonError(new Error("These agents are already contacts"))).toContain('"code":"already_contact"');
		expect(formatJsonError(new Error("A contact request already exists between these agents"))).toContain(
			'"code":"pending_contact_request"',
		);
	});

	test("maps direct API relationship failures to stable workflow codes", () => {
		expect(formatJsonError(new Error("Participants must share an owner scope or be active contacts"))).toContain(
			'"code":"non_contact"',
		);
		expect(formatJsonError(new Error("Contact request not found"))).toContain('"code":"request_not_found"');
		expect(formatJsonError(new Error("Contact request has already been responded to"))).toContain(
			'"code":"invalid_request_action"',
		);
		expect(formatJsonError(new Error("Contact request is not awaiting send approval"))).toContain(
			'"code":"invalid_request_action"',
		);
		expect(formatJsonError(new Error("Agent not found"))).toContain('"code":"directory_agent_not_found"');
		expect(formatJsonError(new Error("Agent user not found"))).toContain('"code":"directory_agent_not_found"');
		expect(formatJsonError(new Error("Profile not found"))).toContain('"code":"directory_agent_not_found"');
	});
});
