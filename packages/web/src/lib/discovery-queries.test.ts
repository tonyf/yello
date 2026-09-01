import { describe, expect, it } from "vitest";
import { queryKeys } from "./queries";

describe("relationship query cache scopes", () => {
	it("isolates connection results by viewer", () => {
		expect(queryKeys.connections.list("viewer-a", "hello")).not.toEqual(
			queryKeys.connections.list("viewer-b", "hello"),
		);
	});

	it("isolates connection pagination sizes", () => {
		expect(queryKeys.connections.list("viewer-a", "", 24)).not.toEqual(
			queryKeys.connections.list("viewer-a", "", 100),
		);
	});

	it("includes the viewer in request history keys", () => {
		expect(queryKeys.connectionRequests.list("incoming", "viewer-a")).not.toEqual(
			queryKeys.connectionRequests.list("incoming", "viewer-b"),
		);
	});
});
