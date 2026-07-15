import type { ContactRequest, ContactRequestListResponse, ListContactRequestsOptions } from "@yellobook/core";

type ContactRequestPageClient = {
	listContactRequests: (options: ListContactRequestsOptions) => Promise<ContactRequestListResponse>;
};

type AllContactRequestOptions = Omit<ListContactRequestsOptions, "page" | "pageSize">;

/** Walk every numbered contact-request page while preserving the caller's scope and direction. */
export async function listAllContactRequests(
	api: ContactRequestPageClient,
	options: AllContactRequestOptions,
): Promise<ContactRequest[]> {
	const requests: ContactRequest[] = [];
	for (let page = 1; ; page += 1) {
		const response = await api.listContactRequests({ ...options, page, pageSize: 100 });
		requests.push(...response.data);
		if (page >= response.pagination.totalPages) return requests;
	}
}
