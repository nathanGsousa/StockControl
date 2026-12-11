import type Database from 'better-sqlite3';

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const V2_FULL_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS companies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    cnpj TEXT NOT NULL UNIQUE,
    legal_name TEXT NOT NULL,
    trade_name TEXT NOT NULL,
    address TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    tax_regime TEXT NOT NULL DEFAULT 'simples_nacional' CHECK (tax_regime IN ('simples_nacional', 'lucro_presumido', 'personalizado')),
    modality TEXT NOT NULL DEFAULT 'integrated' CHECK (modality IN ('integrated', 'finance_only')),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS company_settings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL UNIQUE REFERENCES companies(id) ON DELETE CASCADE,
    alert_days_before_expiry INTEGER NOT NULL DEFAULT 15 CHECK (alert_days_before_expiry >= 1),
    operator_max_discount_bps INTEGER NOT NULL DEFAULT 500 CHECK (operator_max_discount_bps >= 0 AND operator_max_discount_bps <= 10000),
    tax_regime TEXT NOT NULL DEFAULT 'simples_nacional' CHECK (tax_regime IN ('simples_nacional', 'lucro_presumido', 'personalizado')),
    simples_das_bps INTEGER NOT NULL DEFAULT 400 CHECK (simples_das_bps >= 0),
    presumido_irpj_csll_bps INTEGER NOT NULL DEFAULT 228 CHECK (presumido_irpj_csll_bps >= 0),
    backup_interval_hours INTEGER NOT NULL DEFAULT 24 CHECK (backup_interval_hours >= 1),
    demo_mode INTEGER NOT NULL DEFAULT 1 CHECK (demo_mode IN (0, 1)),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE CHECK (slug IN ('admin', 'cashier')),
    name TEXT NOT NULL,
    description TEXT
  );

  CREATE TABLE IF NOT EXISTS permissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS role_permissions (
    role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    PRIMARY KEY (role_id, permission_id)
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS company_users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id INTEGER NOT NULL REFERENCES roles(id),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (company_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS user_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    ip_address TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rate_key TEXT NOT NULL UNIQUE,
    attempts INTEGER NOT NULL DEFAULT 0,
    first_attempt_at TEXT NOT NULL,
    locked_until TEXT
  );

  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    UNIQUE (company_id, name)
  );

  CREATE TABLE IF NOT EXISTS suppliers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    document TEXT,
    phone TEXT,
    email TEXT,
    address TEXT,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tax_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    icms_bps INTEGER NOT NULL DEFAULT 0 CHECK (icms_bps >= 0),
    pis_bps INTEGER NOT NULL DEFAULT 0 CHECK (pis_bps >= 0),
    cofins_bps INTEGER NOT NULL DEFAULT 0 CHECK (cofins_bps >= 0),
    extra_bps INTEGER NOT NULL DEFAULT 0 CHECK (extra_bps >= 0),
    total_bps INTEGER NOT NULL DEFAULT 0 CHECK (total_bps >= 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    UNIQUE (company_id, name)
  );

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    sku TEXT NOT NULL,
    barcode TEXT,
    name TEXT NOT NULL,
    description TEXT,
    category_id INTEGER NOT NULL REFERENCES categories(id),
    supplier_id INTEGER REFERENCES suppliers(id),
    tax_rule_id INTEGER NOT NULL REFERENCES tax_rules(id),
    unit_type TEXT NOT NULL CHECK (unit_type IN ('UN', 'KG', 'G', 'L', 'ML')),
    allows_fraction INTEGER NOT NULL DEFAULT 0 CHECK (allows_fraction IN (0, 1)),
    has_expiry INTEGER NOT NULL DEFAULT 1 CHECK (has_expiry IN (0, 1)),
    cost_price_cents INTEGER NOT NULL CHECK (cost_price_cents >= 0),
    sale_price_cents INTEGER NOT NULL CHECK (sale_price_cents >= 0),
    min_stock_milli INTEGER NOT NULL DEFAULT 0 CHECK (min_stock_milli >= 0),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (company_id, sku),
    UNIQUE (company_id, barcode)
  );

  CREATE TABLE IF NOT EXISTS product_lots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id),
    lot_code TEXT NOT NULL,
    expiry_date TEXT,
    qty_milli INTEGER NOT NULL CHECK (qty_milli >= 0),
    initial_qty_milli INTEGER NOT NULL CHECK (initial_qty_milli > 0),
    unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
    supplier_id INTEGER REFERENCES suppliers(id),
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    UNIQUE (company_id, product_id, lot_code)
  );

  CREATE TABLE IF NOT EXISTS stock_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    product_id INTEGER NOT NULL REFERENCES products(id),
    lot_id INTEGER REFERENCES product_lots(id),
    movement_type TEXT NOT NULL CHECK (
      movement_type IN (
        'entrada',
        'saida_venda',
        'perda',
        'avaria',
        'vencido',
        'estorno_integro',
        'estorno_avariado',
        'estorno_vencido'
      )
    ),
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
    total_cost_cents INTEGER NOT NULL CHECK (total_cost_cents >= 0),
    reason TEXT,
    reference_type TEXT,
    reference_id INTEGER,
    user_id INTEGER NOT NULL REFERENCES users(id),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS payment_methods (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    code TEXT NOT NULL CHECK (code IN ('CASH', 'PIX', 'DEBIT', 'CREDIT')),
    name TEXT NOT NULL,
    fee_bps INTEGER NOT NULL DEFAULT 0 CHECK (fee_bps >= 0),
    settlement_days INTEGER NOT NULL DEFAULT 0 CHECK (settlement_days >= 0),
    is_physical_cash INTEGER NOT NULL DEFAULT 0 CHECK (is_physical_cash IN (0, 1)),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    UNIQUE (company_id, code)
  );

  CREATE TABLE IF NOT EXISTS cash_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'fechado')),
    opening_balance_cents INTEGER NOT NULL CHECK (opening_balance_cents >= 0),
    expected_cash_cents INTEGER,
    counted_cash_cents INTEGER,
    difference_cents INTEGER,
    notes TEXT,
    opened_at TEXT NOT NULL DEFAULT (datetime('now')),
    closed_at TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1))
  );

  CREATE TABLE IF NOT EXISTS cash_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    cash_session_id INTEGER NOT NULL REFERENCES cash_sessions(id),
    movement_type TEXT NOT NULL CHECK (movement_type IN ('suprimento', 'sangria')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    notes TEXT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    idempotency_key TEXT NOT NULL,
    source_type TEXT NOT NULL DEFAULT 'pdv_interno' CHECK (source_type IN ('pdv_interno', 'sistema_externo', 'importacao_csv')),
    external_ref TEXT,
    cash_session_id INTEGER REFERENCES cash_sessions(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    payment_method_id INTEGER NOT NULL REFERENCES payment_methods(id),
    gross_cents INTEGER NOT NULL CHECK (gross_cents >= 0),
    discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
    net_cents INTEGER NOT NULL CHECK (net_cents >= 0),
    cmv_cents INTEGER CHECK (cmv_cents IS NULL OR cmv_cents >= 0),
    tax_regime_snapshot TEXT NOT NULL,
    tax_estimated_cents INTEGER NOT NULL DEFAULT 0 CHECK (tax_estimated_cents >= 0),
    payment_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (payment_fee_cents >= 0),
    net_settlement_cents INTEGER NOT NULL DEFAULT 0 CHECK (net_settlement_cents >= 0),
    cash_received_cents INTEGER,
    change_cents INTEGER NOT NULL DEFAULT 0 CHECK (change_cents >= 0),
    status TEXT NOT NULL DEFAULT 'concluida' CHECK (status IN ('concluida', 'cancelada')),
    cancel_reason TEXT,
    cancelled_by INTEGER REFERENCES users(id),
    cancelled_at TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (company_id, idempotency_key),
    UNIQUE (company_id, external_ref)
  );

  CREATE TABLE IF NOT EXISTS sale_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    sale_id INTEGER NOT NULL REFERENCES sales(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    product_name TEXT NOT NULL,
    unit_type TEXT NOT NULL,
    lot_id INTEGER REFERENCES product_lots(id),
    lot_code TEXT,
    qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
    unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
    unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
    gross_cents INTEGER NOT NULL CHECK (gross_cents >= 0),
    discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
    net_cents INTEGER NOT NULL CHECK (net_cents >= 0),
    tax_rule_name TEXT NOT NULL,
    tax_rate_bps INTEGER NOT NULL CHECK (tax_rate_bps >= 0),
    tax_amount_cents INTEGER NOT NULL CHECK (tax_amount_cents >= 0),
    return_condition TEXT CHECK (return_condition IN ('integra', 'avariada', 'vencida'))
  );

  CREATE TABLE IF NOT EXISTS sale_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    sale_id INTEGER NOT NULL REFERENCES sales(id),
    payment_method_id INTEGER NOT NULL REFERENCES payment_methods(id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
    net_cents INTEGER NOT NULL DEFAULT 0 CHECK (net_cents >= 0),
    settlement_days INTEGER NOT NULL DEFAULT 0 CHECK (settlement_days >= 0),
    cash_received_cents INTEGER,
    change_cents INTEGER NOT NULL DEFAULT 0 CHECK (change_cents >= 0),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS financial_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    transaction_type TEXT NOT NULL CHECK (transaction_type IN ('receita', 'despesa')),
    is_operational INTEGER NOT NULL DEFAULT 1 CHECK (is_operational IN (0, 1)),
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    UNIQUE (company_id, name, transaction_type)
  );

  CREATE TABLE IF NOT EXISTS accounts_receivable (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    sale_id INTEGER UNIQUE REFERENCES sales(id),
    payment_method_id INTEGER REFERENCES payment_methods(id),
    description TEXT NOT NULL,
    gross_amount_cents INTEGER NOT NULL CHECK (gross_amount_cents >= 0),
    fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
    net_amount_cents INTEGER NOT NULL CHECK (net_amount_cents >= 0),
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'recebido', 'cancelado')),
    settled_at TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS accounts_payable (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    supplier_id INTEGER REFERENCES suppliers(id),
    category TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    due_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'pago', 'cancelado')),
    paid_at TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS external_integrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    system_name TEXT NOT NULL,
    endpoint_url TEXT,
    api_key_hash TEXT NOT NULL UNIQUE,
    key_prefix TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo', 'inativo')),
    last_sync_at TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS import_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    filename TEXT NOT NULL,
    source_system TEXT NOT NULL,
    total_rows INTEGER NOT NULL DEFAULT 0,
    imported_rows INTEGER NOT NULL DEFAULT 0,
    duplicate_rows INTEGER NOT NULL DEFAULT 0,
    error_rows INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('concluido', 'parcial', 'falha')),
    summary_json TEXT NOT NULL DEFAULT '{}',
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS financial_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    financial_category_id INTEGER REFERENCES financial_categories(id),
    category TEXT NOT NULL,
    transaction_type TEXT NOT NULL CHECK (transaction_type IN ('receita', 'despesa')),
    origin TEXT NOT NULL CHECK (
      origin IN (
        'pdv_interno',
        'sistema_externo',
        'importacao_csv',
        'manual',
        'liquidacao_recebivel',
        'pagamento_conta',
        'estorno'
      )
    ),
    sale_id INTEGER UNIQUE REFERENCES sales(id),
    receivable_id INTEGER UNIQUE REFERENCES accounts_receivable(id),
    payable_id INTEGER UNIQUE REFERENCES accounts_payable(id),
    reversal_of_sale_id INTEGER UNIQUE REFERENCES sales(id),
    payment_method_id INTEGER REFERENCES payment_methods(id),
    description TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    fee_cents INTEGER NOT NULL DEFAULT 0,
    net_amount_cents INTEGER NOT NULL,
    cmv_cents INTEGER,
    tax_estimated_cents INTEGER,
    operation_date TEXT NOT NULL,
    due_date TEXT,
    settled_at TEXT,
    status TEXT NOT NULL DEFAULT 'liquidado' CHECK (status IN ('pendente', 'liquidado', 'estornado', 'cancelado')),
    external_ref TEXT,
    import_id INTEGER REFERENCES import_history(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (company_id, external_ref)
  );

  CREATE TABLE IF NOT EXISTS tax_estimates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    sale_id INTEGER REFERENCES sales(id),
    financial_transaction_id INTEGER REFERENCES financial_transactions(id),
    origin TEXT NOT NULL CHECK (origin IN ('pdv_interno', 'sistema_externo', 'importacao_csv', 'manual')),
    tax_regime TEXT NOT NULL,
    tax_rule_name TEXT NOT NULL,
    tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps >= 0),
    base_amount_cents INTEGER NOT NULL DEFAULT 0,
    estimated_tax_cents INTEGER NOT NULL DEFAULT 0,
    reference_date TEXT NOT NULL,
    notes TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    user_id INTEGER REFERENCES users(id),
    username TEXT NOT NULL,
    role_name TEXT NOT NULL,
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id TEXT,
    details TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS backup_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    filename TEXT NOT NULL,
    file_size_bytes INTEGER NOT NULL,
    backup_type TEXT NOT NULL CHECK (backup_type IN ('automatico', 'manual', 'pre_restauracao')),
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_companies_cnpj ON companies(cnpj);
  CREATE INDEX IF NOT EXISTS idx_company_users_lookup ON company_users(user_id, company_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_token ON user_sessions(token_hash);
  CREATE INDEX IF NOT EXISTS idx_products_company_barcode ON products(company_id, barcode);
  CREATE INDEX IF NOT EXISTS idx_lots_fefo ON product_lots(company_id, product_id, expiry_date, received_at);
  CREATE INDEX IF NOT EXISTS idx_sales_company_date ON sales(company_id, created_at, status);
  CREATE INDEX IF NOT EXISTS idx_fin_tx_company_date ON financial_transactions(company_id, operation_date, transaction_type, status);
  CREATE INDEX IF NOT EXISTS idx_tax_estimates_company_date ON tax_estimates(company_id, reference_date);
  CREATE INDEX IF NOT EXISTS idx_audit_company_date ON audit_logs(company_id, created_at DESC);
`;

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'multicompany_stockcontrol_schema',
    sql: V2_FULL_SCHEMA_SQL,
  },
];

export function runMigrations(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Detect legacy single-company v1 schema (had store_settings but no companies table)
  const hasCompanies = Boolean(
    db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='companies'`).get(),
  );
  const hasLegacyStoreSettings = Boolean(
    db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='store_settings'`).get(),
  );

  if (!hasCompanies && hasLegacyStoreSettings) {
    // Cleanly reset legacy v1 schema so v2 multi-company schema initializes cleanly
    db.pragma('foreign_keys = OFF');
    const allTables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
      .all() as { name: string }[];
    for (const t of allTables) {
      db.exec(`DROP TABLE IF EXISTS "${t.name}"`);
    }
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations')
    .all() as { version: number }[];
  const appliedSet = new Set(appliedRows.map((r) => r.version));

  for (const migration of MIGRATIONS) {
    if (!appliedSet.has(migration.version)) {
      const applyTx = db.transaction(() => {
        db.exec(migration.sql);
        db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(
          migration.version,
          migration.name,
        );
      });
      applyTx.immediate();
    }
  }
}
