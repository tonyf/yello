import { describe, expect, it } from "vitest";
import { loadLegalDocument } from "./legal-page";

describe("public legal documents", () => {
	it("reads the versioned document from the server API", async () => {
		let requested: RequestInfo | URL | undefined;
		const request: typeof fetch = async (input) => {
			requested = input;
			return Response.json({ markdown: "# Terms", published: true, version: "2026-09-21.1" });
		};

		await expect(loadLegalDocument("terms", request)).resolves.toEqual({
			markdown: "# Terms",
			published: true,
			version: "2026-09-21.1",
		});
		expect(requested).toBe("/api/legal/documents/terms");
	});

	it("rejects an invalid document response", async () => {
		const request: typeof fetch = async () => Response.json({ markdown: null, published: true });
		await expect(loadLegalDocument("privacy", request)).rejects.toThrow("The document could not be loaded.");
	});
});
