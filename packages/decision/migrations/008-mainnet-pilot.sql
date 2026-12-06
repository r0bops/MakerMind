CREATE TABLE IF NOT EXISTS mainnet_pilot_reservation (
    owner_id text NOT NULL,
    action_id text NOT NULL,
    report jsonb NOT NULL,
    PRIMARY KEY (owner_id, action_id),
    FOREIGN KEY (owner_id, action_id) REFERENCES exposure_entry(owner_id, action_id)
);
