DELETE FROM "device_code" dc
WHERE dc."user_id" IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM "user" u WHERE u."id" = dc."user_id");--> statement-breakpoint
ALTER TABLE "device_code" ADD CONSTRAINT "device_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deviceCode_deviceCode_idx" ON "device_code" USING btree ("device_code");--> statement-breakpoint
CREATE INDEX "deviceCode_userCode_idx" ON "device_code" USING btree ("user_code");--> statement-breakpoint
CREATE INDEX "deviceCode_userId_idx" ON "device_code" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "deviceCode_status_idx" ON "device_code" USING btree ("status");
