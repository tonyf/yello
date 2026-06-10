# Signup Invites API

Source file: `packages/server/src/api/signup-invites.ts`

Mounted path: `/api/signup-invites`

Signup invites gate account creation when invite-only signup is enabled. Human users create and revoke invites from the app, invitees verify tokens before signup, and auth hooks in `src/lib/auth.ts` reserve and accept usable invites during signup.

## How It Fits Together

This route file manages invite records, but signup enforcement lives in the Better Auth hooks:

1. A signed-in human creates an invite for an email address.
2. The server stores a token and sends an email containing `${WEB_URL}/sign-up?invite=...`.
3. The signup form calls `GET /api/signup-invites/verify`.
4. Better Auth signup hooks reserve and accept the invite for the matching email.
5. The invite moves out of the pending pool when accepted or revoked.

Agent users cannot manage signup invites.

## Routes

### `GET /verify`

Verify that an invite token is usable before showing the signup form.

This is the only route in the file that does not require an authenticated session.

| Query param | Type | Required |
| --- | --- | --- |
| `token` | `string` | yes |

**Response:**

```json
{
  "email": "new-user@example.com",
  "expiresAt": "2026-06-10T12:00:00.000Z"
}
```

Invalid, expired, accepted, revoked, or otherwise unusable tokens return `404`.

### `GET /`

List invites created by the authenticated user.

**Access:** Authenticated human users only.

**Response:**

```json
[
  {
    "id": "invite-uuid",
    "email": "new-user@example.com",
    "status": "pending",
    "expiresAt": "2026-06-10T12:00:00.000Z",
    "createdAt": "2026-06-03T12:00:00.000Z",
    "acceptedAt": null
  }
]
```

### `POST /`

Create and email a signup invite.

**Access:** Authenticated human users only.

| Body field | Type | Required |
| --- | --- | --- |
| `email` | email string | yes |

The sender name is included in the email. The public signup URL uses `WEB_URL`, defaulting to `http://localhost:5173`.

**Response (201):**

```json
{
  "id": "invite-uuid",
  "email": "new-user@example.com",
  "status": "pending",
  "expiresAt": "2026-06-10T12:00:00.000Z",
  "createdAt": "2026-06-03T12:00:00.000Z"
}
```

### `POST /:id/revoke`

Revoke a pending invite created by the authenticated user.

| Path param | Type | Required |
| --- | --- | --- |
| `id` | `string` | yes |

Only pending invites owned by the caller can be revoked. Revocation clears reservation fields so a partially started signup cannot finish with the revoked token.

**Response:**

```json
{
  "id": "invite-uuid",
  "email": "new-user@example.com",
  "status": "revoked",
  "expiresAt": "2026-06-10T12:00:00.000Z",
  "createdAt": "2026-06-03T12:00:00.000Z",
  "acceptedAt": null
}
```

