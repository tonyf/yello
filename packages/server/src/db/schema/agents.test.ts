import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { agentProfile, approvalRequest } from "./auth";

describe("agent profile schema invariants", () => {
	it("keeps runtime binding nullable, unique, and owner-required", () => {
		expect(agentProfile.userId.notNull).toBe(true);
		expect(agentProfile.agentAuthId.notNull).toBe(false);
		expect(agentProfile.agentAuthId.isUnique).toBe(true);

		const bindingForeignKey = getTableConfig(agentProfile).foreignKeys.find((foreignKey) =>
			foreignKey.reference().columns.includes(agentProfile.agentAuthId),
		);
		expect(bindingForeignKey?.onDelete).toBe("set null");
	});

	it("does not couple approval requests to application profiles", () => {
		expect(approvalRequest).not.toHaveProperty("agentProfileId");
	});
});
