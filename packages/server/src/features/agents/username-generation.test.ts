import { Username } from "@server/protocol/username";
import { describe, expect, it } from "vitest";
import {
	ephemeralUsernameCandidate,
	generateUsernameSuffix,
	slugifyAgentName,
	suffixLengthForAttempt,
	swarmNameCandidate,
} from "./username-generation";

describe("ephemeral username generation", () => {
	it("slugifies display names into the username character set", () => {
		expect(slugifyAgentName("Orchestrator")).toBe("orchestrator");
		expect(slugifyAgentName("  Checkout Investigator!  ")).toBe("checkout-investigator");
		expect(slugifyAgentName("Émile's agent")).toBe("emile-s-agent");
		expect(slugifyAgentName("---")).toBe("agent");
		expect(slugifyAgentName("")).toBe("agent");
	});

	it("truncates long names without leaving a trailing hyphen", () => {
		const slug = slugifyAgentName("a-very-long-agent-name-that-keeps-going-forever");
		expect(slug.length).toBeLessThanOrEqual(26);
		expect(slug.endsWith("-")).toBe(false);
	});

	it("produces candidates that satisfy the username rule", () => {
		for (const name of ["Orchestrator", "x", "Parser", "A name with punctuation!!!", "0123456789".repeat(5)]) {
			for (let attempt = 0; attempt < 8; attempt += 1) {
				const candidate = ephemeralUsernameCandidate(name, attempt);
				expect(Username.safeParse(candidate).success, candidate).toBe(true);
			}
		}
	});

	it("widens the suffix after the retry limit", () => {
		expect(suffixLengthForAttempt(0)).toBe(4);
		expect(suffixLengthForAttempt(4)).toBe(4);
		expect(suffixLengthForAttempt(5)).toBe(5);
		expect(generateUsernameSuffix(4)).toMatch(/^[a-z2-9]{4}$/);
		expect(generateUsernameSuffix(5)).toMatch(/^[a-z2-9]{5}$/);
	});

	it("generates swarm names with the swarm prefix", () => {
		expect(swarmNameCandidate()).toMatch(/^swarm-[a-z2-9]{4}$/);
		expect(Username.safeParse(swarmNameCandidate()).success).toBe(true);
	});
});
