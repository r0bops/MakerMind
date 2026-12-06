CREATE TABLE IF NOT EXISTS signal_budget (
    buyer text PRIMARY KEY,
    max_tinybars numeric(20, 0) NOT NULL CHECK (max_tinybars >= 0)
);

CREATE TABLE IF NOT EXISTS signal_purchase (
    buyer text NOT NULL REFERENCES signal_budget(buyer),
    resource text NOT NULL,
    amount numeric(20, 0) NOT NULL CHECK (amount > 0),
    merchant text NOT NULL,
    status text NOT NULL CHECK (status IN ('signing', 'signed', 'settled')),
    payload jsonb,
    transaction_id text UNIQUE,
    settlement jsonb,
    PRIMARY KEY (buyer, resource)
);

CREATE TABLE IF NOT EXISTS signal_delivery (
    transaction_id text PRIMARY KEY,
    resource text NOT NULL,
    receipt jsonb
);

-- Existing purchases have no recorded decision binding.
ALTER TABLE signal_purchase ADD COLUMN IF NOT EXISTS decision_id text
    CHECK (decision_id ~ '^desk:[a-f0-9]{64}$');

-- The offchain observation evaluated at the verified payment consensus time.
ALTER TABLE signal_purchase ADD COLUMN IF NOT EXISTS signal_observation jsonb;
