import { contactRequestDashboardPath } from "@server/features/notification-links";
import { describe, expect, test } from "vitest";

describe("contact request notification links", () => {
	test("routes outbound approval mail to the actionable tab", () => {
		expect(contactRequestDashboardPath("send-approval")).toBe("/dashboard/requests?tab=outgoing");
		expect(contactRequestDashboardPath("incoming")).toBe("/dashboard/requests");
	});
});
