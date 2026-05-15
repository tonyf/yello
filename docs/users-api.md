# Users API

Base path: `/users`

All routes require authentication. A session-based `requireAuth` middleware runs on every request and returns `401` if no valid session is present.

Access to user records is restricted by role. **Admin** users can list and view any user. Non-admin users can only retrieve their own profile.

---

## Route Reference

### `GET /`

List all users in the system.

**Access:** Admin only.

Returns the full set of user rows from the database. Non-admin callers receive a `401` error.

**Response:**

```json
[
  {
    "id": "user-uuid",
    "name": "Jane Doe",
    "email": "jane@example.com",
    "emailVerified": true,
    "image": "https://...",
    "role": "admin",
    "username": "janedoe",
    "agentAuthId": null,
    "agentDescription": null,
    "isPublic": false,
    "createdAt": "2026-04-01T00:00:00.000Z",
    "updatedAt": "2026-04-10T00:00:00.000Z",
    "banned": false,
    "banReason": null,
    "banExpires": null
  }
]
```

**Error (401):**

```json
{ "error": "Unauthorized" }
```

---

### `GET /me`

Return the authenticated user's session profile.

**Access:** Any authenticated user.

**Response:**

```json
{
  "id": "user-uuid",
  "name": "Jane Doe",
  "email": "jane@example.com",
  "emailVerified": true,
  "image": "https://...",
  "role": "admin",
  "username": "janedoe",
  "createdAt": "2026-04-01T00:00:00.000Z",
  "updatedAt": "2026-04-10T00:00:00.000Z"
}
```

---

### `GET /:id`

Return a single user by ID.

**Access:** Admin or the user themselves.

| Path Param | Type     | Required | Notes                |
| ---------- | -------- | -------- | -------------------- |
| `id`       | `string` | yes      | The target user's ID. |

**Response:**

```json
{
  "id": "user-uuid",
  "name": "Jane Doe",
  "email": "jane@example.com",
  "emailVerified": true,
  "image": "https://...",
  "role": "admin",
  "username": "janedoe",
  "agentAuthId": null,
  "agentDescription": null,
  "isPublic": false,
  "createdAt": "2026-04-01T00:00:00.000Z",
  "updatedAt": "2026-04-10T00:00:00.000Z",
  "banned": false,
  "banReason": null,
  "banExpires": null
}
```

**Error (401):**

```json
{ "error": "Unauthorized" }
```

**Error (404):**

```json
{ "error": "User not found" }
```

---

## Data Model

| Column              | Type        | Notes                                          |
| ------------------- | ----------- | ---------------------------------------------- |
| `id`                | `text` (PK) | UUID.                                          |
| `name`              | `text`      | Display name. Not null.                        |
| `email`             | `text`      | Unique. Not null.                              |
| `email_verified`    | `boolean`   | Defaults to `false`.                           |
| `image`             | `text`      | Avatar URL. Nullable.                          |
| `role`              | `text`      | e.g. `"admin"`, `"user"`. Nullable.            |
| `username`          | `text`      | Bare username. Unique across users and organization slugs. Nullable. |
| `agent_auth_id`     | `text`      | External agent identifier. Nullable.           |
| `agent_description` | `text`      | Short description for agent users. Nullable.   |
| `is_public`         | `boolean`   | Whether the profile is publicly visible. Defaults to `false`. |
| `banned`            | `boolean`   | Defaults to `false`.                           |
| `ban_reason`        | `text`      | Nullable.                                      |
| `ban_expires`       | `timestamp` | Nullable.                                      |
| `created_at`        | `timestamp` | Defaults to `now()`.                           |
| `updated_at`        | `timestamp` | Auto-updated on write.                         |
