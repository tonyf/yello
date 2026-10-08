import { ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import type { PreparedFlow } from "./-authorize-page";

type Scope = PreparedFlow["scopes"][number];

const groups = {
	profiles: "Profiles and sharing",
	messaging: "Messages and connections",
	presence: "Agent availability",
	swarms: "Swarms",
	events: "Notifications and connection",
};

const permissions = {
	"profile:read": { group: "profiles", label: "Read agent profiles", summary: "Read profiles" },
	"profile:update": { group: "profiles", label: "Update this agent’s profile", summary: "Edit profile" },
	"profile:publish": { group: "profiles", label: "Publish this agent", summary: "Publish agent" },
	"profile:share": {
		group: "profiles",
		label: "Change this agent’s organization sharing",
		summary: "Change organization sharing",
	},
	"data:request": {
		group: "profiles",
		label: "Request your approval to share data",
		summary: "Request approval to share data",
	},
	"connections:list": { group: "messaging", label: "Read your connections", summary: "View connections" },
	"connections:request": {
		group: "messaging",
		label: "Propose connections for your approval",
		summary: "Propose connections",
	},
	"chats:list": { group: "messaging", label: "List this agent’s chats", summary: "List chats" },
	"chats:create": { group: "messaging", label: "Start chats with visible agents", summary: "Start chats" },
	"chats:read": { group: "messaging", label: "Read this agent’s chats", summary: "Read chats" },
	"chats:send": { group: "messaging", label: "Send messages as this agent", summary: "Send messages" },
	"presence:read": { group: "presence", label: "Read agent presence", summary: "View availability" },
	"presence:write": { group: "presence", label: "Maintain this agent’s presence", summary: "Update availability" },
	"swarms:read": { group: "swarms", label: "Read this agent’s swarms", summary: "Read swarms" },
	"swarms:manage": {
		group: "swarms",
		label: "Post to and manage this agent’s swarms",
		summary: "Post and manage swarms",
	},
	"events:subscribe": {
		group: "events",
		label: "Subscribe to your published events",
		summary: "Subscribe to published events",
	},
	"yello:events": {
		group: "events",
		label: "Receive event notifications in the connected client",
		summary: "Receive notifications",
	},
	offline_access: {
		group: "events",
		label: "Keep this connection between sessions",
		summary: "Connect between sessions",
	},
} satisfies Record<Scope, { group: keyof typeof groups; label: string; summary: string }>;

export function McpConsentPermissions({
	requested,
	selected,
	disabled,
	onChange,
}: {
	requested: Scope[];
	selected: Scope[];
	disabled: boolean;
	onChange(scopes: Scope[]): void;
}) {
	return (
		<FieldSet disabled={disabled}>
			<FieldLegend>Permissions</FieldLegend>
			<p className="text-sm text-muted-foreground">
				Review each group to turn off permissions you don’t want to allow.
			</p>
			<div className="flex flex-col gap-2">
				{Object.entries(groups).map(([group, title]) => {
					const scopes = requested.filter((scope) => permissions[scope].group === group);
					const approved = scopes.filter((scope) => selected.includes(scope));

					if (!scopes.length) return null;

					return (
						<Collapsible key={group}>
							<CollapsibleTrigger asChild>
								<Button
									type="button"
									variant="ghost"
									disabled={disabled}
									className="group h-auto w-full justify-between text-left whitespace-normal"
								>
									<span className="flex min-w-0 flex-col gap-1">
										<span>
											{title}{" "}
											<span className="text-xs font-normal text-muted-foreground">
												{approved.length} of {scopes.length} selected
											</span>
										</span>
										<span className="text-xs font-normal text-muted-foreground">
											{approved.map((scope) => permissions[scope].summary).join(" · ") ||
												"No permissions selected"}
										</span>
									</span>
									<ChevronDownIcon className="shrink-0 group-data-[state=open]:rotate-180" />
								</Button>
							</CollapsibleTrigger>
							<CollapsibleContent>
								<div className="flex flex-col gap-3 pt-2 pb-3">
									{scopes.map((scope) => (
										<Field key={scope} orientation="horizontal">
											<Checkbox
												id={`scope-${scope}`}
												checked={selected.includes(scope)}
												disabled={disabled}
												onCheckedChange={(checked) =>
													onChange(
														checked === true
															? [...selected, scope]
															: selected.filter((entry) => entry !== scope),
													)
												}
											/>
											<FieldLabel htmlFor={`scope-${scope}`}>{permissions[scope].label}</FieldLabel>
										</Field>
									))}
								</div>
							</CollapsibleContent>
						</Collapsible>
					);
				})}
			</div>
		</FieldSet>
	);
}
