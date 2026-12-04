CREATE TABLE IF NOT EXISTS exposure_mandate (
    owner_id text PRIMARY KEY,
    capacity numeric(39, 0) NOT NULL CHECK (capacity > 0),
    valuation_id text NOT NULL,
    valid_until timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS exposure_entry (
    owner_id text NOT NULL REFERENCES exposure_mandate(owner_id),
    action_id text NOT NULL,
    venue text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('position', 'order', 'quote')),
    state text NOT NULL CHECK (state IN ('reserved', 'signing', 'submitted', 'live', 'closed')),
    valuation_id text NOT NULL,
    terms_hash text,
    original_amount numeric(39, 0) NOT NULL CHECK (original_amount > 0),
    amount numeric(39, 0) NOT NULL CHECK (amount >= 0),
    transaction_id text,
    terminal_ref text,
    terminal_sequence numeric(39, 0),
    PRIMARY KEY (owner_id, action_id),
    UNIQUE (owner_id, venue, transaction_id),
    CHECK ((state = 'closed') = (amount = 0)),
    CHECK (state <> 'submitted' OR transaction_id IS NOT NULL)
);
