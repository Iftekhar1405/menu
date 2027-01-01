-- Which layout a shop's bills and kitchen tickets print in. Every shop keeps
-- the one it has until somebody chooses another. The names are checked by
-- businessUpdateSchema, and an unknown one prints as classic.
ALTER TABLE businesses
  ADD COLUMN bill_format text NOT NULL DEFAULT 'classic',
  ADD COLUMN kot_format  text NOT NULL DEFAULT 'classic';
