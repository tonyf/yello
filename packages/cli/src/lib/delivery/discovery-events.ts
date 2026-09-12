import { DiscoveryEvent } from "@yellobook/server/chat-discovery";
import { advisoryEvents } from "@/lib/advisory-events";

export function discoveryEvents(response: Response, signal: AbortSignal) {
	return advisoryEvents(response, signal, (data) => DiscoveryEvent.parse(data));
}
