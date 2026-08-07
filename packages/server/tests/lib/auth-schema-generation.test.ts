import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	assertAuthSchemaCurrent,
	reconcileAuthSchema,
	transformAuthSchema,
} from "../../scripts/auth-schema-generation";

const userReference = 'userId: text("user_id").references(() => user.id, { onDelete: "cascade" }),';
const legacyRelationsFixture = `export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  agentHosts: many(agentHost),
  agents: many(agent),
  agentCapabilityGrants: many(agentCapabilityGrant),
  approvalRequests: many(approvalRequest),
  teamMembers: many(teamMember),
  members: many(member),
  invitations: many(invitation),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const agentHostRelations = relations(agentHost, ({ one, many }) => ({
  user: one(user, {
    fields: [agentHost.userId],
    references: [user.id],
  }),
  agents: many(agent),
  approvalRequests: many(approvalRequest),
}));

export const agentRelations = relations(agent, ({ one, many }) => ({
  user: one(user, {
    fields: [agent.userId],
    references: [user.id],
  }),
  agentHost: one(agentHost, {
    fields: [agent.hostId],
    references: [agentHost.id],
  }),
  agentCapabilityGrants: many(agentCapabilityGrant),
  approvalRequests: many(approvalRequest),
}));

export const agentCapabilityGrantDeniedByRelations = relations(agentCapabilityGrant, ({ one }) => ({
  user: one(user, {
    fields: [agentCapabilityGrant.deniedBy],
    references: [user.id],
  }),
}));

export const agentCapabilityGrantGrantedByRelations = relations(agentCapabilityGrant, ({ one }) => ({
  user: one(user, {
    fields: [agentCapabilityGrant.grantedBy],
    references: [user.id],
  }),
}));

export const agentCapabilityGrantRelations = relations(agentCapabilityGrant, ({ one }) => ({
  agent: one(agent, {
    fields: [agentCapabilityGrant.agentId],
    references: [agent.id],
  }),
}));

export const approvalRequestRelations = relations(approvalRequest, ({ one }) => ({
  agent: one(agent, {
    fields: [approvalRequest.agentId],
    references: [agent.id],
  }),
  agentHost: one(agentHost, {
    fields: [approvalRequest.hostId],
    references: [agentHost.id],
  }),
  user: one(user, {
    fields: [approvalRequest.userId],
    references: [user.id],
  }),
}));

export const organizationRelations = relations(organization, ({ many }) => ({
  teams: many(team),
  members: many(member),
  invitations: many(invitation),
}));

export const teamRelations = relations(team, ({ one, many }) => ({
  organization: one(organization, {
    fields: [team.organizationId],
    references: [organization.id],
  }),
  teamMembers: many(teamMember),
}));

export const teamMemberRelations = relations(teamMember, ({ one }) => ({
  team: one(team, {
    fields: [teamMember.teamId],
    references: [team.id],
  }),
  user: one(user, {
    fields: [teamMember.userId],
    references: [user.id],
  }),
}));

export const memberRelations = relations(member, ({ one }) => ({
  organization: one(organization, {
    fields: [member.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [member.userId],
    references: [user.id],
  }),
}));

export const invitationRelations = relations(invitation, ({ one }) => ({
  organization: one(organization, {
    fields: [invitation.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [invitation.inviterId],
    references: [user.id],
  }),
}));`;
const temporaryDirectories: string[] = [];

function rawFixture() {
	return `import { relations } from "drizzle-orm";
export const user = pgTable("user", {
  image: text("image"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at")
    .$onUpdate(() => new Date())
    .notNull(),
  role: text("role"),
});
export const session = pgTable(
  "session",
  {
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => new Date())
      .notNull(),
    ipAddress: text("ip_address"),
  },
);
export const account = pgTable(
  "account",
  {
    password: text("password"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => new Date())
      .notNull(),
  },
);
export const verification = pgTable(
  "verification",
  {
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => new Date())
      .notNull(),
  },
);
export const team = pgTable(
  "team",
  {
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").$onUpdate(() => new Date()),
  },
);
export const invitation = pgTable(
  "invitation",
  {
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").notNull(),
    inviterId: text("inviter_id")
  },
);
export const agentHost = pgTable(
  "agent_host",
  {
    ${userReference}
    defaultCapabilities: text("default_capabilities"),
  },
);
export const agent = pgTable(
  "agent",
  {
    ${userReference}
    hostId: text("host_id"),
  },
);
export const agentCapabilityGrant = pgTable(
  "agent_capability_grant",
  {
    deniedBy: text("denied_by").references(() => user.id, {
      onDelete: "cascade",
    }),
    grantedBy: text("granted_by").references(() => user.id, {
      onDelete: "cascade",
    }),
  },
);
export const approvalRequest = pgTable(
  "approval_request",
  {
    ${userReference}
    capabilities: text("capabilities"),
  },
);
export const deviceCode = pgTable("device_code", {
  id: text("id").primaryKey(),
  deviceCode: text("device_code").notNull(),
  userCode: text("user_code").notNull(),
  userId: text("user_id"),
  expiresAt: timestamp("expires_at").notNull(),
  status: text("status").notNull(),
  lastPolledAt: timestamp("last_polled_at"),
  pollingInterval: integer("polling_interval"),
  clientId: text("client_id"),
  scope: text("scope"),
});
${legacyRelationsFixture}
`;
}

function insertBeforeLegacyRelations(source: string, addition: string): string {
	return source.replace(legacyRelationsFixture, `${addition}\n${legacyRelationsFixture}`);
}

async function makeTemporaryDirectory() {
	const directory = await mkdtemp(resolve(tmpdir(), "auth-schema-generation-test-"));
	temporaryDirectories.push(directory);
	return directory;
}

afterEach(async () => {
	await Promise.all(
		temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

describe("transformAuthSchema", () => {
	it("reproduces every Yello lifecycle FK and device-code index repair", () => {
		const transformed = transformAuthSchema(rawFixture());

		expect(transformed).toMatch(/^\/\/ Generated by scripts\/generate-auth-schema\.ts\./);
		expect(transformed.match(/onDelete: "set null"/g)).toHaveLength(5);
		expect(transformed.match(/\.defaultNow\(\)/g)).toHaveLength(7);
		expect(transformed.match(/\/\* @__PURE__ \*\/ new Date\(\)/g)).toHaveLength(5);
		expect(transformed).toContain('userId: text("user_id").references(() => user.id, { onDelete: "cascade" })');
		expect(transformed).toContain('index("deviceCode_deviceCode_idx").on(table.deviceCode)');
		expect(transformed).toContain('index("deviceCode_userCode_idx").on(table.userCode)');
		expect(transformed).toContain('index("deviceCode_userId_idx").on(table.userId)');
		expect(transformed).toContain('index("deviceCode_status_idx").on(table.status)');
		expect(transformed).not.toContain(legacyRelationsFixture);
		expect(transformed).not.toContain('import { relations } from "drizzle-orm"');
		expect(transformed).not.toContain("Relations = relations(");
	});

	it("fails closed when the legacy relation section is missing", () => {
		expect(() => transformAuthSchema(rawFixture().replace(legacyRelationsFixture, ""))).toThrow(
			"legacy relation section occurred 0 times; expected exactly 1",
		);
	});

	it("fails closed when the legacy relation section is malformed", () => {
		expect(() =>
			transformAuthSchema(rawFixture().replace("sessions: many(session)", "sessions: many(account)")),
		).toThrow("legacy relation section was malformed");
	});

	it("fails closed instead of deleting unexpected code after the legacy relation section", () => {
		expect(() => transformAuthSchema(`${rawFixture()}export const unexpected = true;\n`)).toThrow(
			"legacy relation section was malformed or followed by unexpected code",
		);
	});

	it("fails closed when a required anchor is missing", () => {
		expect(() => transformAuthSchema(rawFixture().replace(userReference, "missing"))).toThrow(
			"Agent Auth nullable host user reference anchor occurred 0 times in agent_host; expected 1",
		);
	});

	it("fails closed when a required anchor is duplicated inside its intended table", () => {
		const duplicatedHostReference = rawFixture().replace(
			`${userReference}\n    defaultCapabilities`,
			`${userReference}\n    ${userReference}\n    defaultCapabilities`,
		);
		expect(() => transformAuthSchema(duplicatedHostReference)).toThrow(
			"Agent Auth nullable host user reference anchor occurred 2 times in agent_host; expected 1",
		);
	});

	it("does not rewrite an identical user reference in an unrelated table", () => {
		const unrelatedReference = `export const auditLog = pgTable("audit_log", {\n  ${userReference}\n});\n`;
		const transformed = transformAuthSchema(insertBeforeLegacyRelations(rawFixture(), unrelatedReference));

		expect(transformed).toContain(unrelatedReference.trim());
	});

	it("rejects an intended user reference moved to an unrelated table", () => {
		const missingHostReference = rawFixture().replace(userReference, 'userId: text("user_id"),');
		const adversarialReference = `export const auditLog = pgTable("audit_log", {\n  ${userReference}\n});\n`;

		expect(() =>
			transformAuthSchema(insertBeforeLegacyRelations(missingHostReference, adversarialReference)),
		).toThrow("Agent Auth nullable host user reference anchor occurred 0 times in agent_host; expected 1");
	});

	it("rejects a user timestamp repair moved to an unrelated table", () => {
		const userTimestampAnchor = `image: text("image"),
  createdAt: timestamp("created_at").notNull(),
  updatedAt: timestamp("updated_at")
    .$onUpdate(() => new Date())
    .notNull(),
  role: text("role"),`;
		const missingUserTimestamp = rawFixture().replace(userTimestampAnchor, 'image: text("image"),');
		const adversarialTimestamp = `export const auditLog = pgTable("audit_log", {\n  ${userTimestampAnchor}\n});\n`;

		expect(() =>
			transformAuthSchema(insertBeforeLegacyRelations(missingUserTimestamp, adversarialTimestamp)),
		).toThrow("user timestamp defaults anchor occurred 0 times in user; expected 1");
	});
});

describe("reconcileAuthSchema", () => {
	it("writes idempotently through an injected generator runner and checks without mutation", async () => {
		const directory = await makeTemporaryDirectory();
		const targetPath = resolve(directory, "checked-in.ts");
		await writeFile(targetPath, "old");
		let generatorCalls = 0;
		const runGenerator = async (outputPath: string) => {
			generatorCalls += 1;
			await writeFile(outputPath, rawFixture());
		};
		const formatSchema = async () => {};

		expect(
			await reconcileAuthSchema({
				targetPath,
				temporaryDirectory: directory,
				check: false,
				runGenerator,
				formatSchema,
			}),
		).toBe("written");
		const canonical = await readFile(targetPath, "utf8");
		expect(
			await reconcileAuthSchema({
				targetPath,
				temporaryDirectory: directory,
				check: false,
				runGenerator,
				formatSchema,
			}),
		).toBe("written");
		expect(await readFile(targetPath, "utf8")).toBe(canonical);
		expect(
			await reconcileAuthSchema({
				targetPath,
				temporaryDirectory: directory,
				check: true,
				runGenerator,
				formatSchema,
			}),
		).toBe("checked");
		expect(await readFile(targetPath, "utf8")).toBe(canonical);
		expect(generatorCalls).toBe(3);
	});

	it("fails check mode without rewriting an altered target", async () => {
		const directory = await makeTemporaryDirectory();
		const targetPath = resolve(directory, "checked-in.ts");
		await writeFile(targetPath, "altered");

		await expect(
			reconcileAuthSchema({
				targetPath,
				temporaryDirectory: directory,
				check: true,
				runGenerator: async (outputPath) => writeFile(outputPath, rawFixture()),
				formatSchema: async () => {},
			}),
		).rejects.toThrow("Auth schema is out of date");
		expect(await readFile(targetPath, "utf8")).toBe("altered");
	});
});

describe("assertAuthSchemaCurrent", () => {
	it("accepts byte-identical output", () => {
		expect(() => assertAuthSchemaCurrent("canonical", "canonical")).not.toThrow();
	});
});
