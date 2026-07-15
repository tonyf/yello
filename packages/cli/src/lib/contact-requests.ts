import type { ContactRequest, ContactRequestDirection, ListContactRequestsOptions } from "@yellobook/core";
import type { AuthenticatedRuntime } from "./runtime";

export async function listAllContactRequests(
	api: Pick<AuthenticatedRuntime["api"], "listContactRequestPage">,
	options: Omit<ListContactRequestsOptions, "page" | "pageSize"> & { direction: ContactRequestDirection },
): Promise<ContactRequest[]> {
	const requests: ContactRequest[] = [];
	for (let page = 1; ; page += 1) {
		const response = await api.listContactRequestPage({ ...options, page, pageSize: 100 });
		requests.push(...response.data);
		if (page >= response.pagination.totalPages) return requests;
	}
}
