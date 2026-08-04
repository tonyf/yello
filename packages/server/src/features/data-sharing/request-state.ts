type RequestStateRow = {
	approvedAt: Date | null;
	deniedAt: Date | null;
	expiresAt: Date | null;
};

export type PermissionRequestStatus = "pending" | "approved" | "denied" | "expired";

export function permissionRequestStatus(row: RequestStateRow, now = new Date()): PermissionRequestStatus {
	if (row.approvedAt) return "approved";
	if (row.deniedAt) return "denied";
	if (row.expiresAt && row.expiresAt <= now) return "expired";
	return "pending";
}
