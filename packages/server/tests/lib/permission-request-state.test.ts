import { permissionRequestStatus } from "@server/features/data-sharing/request-state";
import { describe, expect, test } from "vitest";

describe("permission request timestamp state", () => {
	const future = new Date("2030-01-01T00:00:00.000Z");
	const past = new Date("2020-01-01T00:00:00.000Z");

	test("derives terminal decisions before expiry", () => {
		expect(permissionRequestStatus({ approvedAt: new Date(), deniedAt: null, expiresAt: past })).toBe("approved");
		expect(permissionRequestStatus({ approvedAt: null, deniedAt: new Date(), expiresAt: future })).toBe("denied");
	});

	test("derives pending and expired without a redundant status column", () => {
		expect(permissionRequestStatus({ approvedAt: null, deniedAt: null, expiresAt: future })).toBe("pending");
		expect(permissionRequestStatus({ approvedAt: null, deniedAt: null, expiresAt: past })).toBe("expired");
	});
});
