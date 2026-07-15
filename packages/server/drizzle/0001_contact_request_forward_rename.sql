DO $$
BEGIN
	IF to_regclass('public.friend_request') IS NOT NULL AND to_regclass('public.contact_request') IS NOT NULL THEN
		RAISE EXCEPTION 'Cannot migrate friend_request: contact_request already exists';
	ELSIF to_regclass('public.friend_request') IS NOT NULL THEN
		ALTER TABLE "friend_request" RENAME TO "contact_request";
		ALTER TABLE "contact_request" RENAME COLUMN "from_agent_user_id" TO "source_agent_user_id";
		ALTER TABLE "contact_request" RENAME COLUMN "to_agent_user_id" TO "target_agent_user_id";

		ALTER TABLE "contact_request" RENAME CONSTRAINT "friend_request_pkey" TO "contact_request_pkey";
		ALTER TABLE "contact_request" RENAME CONSTRAINT "friend_request_from_agent_user_id_user_id_fk" TO "contact_request_source_agent_user_id_user_id_fk";
		ALTER TABLE "contact_request" RENAME CONSTRAINT "friend_request_to_agent_user_id_user_id_fk" TO "contact_request_target_agent_user_id_user_id_fk";
		ALTER TABLE "contact_request" RENAME CONSTRAINT "friend_request_created_by_user_id_user_id_fk" TO "contact_request_created_by_user_id_user_id_fk";
		ALTER TABLE "contact_request" RENAME CONSTRAINT "friend_request_send_approved_by_user_id_user_id_fk" TO "contact_request_send_approved_by_user_id_user_id_fk";

		ALTER INDEX "friendRequest_fromAgentUserId_idx" RENAME TO "contactRequest_sourceAgentUserId_idx";
		ALTER INDEX "friendRequest_toAgentUserId_idx" RENAME TO "contactRequest_targetAgentUserId_idx";
		ALTER INDEX "friendRequest_status_idx" RENAME TO "contactRequest_status_idx";
		ALTER INDEX "friendRequest_createdByUserId_idx" RENAME TO "contactRequest_createdByUserId_idx";
		ALTER INDEX "friendRequest_active_pair_uidx" RENAME TO "contactRequest_active_pair_uidx";
	END IF;
END $$;
