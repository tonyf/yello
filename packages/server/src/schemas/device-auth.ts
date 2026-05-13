import * as v from "valibot";

export const DeviceAuthOptionsQuery = v.object({
	userCode: v.pipe(v.string(), v.nonEmpty("userCode is required")),
});

export const ApproveDeviceAuthBody = v.object({
	userCode: v.pipe(v.string(), v.nonEmpty("userCode is required")),
	scope: v.variant("type", [
		v.object({
			type: v.literal("user"),
		}),
		v.object({
			type: v.literal("agent"),
			userId: v.pipe(v.string(), v.nonEmpty("userId is required")),
		}),
	]),
});

export const DenyDeviceAuthBody = v.object({
	userCode: v.pipe(v.string(), v.nonEmpty("userCode is required")),
});
