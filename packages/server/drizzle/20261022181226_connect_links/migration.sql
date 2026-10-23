CREATE TABLE "connect_link" (
	"userId" uuid PRIMARY KEY,
	"version" integer DEFAULT 0 NOT NULL,
	"rotatedAt" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "connect_link" ADD CONSTRAINT "connect_link_userId_user_id_fkey" FOREIGN KEY ("userId") REFERENCES "user"("id") ON DELETE CASCADE;