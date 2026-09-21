# Chat retention

Free billing scopes retain messages for 10 days. Personal (`standard`) and Teams
(`org`) have unlimited retention. Either participant's paid scope retains both
directions of the conversation. Organization agents use their organization's
subscription, independently of their human owner's personal subscription.

The policy uses Autumn's `unlimited_chat_history` boolean entitlement. An unknown
billing result does not fall back to Free or shorten existing retention. A known
grant from either participant is sufficient even if the other's check fails.

Directional streams receive an explicit policy at creation. A durable queue
rechecks each chat's current billing scopes every five minutes, with a 30-second
idle worker interval and batches of 25. Due batches drain without an idle delay. Failed checks or storage updates retry;
replicas serialize each chat through database row locks. The migration queues
existing chats, and a trigger queues newly created or replaced storage layouts.
Missing streams are never recreated. Explicit chat/agent/account deletion still
uses the existing storage deletion worker.

Activity verifies the start of each direction before displaying a chat. Fully
or partially dropped history excludes the entire chat, its sharing decisions,
and live previews. Storage outages and malformed records still report failures;
they do not silently advance pagination past temporarily unread history.
Delivery and conversation replay keep their strict sequence checks.

## Rollout order

1. Publish the catalog's additive `unlimited_chat_history` feature before
   deploying the retention worker. The paid plans include it; Free does not.
2. Follow the feature-only subscription update procedure in
   [Billing releases](billing-releases.md#adding-a-paid-feature) for every existing
   `standard` and `org` subscription, including scheduled subscriptions. Add only
   `unlimited_chat_history`, targeting the subscription's current version with
   `noBillingChanges: true` and `prorationBehavior: "none"`. Verify previews and
   preserve all existing prices, discounts, seats, and cancellation schedules.
3. Verify active paid customers' feature checks before deploying. Catalog
   publication alone does not migrate old subscriptions.
4. Deploy the migration and application, then verify that due queue entries
   reconcile and actual S2 stream policies match the billing decisions.
5. Verify Activity in production against the previously failing account, and
   check Sentry and Railway for renewed errors.

Increasing retention does not restore records already removed by S2. The
September 20 incident involved six chats whose September 12 records had expired
under the inherited seven-day policy while their sequence tails stayed nonzero.

Sources: [S2 stream configuration](https://s2.dev/docs/sdk/stream-resources),
[S2 read semantics](https://s2.dev/docs/api/records/read), and
[Autumn subscription updates](https://docs.useautumn.com/api-reference/billing/billingUpdate).
