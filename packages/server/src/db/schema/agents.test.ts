import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { agentAuth, agentHost, agentProfile, approvalRequest } from "./auth";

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

	it("stores cryptographic host identifiers as text across foreign keys", () => {
		expect(agentHost.id.getSQLType()).toBe("text");
		expect(agentAuth.hostId.getSQLType()).toBe("text");
		expect(approvalRequest.hostId.getSQLType()).toBe("text");

		const agentHostForeignKey = getTableConfig(agentAuth).foreignKeys.find((foreignKey) =>
			foreignKey.reference().columns.includes(agentAuth.hostId),
		);

		const approvalHostForeignKey = getTableConfig(approvalRequest).foreignKeys.find((foreignKey) =>
			foreignKey.reference().columns.includes(approvalRequest.hostId),
		);

		expect(agentHostForeignKey?.reference().foreignColumns).toContain(agentHost.id);
		expect(agentHostForeignKey?.onDelete).toBe("cascade");
		expect(agentHostForeignKey?.onUpdate).toBe("cascade");
		expect(approvalHostForeignKey?.reference().foreignColumns).toContain(agentHost.id);
		expect(approvalHostForeignKey?.onDelete).toBe("cascade");
		expect(approvalHostForeignKey?.onUpdate).toBe("cascade");
	});
});
