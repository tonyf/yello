import { describe, expect, it } from "vitest";
import { allocateUsername, randomSuffix, slugify } from "./usernames";

const SUFFIX = /^[a-hj-km-np-z2-9]+$/;

function databaseWithTaken(taken: (candidate: string) => boolean, seen: string[]) {
	return {
		query: {
			agentProfile: {
				findFirst: async ({ where }: { where: { username: { eq: string } } }) => {
					seen.push(where.username.eq);
					return taken(where.username.eq) ? { id: "taken" } : null;
				},
			},
		},
	} as never;
}

describe("generated usernames", () => {
	it("slugifies display names into the username character set", () => {
		expect(slugify("Checkout Investigator")).toBe("checkout-investigator");
		expect(slugify("  Émile!! ")).toBe("emile");
		expect(slugify("***")).toBe("agent");
		expect(slugify("a".repeat(40))).toHaveLength(26);
	});

	it("draws suffixes from the unambiguous alphabet", () => {
		expect(randomSuffix()).toHaveLength(4);
		expect(randomSuffix(5)).toMatch(SUFFIX);
	});

	it("retries collisions and widens the suffix after five attempts", async () => {
		const seen: string[] = [];
		const username = await allocateUsername(
			databaseWithTaken(() => seen.length <= 6, seen),
			"user-1",
			"Parser",
		);

		expect(seen).toHaveLength(7);
		expect(seen.slice(0, 5).every((candidate) => /^parser-[a-z2-9]{4}$/.test(candidate))).toBe(true);
		expect(username).toMatch(/^parser-[a-z2-9]{5}$/);
	});

	it("gives up when every candidate is taken", async () => {
		const seen: string[] = [];
		await expect(
			allocateUsername(
				databaseWithTaken(() => true, seen),
				"user-1",
				"Parser",
			),
		).rejects.toThrow("Unable to allocate a unique agent username");
		expect(seen).toHaveLength(8);
	});
});
