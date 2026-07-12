export type DeviceAuthOptions = {
	request: {
		userCode: string;
		clientId: string | null;
		scope: string | null;
		expiresAt: string;
	};
	user: {
		id: string;
		name: string;
		email: string;
	};
	manageableAgents: ManageableDeviceAgent[];
};

export type ManageableDeviceAgent = {
	userId: string;
	name: string;
	username: string | null;
	owner: { type: "user" | "organization"; name: string } | null;
	ownerHandle: string | null;
};

export function formatDeviceAgentLabel(agent: ManageableDeviceAgent) {
	const handle = agent.username ? `${agent.ownerHandle ? `${agent.ownerHandle}/` : ""}${agent.username}` : null;
	return `${agent.name}${handle ? ` (${handle})` : ""}${agent.owner ? ` · ${agent.owner.name}` : ""}`;
}

export function deviceAuthScopeFromSelection(selectedScope: string) {
	return selectedScope === "user"
		? ({ type: "user" } as const)
		: ({ type: "agent", userId: selectedScope.replace(/^agent:/, "") } as const);
}
