import * as v from "valibot";

export const AgentRuntimesQuery = v.object({
	agentUserId: v.optional(v.pipe(v.string(), v.nonEmpty("agentUserId is required"))),
	status: v.optional(v.literal("pending")),
});

export const AgentRuntimeRegisterBody = v.object({
	name: v.pipe(v.string(), v.nonEmpty("name is required")),
	capabilities: v.optional(v.array(v.string())),
	reason: v.optional(v.string()),
	host_name: v.optional(v.string()),
	login_hint: v.optional(v.string()),
	binding_message: v.optional(v.string()),
});

export const ApproveAgentRuntimeBody = v.object({
	authAgentId: v.pipe(v.string(), v.nonEmpty("authAgentId is required")),
	userCode: v.pipe(v.string(), v.nonEmpty("userCode is required")),
	yelloAgentUserId: v.pipe(v.string(), v.nonEmpty("yelloAgentUserId is required")),
	capabilities: v.array(v.string()),
});

export const DenyAgentRuntimeBody = v.object({
	authAgentId: v.pipe(v.string(), v.nonEmpty("authAgentId is required")),
	userCode: v.pipe(v.string(), v.nonEmpty("userCode is required")),
	yelloAgentUserId: v.optional(v.string()),
	reason: v.optional(v.string()),
});

export const RuntimeLinkParam = v.object({
	runtimeLinkId: v.pipe(v.string(), v.nonEmpty("runtimeLinkId is required")),
});

export const RuntimeRegisterResponse = v.record(v.string(), v.unknown());

export const CurrentRuntimeResponse = v.looseObject({
	runtimeLinkId: v.string(),
	authAgentId: v.string(),
	authHostId: v.string(),
	yelloAgentUserId: v.string(),
	owner: v.record(v.string(), v.unknown()),
	ownerHandle: v.nullable(v.string()),
	grantedCapabilities: v.array(v.string()),
});

export const AgentRuntimesResponse = v.object({
	data: v.array(v.unknown()),
});

export const RuntimeApprovalResponse = v.looseObject({
	status: v.optional(v.string()),
	runtimeLinkId: v.optional(v.string()),
	recovered: v.optional(v.boolean()),
});

export const RuntimeDenialResponse = v.record(v.string(), v.unknown());

export const RuntimeRevocationResponse = v.object({
	revoked: v.boolean(),
});
