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

CREATE TABLE IF NOT EXISTS bridge_activity (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id text NOT NULL,
    action_id text NOT NULL,
    status text NOT NULL CHECK (status IN ('IN_TRANSIT', 'DELIVERED', 'REVERTED')),
    observed_at timestamptz NOT NULL,
    payload jsonb NOT NULL,
    FOREIGN KEY (owner_id, action_id) REFERENCES exposure_entry(owner_id, action_id),
    UNIQUE (owner_id, action_id, status)
);

CREATE INDEX IF NOT EXISTS bridge_activity_owner_sequence ON bridge_activity(owner_id, sequence);

CREATE TABLE IF NOT EXISTS bridge_submission (
    owner_id text NOT NULL,
    action_id text NOT NULL,
    source_eid integer NOT NULL,
    sender text NOT NULL,
    sender_nonce numeric(20, 0) NOT NULL CHECK (sender_nonce >= 0),
    signed_transaction text NOT NULL,
    PRIMARY KEY (owner_id, action_id),
    UNIQUE (source_eid, sender, sender_nonce),
    FOREIGN KEY (owner_id, action_id) REFERENCES exposure_entry(owner_id, action_id)
);

CREATE TABLE IF NOT EXISTS venue_shift_activity (
    sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id text NOT NULL,
    action_id text NOT NULL,
    observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    payload jsonb NOT NULL,
    UNIQUE (owner_id, action_id),
    FOREIGN KEY (owner_id, action_id) REFERENCES exposure_entry(owner_id, action_id)
);

CREATE INDEX IF NOT EXISTS venue_shift_activity_owner_sequence ON venue_shift_activity(owner_id, sequence);
