import * as v from "valibot";

export const ListFriendRequestsQuery = v.object({
	organizationId: v.pipe(v.string(), v.nonEmpty("organizationId query parameter is required")),
	direction: v.optional(v.picklist(["incoming", "outgoing"]), "incoming"),
});
