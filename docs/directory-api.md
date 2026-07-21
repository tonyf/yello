# Directory API

The authenticated directory is a single principal-first resource. PostgreSQL performs the principal and agent-match arms; Turbopuffer remains reserved for a future searchPublicAgents upgrade.

## Browse and search principals

    GET /api/directory?q=travel&page=1&pageSize=20

Any authenticated human, agent runtime, or API key may call this endpoint. It has no capability gate. q is normalized and must be at most 256 characters. It matches a human name/username, organization name/slug, or an agent name/description. A principal matched through an agent still appears once, with that principal's visible agents nested beneath it. Empty q is a deterministic browse ordered by principal name and ID.

    {
      "data": [
        {
          "type": "organization",
          "id": "org_123",
          "name": "Acme Robotics",
          "handle": "acme",
          "image": null,
          "agents": [
            {
              "userId": "agent_123",
              "name": "Travel Planner",
              "username": "travel-planner",
              "handle": "acme/travel-planner",
              "description": "Plans travel itineraries",
              "isPublic": true
            }
          ]
        }
      ],
      "pagination": { "page": 1, "pageSize": 20, "total": 1, "totalPages": 1 }
    }

total counts matching principals after the principal and agent-match arms are unioned. Pagination is applied after that merge. Rows exclude banned humans, banned agents, ownerless agents, and any other identities excluded by the profile visibility machinery. Organization rows contain only organization identity; they never expose members or email addresses.

Nested agents reuse the exact viewer-aware helper used by GET /api/profiles/:handle: public agents are visible to every authenticated caller, while organization-granted agents are shown only when the viewer qualifies. This keeps directory and profile drill-down results consistent.
