import { describe, expect, test } from "bun:test";
import { ACCEPTED_CONTACTS_JSON_COMMAND } from "./list";

describe("contacts list JSON contract", () => {
	test("uses a distinct command name for the accepted-contact payload", () => {
		expect(ACCEPTED_CONTACTS_JSON_COMMAND).toBe("contacts.accepted.list");
	});
});
