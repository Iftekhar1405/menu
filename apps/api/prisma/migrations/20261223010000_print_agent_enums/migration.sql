-- On their own: Postgres will not let a new enum value be used in the
-- transaction that adds it, and the next migration's functions do.

ALTER TYPE "PrintTransport" ADD VALUE 'windows';
ALTER TYPE "PrintTransport" ADD VALUE 'network';

-- queued:    Windows has the ticket but no paper has been seen to come out.
-- uncertain: it may have printed. The next copy says so on it.
-- skipped:   nothing needed printing, e.g. a void folded into its own KOT.
ALTER TYPE "PrintReceiptStatus" ADD VALUE 'queued';
ALTER TYPE "PrintReceiptStatus" ADD VALUE 'uncertain';
ALTER TYPE "PrintReceiptStatus" ADD VALUE 'skipped';
