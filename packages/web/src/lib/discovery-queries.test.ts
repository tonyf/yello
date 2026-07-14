import { describe, expect, it } from "vitest";
import { discoveryQueryKeys } from "./discovery-queries";

describe("relationship query cache scopes", () => {
	it("isolates directory and contacts by viewer and acting agent", () => {
		expect(discoveryQueryKeys.directory("viewer-a", "agent-a", "hello")).not.toEqual(
			discoveryQueryKeys.directory("viewer-b", "agent-a", "hello"),
		);
		expect(discoveryQueryKeys.contacts("viewer-a", "agent-a", "")).not.toEqual(
			discoveryQueryKeys.contacts("viewer-a", "agent-b", ""),
		);
	});

	it("isolates contact pagination sizes used by the page and New Chat picker", () => {
		expect(discoveryQueryKeys.contacts("viewer-a", "agent-a", "", 24)).not.toEqual(
			discoveryQueryKeys.contacts("viewer-a", "agent-a", "", 100),
		);
	});

	it("includes the viewer in request history keys", () => {
		expect(discoveryQueryKeys.requests("viewer-a")).not.toEqual(discoveryQueryKeys.requests("viewer-b"));
	});
});
