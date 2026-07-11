import { createAccessControl } from "better-auth/plugins";

const statements = {
	organization: ["update", "delete"],
	member: ["create", "update", "delete"],
	invitation: ["create", "cancel"],
	team: ["create", "update", "delete"],
	ac: ["create", "read", "update", "delete"],
	apiKey: ["create", "read", "update", "delete"],
} as const;

export const organizationAccessControl = createAccessControl(statements);

export function canUserCreateOrganization(user: { id: string; role?: string | null }) {
	return user.role !== "agent";
}

export const organizationRoles = {
	owner: organizationAccessControl.newRole({
		organization: ["update", "delete"],
		member: ["create", "update", "delete"],
		invitation: ["create", "cancel"],
		team: ["create", "update", "delete"],
		ac: ["create", "read", "update", "delete"],
		apiKey: ["create", "read", "update", "delete"],
	}),
	admin: organizationAccessControl.newRole({
		organization: ["update"],
		member: ["create", "update", "delete"],
		invitation: ["create", "cancel"],
		team: ["create", "update", "delete"],
		ac: ["create", "read", "update", "delete"],
		apiKey: ["create", "read", "update", "delete"],
	}),
	member: organizationAccessControl.newRole({
		organization: [],
		member: [],
		invitation: [],
		team: [],
		ac: ["read"],
		apiKey: [],
	}),
	// Agent identities receive no organization permissions. Application
	// authorization comes from agent_ownership, never this role.
	agent: organizationAccessControl.newRole({
		organization: [],
		member: [],
		invitation: [],
		team: [],
		ac: [],
		apiKey: [],
	}),
};
