-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "MeetingStatus" ADD VALUE 'processing';
ALTER TYPE "MeetingStatus" ADD VALUE 'failed';

-- AlterTable
ALTER TABLE "meetings" ADD COLUMN     "approval_requested_at" TIMESTAMPTZ(6),
ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "error" TEXT,
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "title" TEXT;

