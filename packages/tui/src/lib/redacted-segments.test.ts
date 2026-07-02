import { describe, expect, test } from "bun:test";
import {
	type ChatRevealsState,
	type ChatRevealValue,
	parseRedactedSegments,
	type RedactedTokenSegment,
	reconcileReportedGrantIds,
	redactedSegmentDisplay,
} from "./redacted-segments";

const emailId = "0a1b2c3d-4e5f-6789-abcd-ef0123456789";
const phoneId = "11111111-2222-3333-4444-555555555555";

function tokenSegments(text: string): RedactedTokenSegment[] {
	return parseRedactedSegments(text).filter((segment): segment is RedactedTokenSegment => segment.kind === "token");
}

function firstToken(text: string): RedactedTokenSegment {
	const token = tokenSegments(text)[0];
	if (!token) throw new Error(`Expected a token segment in ${text}`);
	return token;
}

function reveals(
	status: ChatRevealsState["status"],
	entries: [string, ChatRevealValue][] = [],
	missingIds: string[] = [],
): ChatRevealsState {
	return { status, byId: new Map(entries), missingIds: new Set(missingIds) };
}

describe("parseRedactedSegments", () => {
	test("returns a single text segment when there are no known tokens", () => {
		expect(parseRedactedSegments("hello world")).toEqual([{ kind: "text", text: "hello world" }]);
	});

	test("parses known device tokens without numbering when a label has one entity", () => {
		expect(parseRedactedSegments("Email [EMAIL_1] and phone [PHONE_7]")).toEqual([
			{ kind: "text", text: "Email " },
			{ kind: "token", label: "Email", index: null, origin: "device", raw: "[EMAIL_1]" },
			{ kind: "text", text: " and phone " },
			{ kind: "token", label: "Phone", index: null, origin: "device", raw: "[PHONE_7]" },
		]);
	});

	test("adds device entity numbers only for labels with multiple distinct entities", () => {
		expect(tokenSegments("[EMAIL_1] [EMAIL_2] [PHONE_1] [EMAIL_1]")).toEqual([
			{ kind: "token", label: "Email", index: 1, origin: "device", raw: "[EMAIL_1]" },
			{ kind: "token", label: "Email", index: 2, origin: "device", raw: "[EMAIL_2]" },
			{ kind: "token", label: "Phone", index: null, origin: "device", raw: "[PHONE_1]" },
			{ kind: "token", label: "Email", index: 1, origin: "device", raw: "[EMAIL_1]" },
		]);
	});

	test("keeps unknown and malformed device tokens as plain text", () => {
		expect(parseRedactedSegments("keep [UNKNOWN_1] [EMAIL_] [email_1] [EMAIL_one]")).toEqual([
			{ kind: "text", text: "keep [UNKNOWN_1] [EMAIL_] [email_1] [EMAIL_one]" },
		]);
		expect(parseRedactedSegments("keep [UNKNOWN_1] but parse [EMAIL_1]")).toEqual([
			{ kind: "text", text: "keep [UNKNOWN_1] but parse " },
			{ kind: "token", label: "Email", index: null, origin: "device", raw: "[EMAIL_1]" },
		]);
	});

	test("parses known server redaction categories", () => {
		expect(
			tokenSegments("[redacted email] [redacted phone] [redacted ssn] [redacted card] [redacted api key]"),
		).toEqual([
			{ kind: "token", label: "Email", index: null, origin: "server", raw: "[redacted email]" },
			{ kind: "token", label: "Phone", index: null, origin: "server", raw: "[redacted phone]" },
			{ kind: "token", label: "SSN", index: null, origin: "server", raw: "[redacted ssn]" },
			{ kind: "token", label: "Card", index: null, origin: "server", raw: "[redacted card]" },
			{ kind: "token", label: "API key", index: null, origin: "server", raw: "[redacted api key]" },
		]);
	});

	test("keeps unknown server redaction categories as plain text", () => {
		expect(parseRedactedSegments("value [redacted passport]")).toEqual([
			{ kind: "text", text: "value [redacted passport]" },
		]);
	});

	test("parses strict grant tokens", () => {
		expect(parseRedactedSegments(`grant [[pii:${emailId}]]`)).toEqual([
			{ kind: "text", text: "grant " },
			{ kind: "token", origin: "grant", grantId: emailId, raw: `[[pii:${emailId}]]` },
		]);
	});

	test("keeps malformed grant tokens as plain text", () => {
		expect(parseRedactedSegments(`bad [[pii:not-a-uuid]] [[PII:${emailId}]] [[pii:${emailId}x]]`)).toEqual([
			{ kind: "text", text: `bad [[pii:not-a-uuid]] [[PII:${emailId}]] [[pii:${emailId}x]]` },
		]);
	});

	test("preserves ordering across all token dialects", () => {
		expect(parseRedactedSegments(`A [EMAIL_1] B [redacted ssn] C [[pii:${phoneId}]] D`)).toEqual([
			{ kind: "text", text: "A " },
			{ kind: "token", label: "Email", index: null, origin: "device", raw: "[EMAIL_1]" },
			{ kind: "text", text: " B " },
			{ kind: "token", label: "SSN", index: null, origin: "server", raw: "[redacted ssn]" },
			{ kind: "text", text: " C " },
			{ kind: "token", origin: "grant", grantId: phoneId, raw: `[[pii:${phoneId}]]` },
			{ kind: "text", text: " D" },
		]);
	});
});

describe("redactedSegmentDisplay", () => {
	test("formats device and server placeholders", () => {
		expect(redactedSegmentDisplay(firstToken("[EMAIL_1] [EMAIL_2]"), reveals("ready"))).toEqual({
			text: "[Email 1]",
			tone: "placeholder",
		});
		expect(redactedSegmentDisplay(firstToken("[redacted api key]"), reveals("ready"))).toEqual({
			text: "[API key]",
			tone: "placeholder",
		});
	});

	test("renders grant loading and error states as shared info", () => {
		const state = reveals("loading", [[emailId, { category: "email", value: "tony@example.com", revoked: false }]]);
		expect(redactedSegmentDisplay(firstToken(`[[pii:${emailId}]]`), state)).toEqual({
			text: "[Shared info]",
			tone: "placeholder",
		});
	});

	test("renders active grant values inline", () => {
		const state = reveals("ready", [[emailId, { category: "email", value: "tony@example.com", revoked: false }]]);
		expect(redactedSegmentDisplay(firstToken(`[[pii:${emailId}]]`), state)).toEqual({
			text: "tony@example.com",
			tone: "value",
		});
	});

	test("renders active-null grants as shared info", () => {
		const state = reveals("ready", [[emailId, { category: "email", value: null, revoked: false }]]);
		expect(redactedSegmentDisplay(firstToken(`[[pii:${emailId}]]`), state)).toEqual({
			text: "[Shared info]",
			tone: "placeholder",
		});
	});

	test("renders revoked grants with friendly categories", () => {
		const state = reveals("ready", [
			[emailId, { category: "email", value: null, revoked: true }],
			[phoneId, { category: "credit_card", value: null, revoked: true }],
		]);

		expect(redactedSegmentDisplay(firstToken(`[[pii:${emailId}]]`), state)).toEqual({
			text: "[Email revoked]",
			tone: "placeholder",
		});
		expect(redactedSegmentDisplay(firstToken(`[[pii:${phoneId}]]`), state)).toEqual({
			text: "[Card revoked]",
			tone: "placeholder",
		});
	});

	test("renders ready unknown grants neutrally until confirmed missing", () => {
		expect(redactedSegmentDisplay(firstToken(`[[pii:${emailId}]]`), reveals("ready"))).toEqual({
			text: "[Shared info]",
			tone: "placeholder",
		});
		expect(redactedSegmentDisplay(firstToken(`[[pii:${emailId}]]`), reveals("ready", [], [emailId]))).toEqual({
			text: "[Revoked]",
			tone: "placeholder",
		});
	});
});

describe("reconcileReportedGrantIds", () => {
	test("resolves reported ids that are now present", () => {
		const result = reconcileReportedGrantIds(
			new Map([[emailId, 1]]),
			new Map([[emailId, { category: "email", value: "tony@example.com", revoked: false }]]),
			2,
		);

		expect(result.resolvedIds).toEqual(new Set([emailId]));
		expect(result.missingIds).toEqual(new Set());
	});

	test("does not resolve or mark missing reported ids that are present but pending", () => {
		const result = reconcileReportedGrantIds(
			new Map([[emailId, 1]]),
			new Map([[emailId, { category: "email", value: null, revoked: false }]]),
			2,
		);

		expect(result.resolvedIds).toEqual(new Set());
		expect(result.missingIds).toEqual(new Set());
	});

	test("resolves revoked reported ids", () => {
		const result = reconcileReportedGrantIds(
			new Map([[emailId, 1]]),
			new Map([[emailId, { category: "email", value: null, revoked: true }]]),
			2,
		);

		expect(result.resolvedIds).toEqual(new Set([emailId]));
		expect(result.missingIds).toEqual(new Set());
	});

	test("marks absent ids missing only when reported before the completed fetch", () => {
		const lateId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
		const futureId = "99999999-8888-7777-6666-555555555555";
		const result = reconcileReportedGrantIds(
			new Map([
				[emailId, 1],
				[phoneId, 2],
				[lateId, 3],
				[futureId, 4],
			]),
			new Map(),
			3,
		);

		expect(result.missingIds).toEqual(new Set([emailId, phoneId]));
		expect(result.resolvedIds).toEqual(new Set());
	});

	test("handles mixed resolved missing and pending reported ids", () => {
		const lateId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
		const result = reconcileReportedGrantIds(
			new Map([
				[emailId, 1],
				[phoneId, 1],
				[lateId, 2],
			]),
			new Map([[emailId, { category: "email", value: "tony@example.com", revoked: false }]]),
			2,
		);

		expect(result.resolvedIds).toEqual(new Set([emailId]));
		expect(result.missingIds).toEqual(new Set([phoneId]));
	});
});
