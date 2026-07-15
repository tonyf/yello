import { describe, expect, test } from "vitest";
import { mergeRedactionCategories } from "./contact-policy-editor";

describe("contact policy redaction editor", () => {
	test("preserves ask and deny modes that the checkbox UI cannot represent", () => {
		const modes = mergeRedactionCategories(["phone"], {
			email: "ask",
			phone: "allow",
			secret: "deny",
			url: "redact",
		});

		expect(modes.email).toBe("ask");
		expect(modes.secret).toBe("deny");
		expect(modes.phone).toBe("redact");
		expect(modes.url).toBe("allow");
	});
});
