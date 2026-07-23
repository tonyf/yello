import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { eq } from "drizzle-orm";

export function cleanUserCode(userCode: string) {
	return userCode.trim().replace(/-/g, "").toUpperCase();
}

export async function getPendingDeviceCode(userCode: string) {
	const [deviceCode] = await db
		.select({
			id: schema.deviceCode.id,
			userCode: schema.deviceCode.userCode,
			status: schema.deviceCode.status,
			expiresAt: schema.deviceCode.expiresAt,
			clientId: schema.deviceCode.clientId,
			scope: schema.deviceCode.scope,
		})
		.from(schema.deviceCode)
		.where(eq(schema.deviceCode.userCode, cleanUserCode(userCode)))
		.limit(1);

	if (!deviceCode) return { error: "Invalid device code", status: 404 as const };
	if (deviceCode.expiresAt < new Date()) return { error: "Device code expired", status: 400 as const };
	if (deviceCode.status !== "pending")
		return { error: "Device code has already been processed", status: 400 as const };
	return { deviceCode };
}
