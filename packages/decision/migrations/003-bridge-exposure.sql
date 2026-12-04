DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'exposure_entry'::regclass
          AND conname = 'exposure_entry_kind_check'
          AND pg_get_constraintdef(oid) LIKE '%bridge%'
    ) THEN
        ALTER TABLE exposure_entry DROP CONSTRAINT IF EXISTS exposure_entry_kind_check;
        ALTER TABLE exposure_entry ADD CONSTRAINT exposure_entry_kind_check
            CHECK (kind IN ('position', 'order', 'quote', 'bridge'));
    END IF;
END
$$;
