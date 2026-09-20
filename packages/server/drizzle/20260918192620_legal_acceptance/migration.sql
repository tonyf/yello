CREATE TABLE "legal_acceptance" (
	"scope_id" uuid,
	"scope_type" text,
	"version" text,
	"user_id" uuid NOT NULL,
	"document_digest" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"action" text DEFAULT 'accept_terms_and_acknowledge_privacy' NOT NULL,
	CONSTRAINT "legal_acceptance_pkey" PRIMARY KEY("scope_id","scope_type","version")
);
