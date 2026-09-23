import { describe, expect, it } from "vitest";
import { MARKETING_SHELL_PATHS, shellForPath } from "./shell";

describe("frontend shell split", () => {
	it.each([...MARKETING_SHELL_PATHS])("serves the marketing shell for %s", (path) => {
		expect(shellForPath(path)).toBe("marketing");
	});

	it.each(["/dashboard", "/auth/sign-in", "/legal/accept", "/legal/other", "/about", "/u/someone"])(
		"serves the app shell for %s",
		(path) => {
			expect(shellForPath(path)).toBe("app");
		},
	);

	it("treats trailing slashes like Hono strict:false does", () => {
		expect(shellForPath("/legal/terms/")).toBe("marketing");
		expect(shellForPath("/dashboard/")).toBe("app");
	});
});
