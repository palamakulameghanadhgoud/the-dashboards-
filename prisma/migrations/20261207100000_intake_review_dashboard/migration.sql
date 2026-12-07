-- CreateEnum
CREATE TYPE "IntakeSource" AS ENUM ('telegram_voice', 'telegram_text', 'dashboard');

-- CreateEnum
CREATE TYPE "IntakeStatus" AS ENUM ('received', 'processing', 'ready', 'failed');

-- CreateEnum
CREATE TYPE "ProposalStatus" AS ENUM ('pending', 'assigned', 'rejected');

-- CreateEnum
CREATE TYPE "MatchKind" AS ENUM ('none', 'single', 'multiple');

-- CreateTable
CREATE TABLE "intake_messages" (
    "id" SERIAL NOT NULL,
    "from_emp_id" TEXT NOT NULL,
    "source" "IntakeSource" NOT NULL,
    "telegram_chat_id" BIGINT,
    "telegram_message_id" INTEGER,
    "telegram_file_id" TEXT,
    "audio_duration_sec" INTEGER,
    "raw_text" TEXT,
    "transcript" TEXT,
    "summary" TEXT,
    "status" "IntakeStatus" NOT NULL DEFAULT 'received',
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "processed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "intake_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_proposals" (
    "id" SERIAL NOT NULL,
    "intake_id" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "mentioned_name" TEXT,
    "mentioned_emp_id" TEXT,
    "department_hint" TEXT,
    "due_phrase" TEXT,
    "due_at" TIMESTAMPTZ(6),
    "priority" "Priority" NOT NULL DEFAULT 'medium',
    "match_kind" "MatchKind" NOT NULL DEFAULT 'none',
    "candidate_emp_ids" TEXT[],
    "status" "ProposalStatus" NOT NULL DEFAULT 'pending',
    "assignee_emp_id" TEXT,
    "task_id" INTEGER,
    "reviewed_by" TEXT,
    "reviewed_at" TIMESTAMPTZ(6),
    "reject_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "task_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "name_aliases" (
    "id" SERIAL NOT NULL,
    "alias" TEXT NOT NULL,
    "emp_id" TEXT NOT NULL,
    "confirm_count" INTEGER NOT NULL DEFAULT 1,
    "last_confirmed_by" TEXT NOT NULL,
    "last_confirmed_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "name_aliases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "office_updates" (
    "id" SERIAL NOT NULL,
    "author_emp_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "important" BOOLEAN NOT NULL DEFAULT false,
    "task_id" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "office_updates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "intake_messages_status_created_at_idx" ON "intake_messages"("status", "created_at");

-- CreateIndex
CREATE INDEX "intake_messages_created_at_idx" ON "intake_messages"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "intake_messages_telegram_chat_id_telegram_message_id_key" ON "intake_messages"("telegram_chat_id", "telegram_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "task_proposals_task_id_key" ON "task_proposals"("task_id");

-- CreateIndex
CREATE INDEX "task_proposals_status_created_at_idx" ON "task_proposals"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "task_proposals_intake_id_seq_key" ON "task_proposals"("intake_id", "seq");

-- CreateIndex
CREATE INDEX "name_aliases_alias_idx" ON "name_aliases"("alias");

-- CreateIndex
CREATE UNIQUE INDEX "name_aliases_alias_emp_id_key" ON "name_aliases"("alias", "emp_id");

-- CreateIndex
CREATE INDEX "office_updates_created_at_idx" ON "office_updates"("created_at");

-- AddForeignKey
ALTER TABLE "intake_messages" ADD CONSTRAINT "intake_messages_from_emp_id_fkey" FOREIGN KEY ("from_emp_id") REFERENCES "employees"("emp_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_intake_id_fkey" FOREIGN KEY ("intake_id") REFERENCES "intake_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_assignee_emp_id_fkey" FOREIGN KEY ("assignee_emp_id") REFERENCES "employees"("emp_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "employees"("emp_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_proposals" ADD CONSTRAINT "task_proposals_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "name_aliases" ADD CONSTRAINT "name_aliases_emp_id_fkey" FOREIGN KEY ("emp_id") REFERENCES "employees"("emp_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "office_updates" ADD CONSTRAINT "office_updates_author_emp_id_fkey" FOREIGN KEY ("author_emp_id") REFERENCES "employees"("emp_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "office_updates" ADD CONSTRAINT "office_updates_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE;

