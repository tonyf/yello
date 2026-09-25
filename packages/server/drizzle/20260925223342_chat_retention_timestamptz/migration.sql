-- Existing values are UTC wall clock: retention.ts writes UTC and production sessions run in UTC.
-- The default cast would reinterpret them in the migrating session's TimeZone instead.
ALTER TABLE "chat_retention" ALTER COLUMN "nextCheckAt" SET DATA TYPE timestamp with time zone USING "nextCheckAt" AT TIME ZONE 'UTC';
