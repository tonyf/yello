import { describe, expect, test } from "vitest";
import { shouldFetchNextConnectionPage } from "./connection-deep-link";

const unresolvedDeepLink = {
	requestedPersonId: "person-on-a-later-page",
	hasSelectedConnection: false,
	search: "",
	hasNextPage: true,
	isFetchingNextPage: false,
	isFetchNextPageError: false,
};

describe("connection deep-link pagination", () => {
	test("fetches another page for an unresolved unfiltered deep link", () => {
		expect(shouldFetchNextConnectionPage(unresolvedDeepLink)).toBe(true);
	});

	test("does not automatically paginate when search filters out the selected person", () => {
		expect(shouldFetchNextConnectionPage({ ...unresolvedDeepLink, search: "alice" })).toBe(false);
	});
});
