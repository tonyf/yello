export function shouldFetchNextConnectionPage({
	requestedPersonId,
	hasSelectedConnection,
	search,
	hasNextPage,
	isFetchingNextPage,
	isFetchNextPageError,
}: {
	requestedPersonId: string | undefined;
	hasSelectedConnection: boolean;
	search: string;
	hasNextPage: boolean;
	isFetchingNextPage: boolean;
	isFetchNextPageError: boolean;
}) {
	return (
		!!requestedPersonId &&
		!search.trim() &&
		!hasSelectedConnection &&
		hasNextPage &&
		!isFetchingNextPage &&
		!isFetchNextPageError
	);
}
