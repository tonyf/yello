import { Username } from "@yellobook/server/username";
import { expect, test } from "vitest";
import { generateUsername, usernameFromName } from "./generate-username";

test.each(["Li", "A B", "A", "É", "Alice Example", "a".repeat(50)])(
	"generates schema-valid suggestions from %s",
	(name) => {
		const initial = usernameFromName(name);
		expect(Username.safeParse(initial).success).toBe(true);
		const refreshed = generateUsername(name, initial);
		expect(Username.safeParse(refreshed).success).toBe(true);
		expect(refreshed).not.toBe(initial);
		expect(generateUsername(name, refreshed)).not.toBe(refreshed);
	},
);

test("short-name refresh replaces the default suffix instead of appending another", () => {
	expect(generateUsername("Li")).toMatch(/^li\d{2}$/);
	expect(generateUsername("A B")).toMatch(/^ab\d{2}$/);
});

test.each(["", "   ", "---", "李"])("leaves names without handle characters blank: %s", (name) => {
	expect(usernameFromName(name)).toBe("");
	expect(generateUsername(name)).toBe("");
});
