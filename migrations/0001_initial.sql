CREATE TABLE branches (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, currency TEXT NOT NULL
);
INSERT INTO branches VALUES ('sa','السعودية','SAR'),('sy','سوريا','USD'),('iq','العراق','IQD');
CREATE TABLE stores (id TEXT PRIMARY KEY, name TEXT NOT NULL, branch TEXT NOT NULL REFERENCES branches);
INSERT INTO stores VALUES ('birq','بيرق','sa'),('micro','مايكرو','sa'),('zmord','زمرد','sa'),('shahin','الشاهين','sa'),('syria','فرع سوريا','sy'),('iraq','فرع العراق','iq');
CREATE TABLE users (
  id TEXT PRIMARY KEY, login TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','warehouse','technician','maintenance')),
  branch TEXT NOT NULL REFERENCES branches, city TEXT, phone TEXT,
  salt TEXT NOT NULL, password TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE user_stores (
  user_id TEXT REFERENCES users, store TEXT REFERENCES stores, PRIMARY KEY(user_id,store)
);
CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users, expires INTEGER NOT NULL);
CREATE TABLE attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE products (
  id INTEGER PRIMARY KEY, sku TEXT UNIQUE NOT NULL, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE warehouses (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, branch TEXT NOT NULL REFERENCES branches,
  kind TEXT NOT NULL CHECK(kind IN ('main','branch','custody','service','odoo')),
  owner TEXT UNIQUE REFERENCES users, odoo_id INTEGER UNIQUE
);
CREATE UNIQUE INDEX warehouse_operational ON warehouses(branch,kind) WHERE kind IN ('main','branch','service');
INSERT INTO warehouses(id,name,branch,kind) VALUES
 ('sa-main','المستودع الرئيسي','sa','main'),('sy-main','مستودع سوريا','sy','branch'),
 ('iq-main','مستودع العراق','iq','branch'),('sa-service','مستودع الصيانة - السعودية','sa','service'),
 ('sy-service','مستودع الصيانة - سوريا','sy','service'),('iq-service','مستودع الصيانة - العراق','iq','service');
CREATE TABLE stock (
  warehouse TEXT REFERENCES warehouses, product INTEGER REFERENCES products,
  quantity INTEGER NOT NULL CHECK(quantity>=0), PRIMARY KEY(warehouse,product)
);
CREATE TABLE returns (
  id TEXT PRIMARY KEY, technician TEXT NOT NULL REFERENCES users, product INTEGER NOT NULL REFERENCES products,
  quantity INTEGER NOT NULL CHECK(quantity>0), reason TEXT NOT NULL, branch TEXT NOT NULL REFERENCES branches,
  status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_by TEXT REFERENCES users
);
CREATE TABLE counts (
  id TEXT PRIMARY KEY, warehouse TEXT NOT NULL REFERENCES warehouses, product INTEGER NOT NULL REFERENCES products,
  expected INTEGER NOT NULL, actual INTEGER NOT NULL CHECK(actual>=0), status TEXT NOT NULL DEFAULT 'pending',
  created_by TEXT NOT NULL REFERENCES users, approved_by TEXT REFERENCES users, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE repairs (
  id TEXT PRIMARY KEY, store TEXT NOT NULL REFERENCES stores, branch TEXT NOT NULL REFERENCES branches,
  product INTEGER NOT NULL REFERENCES products, order_no TEXT NOT NULL, order_date TEXT NOT NULL,
  problem TEXT NOT NULL, tracking TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'received',
  replacement TEXT, cost INTEGER, destination TEXT, version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE orders (
  store TEXT REFERENCES stores, order_no TEXT NOT NULL, order_date TEXT NOT NULL, requires_install INTEGER NOT NULL,
  PRIMARY KEY(store,order_no)
);
CREATE TABLE movements (
  id TEXT PRIMARY KEY, reference TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('issue','install','return','count','receive','replacement','repair_customer','repair_stock','repair_factory','reversal')),
  branch TEXT NOT NULL REFERENCES branches, product INTEGER NOT NULL REFERENCES products,
  quantity INTEGER NOT NULL CHECK(quantity>=0), source TEXT REFERENCES warehouses, destination TEXT REFERENCES warehouses,
  technician TEXT REFERENCES users, store TEXT REFERENCES stores,
  actor TEXT NOT NULL REFERENCES users, actor_name TEXT NOT NULL, currency TEXT NOT NULL,
  details TEXT NOT NULL CHECK(json_valid(details)), attachment TEXT,
  original TEXT UNIQUE REFERENCES movements, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(source IS NULL OR destination IS NULL OR source<>destination)
);
CREATE INDEX movements_technician ON movements(technician,created_at);
CREATE INDEX movements_store ON movements(store,created_at);
CREATE TABLE outbox (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT UNIQUE NOT NULL REFERENCES movements,
  attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER NOT NULL DEFAULT 0, error TEXT, sent_at TEXT
);
CREATE TABLE integration_lock (id INTEGER PRIMARY KEY CHECK(id=1), token TEXT, expires INTEGER NOT NULL DEFAULT 0);
INSERT INTO integration_lock(id) VALUES(1);
CREATE TRIGGER movement_stock_guard BEFORE INSERT ON movements BEGIN
  SELECT CASE WHEN NEW.source IS NOT NULL AND NEW.quantity > COALESCE(
    (SELECT quantity FROM stock WHERE warehouse=NEW.source AND product=NEW.product),0)
    THEN RAISE(ABORT,'insufficient_stock') END;
  SELECT CASE WHEN NEW.kind='count' AND COALESCE(
    (SELECT quantity FROM stock WHERE warehouse=COALESCE(NEW.source,NEW.destination) AND product=NEW.product),0)
    <> json_extract(NEW.details,'$.expected') THEN RAISE(ABORT,'stale_count') END;
END;
CREATE TRIGGER movement_apply AFTER INSERT ON movements BEGIN
  UPDATE stock SET quantity=quantity-NEW.quantity WHERE warehouse=NEW.source AND product=NEW.product;
  INSERT INTO stock(warehouse,product,quantity)
    SELECT NEW.destination, NEW.product, NEW.quantity WHERE NEW.destination IS NOT NULL AND NEW.quantity>0
    ON CONFLICT(warehouse,product) DO UPDATE SET quantity=quantity+excluded.quantity;
  INSERT INTO outbox(event) VALUES(NEW.id);
END;
CREATE TRIGGER movement_no_update BEFORE UPDATE ON movements BEGIN SELECT RAISE(ABORT,'immutable_movement'); END;
CREATE TRIGGER movement_no_delete BEFORE DELETE ON movements BEGIN SELECT RAISE(ABORT,'immutable_movement'); END;
CREATE TRIGGER returns_pending BEFORE UPDATE ON returns WHEN OLD.status<>'pending' BEGIN SELECT RAISE(ABORT,'already_processed'); END;
CREATE TRIGGER counts_pending BEFORE UPDATE ON counts WHEN OLD.status<>'pending' BEGIN SELECT RAISE(ABORT,'already_processed'); END;
CREATE TRIGGER repair_version BEFORE UPDATE ON repairs WHEN NEW.version<>OLD.version+1 BEGIN SELECT RAISE(ABORT,'already_processed'); END;
