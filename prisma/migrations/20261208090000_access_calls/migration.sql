-- CreateEnum
CREATE TYPE "CallStatus" AS ENUM ('queued', 'ringing', 'answered', 'completed', 'no_answer', 'busy', 'failed', 'test');

-- AlterTable
ALTER TABLE "employees" ADD COLUMN     "email" TEXT,
ADD COLUMN     "salutation" TEXT;

-- CreateTable
CREATE TABLE "contact_calls" (
    "id" SERIAL NOT NULL,
    "batch_id" TEXT NOT NULL,
    "emp_id" TEXT NOT NULL,
    "requested_by" TEXT NOT NULL,
    "task_id" INTEGER,
    "spoken_text" TEXT NOT NULL,
    "status" "CallStatus" NOT NULL DEFAULT 'queued',
    "provider" TEXT NOT NULL,
    "provider_call_id" TEXT,
    "token" TEXT NOT NULL,
    "duration_sec" INTEGER,
    "hangup_cause" TEXT,
    "error" TEXT,
    "ended_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contact_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "contact_calls_token_key" ON "contact_calls"("token");

-- CreateIndex
CREATE INDEX "contact_calls_created_at_idx" ON "contact_calls"("created_at");

-- CreateIndex
CREATE INDEX "contact_calls_batch_id_idx" ON "contact_calls"("batch_id");

-- CreateIndex
CREATE INDEX "contact_calls_emp_id_created_at_idx" ON "contact_calls"("emp_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "employees_email_key" ON "employees"("email");

-- AddForeignKey
ALTER TABLE "contact_calls" ADD CONSTRAINT "contact_calls_emp_id_fkey" FOREIGN KEY ("emp_id") REFERENCES "employees"("emp_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_calls" ADD CONSTRAINT "contact_calls_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "employees"("emp_id") ON DELETE RESTRICT ON UPDATE CASCADE;

