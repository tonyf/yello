import { describe, expect, test } from "bun:test";
import { decideGatewayStartSeq } from "./start-seq";

describe("decideGatewayStartSeq", () => {
	test("uses stored state first", () => {
		expect(decideGatewayStartSeq({ lastSeqNum: 41 }, 4, false)).toBe(42);
	});

	test("falls back to the server read cursor", () => {
		expect(decideGatewayStartSeq(null, 12, false)).toBe(13);
	});

	test("uses from-start only when no checkpoint exists", () => {
		expect(decideGatewayStartSeq(null, null, true)).toBe(0);
	});

	test("tails when no checkpoint exists and from-start is false", () => {
		expect(decideGatewayStartSeq(undefined, undefined, false)).toBe("tail");
	});
});
