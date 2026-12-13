CREATE TYPE "public"."FeePeriod" AS ENUM('YEAR', 'HALF_YEAR');--> statement-breakpoint
CREATE TABLE "ClubFeePayment" (
	"id" text PRIMARY KEY NOT NULL,
	"clubId" text NOT NULL,
	"userId" text,
	"feePlanId" text,
	"periodStart" date NOT NULL,
	"periodEnd" date NOT NULL,
	"amount" double precision NOT NULL,
	"method" text DEFAULT 'cash' NOT NULL,
	"paidAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"recordedById" text,
	"note" text,
	"previousEndDate" timestamp(3),
	"createdAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ClubFeePlan" (
	"id" text PRIMARY KEY NOT NULL,
	"clubId" text NOT NULL,
	"name" text NOT NULL,
	"period" "FeePeriod" NOT NULL,
	"amount" double precision NOT NULL,
	"createdAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL,
	"updatedAt" timestamp(3) DEFAULT CURRENT_TIMESTAMP NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ClubFeePayment" ADD CONSTRAINT "ClubFeePayment_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "public"."Club"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "ClubFeePayment" ADD CONSTRAINT "ClubFeePayment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "ClubFeePayment" ADD CONSTRAINT "ClubFeePayment_feePlanId_fkey" FOREIGN KEY ("feePlanId") REFERENCES "public"."ClubFeePlan"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "ClubFeePayment" ADD CONSTRAINT "ClubFeePayment_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "public"."User"("id") ON DELETE set null ON UPDATE cascade;--> statement-breakpoint
ALTER TABLE "ClubFeePlan" ADD CONSTRAINT "ClubFeePlan_clubId_fkey" FOREIGN KEY ("clubId") REFERENCES "public"."Club"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "ClubFeePayment_clubId_paidAt_idx" ON "ClubFeePayment" USING btree ("clubId" text_ops,"paidAt" timestamp_ops);--> statement-breakpoint
CREATE INDEX "ClubFeePayment_userId_idx" ON "ClubFeePayment" USING btree ("userId" text_ops);--> statement-breakpoint
CREATE INDEX "ClubFeePayment_clubId_userId_idx" ON "ClubFeePayment" USING btree ("clubId" text_ops,"userId" text_ops);--> statement-breakpoint
CREATE INDEX "ClubFeePlan_clubId_idx" ON "ClubFeePlan" USING btree ("clubId" text_ops);