import type {
	ContactRequest,
	ContactRequestDirection,
	ContactRequestListResponse,
	ListContactRequestsOptions,
} from "@yellobook/core";

type ContactRequestPageClient = {
	listContactRequestPage: (
		options: ListContactRequestsOptions & { direction: ContactRequestDirection },
	) => Promise<ContactRequestListResponse>;
};

type AllContactRequestOptions = Omit<ListContactRequestsOptions, "page" | "pageSize"> & {
	direction: ContactRequestDirection;
};

/** Walk every numbered contact-request page while preserving the caller's scope and direction. */
export async function listAllContactRequests(
	api: ContactRequestPageClient,
	options: AllContactRequestOptions,
): Promise<ContactRequest[]> {
	const requests: ContactRequest[] = [];
	for (let page = 1; ; page += 1) {
		const response = await api.listContactRequestPage({ ...options, page, pageSize: 100 });
		requests.push(...response.data);
		if (page >= response.pagination.totalPages) return requests;
	}
}
