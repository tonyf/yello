# Local S3

Run `portless` from the repository root. It starts this package alongside
Postgres, Redis, the API, and the web app. The API's `bun dev` launcher waits for
S3 and configures Bun with the local endpoint and synthetic credentials before
starting the server. Existing cloud credentials in `.env` do not select remote
storage during dev. Production `bun start` continues using its configured S3
credentials.

The service uses Emulate's AWS implementation and creates the `yello-dev` bucket.
Find its URL with `portless get s3.yello.dev`; open `/_inspector?tab=s3` there to
inspect objects. Each worktree gets its own Portless route and state file.

Objects and metadata persist in `.data/s3/state.json`. Emulate's atomic file
persistence saves each mutation before acknowledging it. Restarting dev retains
uploads; corrupt or unreadable state stops startup instead of replacing data.
The worktree preparation script copies this state alongside `.db`.
Set `YELLO_S3_STATE_PATH` to use another state file. To reset storage, stop the
service and remove that file; profiles referencing removed objects must be
updated or reset too.

`bun run test:s3` at the repository root runs isolated storage and avatar
integration tests. Tests use temporary state or memory and never use the dev
bucket. Emulate 0.11.2 is pinned because it fixes binary S3 payload preservation.
