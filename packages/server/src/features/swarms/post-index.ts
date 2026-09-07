import { compareSeqNum } from "@server/protocol/streams";
import type { PostEntry } from "./replica";

/** Rebuilt once after import or restore; normal replay appends to the affected parent only. */
export function indexPosts(posts: Iterable<PostEntry>) {
	const index = new Map<string | null, PostEntry[]>();
	for (const entry of posts) {
		const siblings = index.get(entry.post.parentId) ?? [];
		siblings.push(entry);
		index.set(entry.post.parentId, siblings);
	}
	for (const siblings of index.values())
		siblings.sort((a, b) => compareSeqNum(a.seqNum, b.seqNum) || a.index - b.index);
	return index;
}
