ALTER TABLE runs ADD COLUMN balance_before_value REAL;
ALTER TABLE runs ADD COLUMN balance_before_currency TEXT CHECK (balance_before_currency IS NULL OR balance_before_currency IN ('USD', 'quota'));
ALTER TABLE runs ADD COLUMN balance_before_checked_at TEXT;
