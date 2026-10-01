/** Encapsulate the signed provider query before the router's JSON search normalization. */
export function preserveMcpOAuthQuery({ url }: { url: URL }) {
	if (!["/mcp/login", "/mcp/authorize"].includes(url.pathname) || !url.search) return url;
	const search = new URLSearchParams(url.search);

	if (search.size === 1 && search.has("oauth_query")) return url;

	url.search = new URLSearchParams({ oauth_query: url.search.slice(1) }).toString();

	return url;
}

export function readMcpOAuthQuery(search: string) {
	return new URLSearchParams(search).get("oauth_query") ?? "";
}

export function mcpOwnerReturnTo(query: string) {
	return `/mcp/authorize?${new URLSearchParams({ oauth_query: query })}`;
}
