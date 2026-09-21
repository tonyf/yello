CREATE TABLE "billing_closure" (
	"customer_id" uuid PRIMARY KEY,
	"scope_type" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancellation_verified_at" timestamp with time zone
);
