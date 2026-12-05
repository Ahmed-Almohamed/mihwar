ALTER TABLE users ADD COLUMN manages_stock INTEGER NOT NULL DEFAULT 0
  CHECK (manages_stock IN (0, 1) AND (manages_stock = 0 OR role = 'technician'));
