export type UnitType = 'UN' | 'KG' | 'G' | 'L' | 'ML';

export type RoleSlug = 'admin' | 'cashier';

export type TaxRegime = 'simples_nacional' | 'lucro_presumido' | 'personalizado';

export type CompanyModality = 'integrated' | 'finance_only';

export type ReturnCondition = 'integra' | 'avariada' | 'vencida';

export type TransactionOrigin =
  | 'pdv_interno'
  | 'sistema_externo'
  | 'importacao_csv'
  | 'manual'
  | 'liquidacao_recebivel'
  | 'pagamento_conta'
  | 'estorno';

export interface Company {
  id: number;
  cnpj: string;
  cnpj_formatted: string;
  legal_name: string;
  trade_name: string;
  address: string;
  phone: string;
  email: string;
  tax_regime: TaxRegime;
  modality: CompanyModality;
  active: boolean;
  is_demo: boolean;
  created_at: string;
}

export interface UserCompanyMembership {
  company_id: number;
  cnpj: string;
  cnpj_formatted: string;
  trade_name: string;
  legal_name: string;
  modality: CompanyModality;
  role_slug: RoleSlug;
  role_name: string;
}

export interface UserPublic {
  id: number;
  username: string;
  full_name: string;
  company_id: number;
  company_cnpj: string;
  company_trade_name: string;
  company_legal_name: string;
  company_modality: CompanyModality;
  role_id: number;
  role_slug: RoleSlug;
  role_name: string;
  active: boolean;
  created_at: string;
  permissions: string[];
  companies?: UserCompanyMembership[];
}

export interface Category {
  id: number;
  company_id: number;
  name: string;
  description: string | null;
  active: boolean;
}

export interface Supplier {
  id: number;
  company_id: number;
  name: string;
  document: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  active: boolean;
  is_demo: boolean;
}

export interface TaxRule {
  id: number;
  company_id: number;
  name: string;
  description: string | null;
  icms_bps: number;
  pis_bps: number;
  cofins_bps: number;
  extra_bps: number;
  total_bps: number;
  active: boolean;
}

export interface TaxEstimate {
  id: number;
  company_id: number;
  sale_id: number | null;
  financial_transaction_id: number | null;
  origin: 'pdv_interno' | 'sistema_externo' | 'importacao_csv' | 'manual';
  tax_regime: TaxRegime;
  tax_rule_name: string;
  tax_rate_bps: number;
  base_amount_cents: number;
  estimated_tax_cents: number;
  reference_date: string;
  notes: string | null;
  created_at: string;
}

export interface ProductLot {
  id: number;
  company_id: number;
  product_id: number;
  lot_code: string;
  expiry_date: string | null;
  qty_milli: number;
  initial_qty_milli: number;
  unit_cost_cents: number;
  received_at: string;
  supplier_id: number | null;
  supplier_name?: string | null;
  is_expired?: boolean;
  is_near_expiry?: boolean;
}

export interface Product {
  id: number;
  company_id: number;
  sku: string;
  barcode: string | null;
  name: string;
  description: string | null;
  category_id: number;
  category_name?: string;
  supplier_id: number | null;
  supplier_name?: string | null;
  tax_rule_id: number;
  tax_rule_name?: string;
  tax_rule_bps?: number;
  unit_type: UnitType;
  allows_fraction: boolean;
  has_expiry: boolean;
  cost_price_cents: number;
  sale_price_cents: number;
  min_stock_milli: number;
  available_qty_milli: number;
  expired_qty_milli: number;
  nearest_expiry: string | null;
  has_history?: boolean;
  active: boolean;
  is_demo: boolean;
  lots?: ProductLot[];
}

export interface StockMovement {
  id: number;
  company_id: number;
  product_id: number;
  product_name?: string;
  unit_type?: UnitType;
  lot_id: number | null;
  lot_code?: string | null;
  movement_type:
    | 'entrada'
    | 'saida_venda'
    | 'perda'
    | 'avaria'
    | 'vencido'
    | 'estorno_integro'
    | 'estorno_avariado'
    | 'estorno_vencido';
  qty_milli: number;
  unit_cost_cents: number;
  total_cost_cents: number;
  reason: string | null;
  reference_type: string | null;
  reference_id: number | null;
  user_id: number;
  username?: string;
  created_at: string;
}

export interface PaymentMethod {
  id: number;
  company_id: number;
  code: string;
  name: string;
  fee_bps: number;
  settlement_days: number;
  is_physical_cash: boolean;
  active: boolean;
}

export interface CashSessionMovement {
  id: number;
  company_id: number;
  cash_session_id: number;
  movement_type: 'suprimento' | 'sangria';
  amount_cents: number;
  notes: string | null;
  user_id: number;
  username?: string;
  created_at: string;
}

export interface CashSession {
  id: number;
  company_id: number;
  user_id: number;
  username?: string;
  full_name?: string;
  status: 'aberto' | 'fechado';
  opening_balance_cents: number;
  expected_cash_cents: number;
  counted_cash_cents: number | null;
  difference_cents: number | null;
  cash_sales_cents: number;
  pix_sales_cents: number;
  debit_sales_cents: number;
  credit_sales_cents: number;
  suprimentos_cents: number;
  sangrias_cents: number;
  cash_refunds_cents: number;
  notes: string | null;
  opened_at: string;
  closed_at: string | null;
  movements?: CashSessionMovement[];
}

export interface SaleItem {
  id: number;
  company_id: number;
  sale_id: number;
  product_id: number;
  product_name: string;
  unit_type: UnitType;
  lot_id: number | null;
  lot_code: string | null;
  qty_milli: number;
  unit_price_cents: number;
  unit_cost_cents: number;
  gross_cents: number;
  discount_cents: number;
  net_cents: number;
  tax_rule_name: string;
  tax_rate_bps: number;
  tax_amount_cents: number;
  return_condition: ReturnCondition | null;
}

export interface SalePayment {
  id: number;
  company_id: number;
  sale_id: number;
  payment_method_id: number;
  payment_method_name?: string;
  payment_method_code?: string;
  amount_cents: number;
  fee_cents: number;
  net_cents: number;
  settlement_days: number;
  cash_received_cents: number | null;
  change_cents: number;
  created_at: string;
}

export interface Sale {
  id: number;
  company_id: number;
  idempotency_key: string;
  source_type: 'pdv_interno' | 'sistema_externo' | 'importacao_csv';
  external_ref: string | null;
  cash_session_id: number | null;
  user_id: number;
  operator_name?: string;
  payment_method_id: number;
  payment_method_name?: string;
  payment_method_code?: string;
  gross_cents: number;
  discount_cents: number;
  net_cents: number;
  cmv_cents: number | null;
  tax_regime_snapshot: TaxRegime;
  tax_estimated_cents: number;
  payment_fee_cents: number;
  net_settlement_cents: number;
  cash_received_cents: number | null;
  change_cents: number;
  status: 'concluida' | 'cancelada';
  cancel_reason: string | null;
  cancelled_at: string | null;
  cancelled_by_name?: string | null;
  created_at: string;
  items?: SaleItem[];
  payments?: SalePayment[];
}

export interface FinancialCategory {
  id: number;
  company_id: number;
  name: string;
  transaction_type: 'receita' | 'despesa';
  is_operational: boolean;
  active: boolean;
}

export interface FinancialTransaction {
  id: number;
  company_id: number;
  financial_category_id: number | null;
  category: string;
  transaction_type: 'receita' | 'despesa';
  origin: TransactionOrigin;
  sale_id: number | null;
  receivable_id: number | null;
  payable_id: number | null;
  reversal_of_sale_id: number | null;
  payment_method_id: number | null;
  payment_method_name?: string | null;
  description: string;
  amount_cents: number;
  fee_cents: number;
  net_amount_cents: number;
  cmv_cents: number | null;
  tax_estimated_cents: number | null;
  operation_date: string;
  due_date: string | null;
  settled_at: string | null;
  status: 'pendente' | 'liquidado' | 'estornado' | 'cancelado';
  external_ref: string | null;
  import_id: number | null;
  user_id: number;
  created_by_name?: string;
  created_by_username?: string;
  created_by_role_name?: string | null;
  created_by_role_slug?: RoleSlug | null;
  sale_operator_name?: string | null;
  sale_operator_username?: string | null;
  sale_operator_role_name?: string | null;
  sale_operator_role_slug?: RoleSlug | null;
  is_demo: boolean;
  created_at: string;
}

export interface AccountPayable {
  id: number;
  company_id: number;
  description: string;
  supplier_id: number | null;
  supplier_name?: string | null;
  category: string;
  amount_cents: number;
  due_date: string;
  status: 'pendente' | 'pago' | 'cancelado';
  paid_at: string | null;
}

export interface AccountReceivable {
  id: number;
  company_id: number;
  sale_id: number | null;
  payment_method_id: number | null;
  payment_method_name?: string | null;
  sale_operator_name?: string | null;
  sale_operator_username?: string | null;
  sale_operator_role_name?: string | null;
  sale_operator_role_slug?: RoleSlug | null;
  description: string;
  gross_amount_cents: number;
  fee_cents: number;
  net_amount_cents: number;
  due_date: string;
  status: 'pendente' | 'recebido' | 'cancelado';
  settled_at: string | null;
}

export interface CompanySettings {
  id: number;
  company_id: number;
  alert_days_before_expiry: number;
  operator_max_discount_bps: number;
  tax_regime: TaxRegime;
  simples_das_bps: number;
  presumido_irpj_csll_bps: number;
  backup_interval_hours: number;
  demo_mode: boolean;
  company: Company;
}

export interface ExternalIntegration {
  id: number;
  company_id: number;
  name: string;
  system_name: string;
  endpoint_url: string | null;
  key_prefix: string;
  status: 'ativo' | 'inativo';
  last_sync_at: string | null;
  created_at: string;
}

export interface ImportHistory {
  id: number;
  company_id: number;
  user_id: number;
  username?: string;
  filename: string;
  source_system: string;
  total_rows: number;
  imported_rows: number;
  duplicate_rows: number;
  error_rows: number;
  status: 'concluido' | 'parcial' | 'falha';
  summary_json: string;
  created_at: string;
}

export interface CsvImportPreviewRow {
  row_number: number;
  external_ref: string;
  operation_date: string;
  due_date: string | null;
  settled_at: string | null;
  transaction_type: 'receita' | 'despesa';
  is_external_sale: boolean;
  description: string;
  category: string;
  payment_method_code: string;
  amount_cents: number;
  discount_cents: number;
  fee_cents: number;
  cmv_cents: number | null;
  tax_estimated_cents: number | null;
  status: 'valido' | 'duplicado' | 'erro';
  reason: string | null;
}

export type ImportEntityType = 'financeiro' | 'produtos' | 'fornecedores';

export interface ProductImportPreviewRow {
  row_number: number;
  sku: string;
  barcode: string | null;
  name: string;
  description: string | null;
  category_name: string;
  supplier_name: string | null;
  tax_rule_name: string;
  unit_type: UnitType;
  allows_fraction: boolean;
  has_expiry: boolean;
  cost_price_cents: number;
  sale_price_cents: number;
  min_stock_milli: number;
  lot_code: string | null;
  lot_expiry_date: string | null;
  lot_qty_milli: number;
  lot_unit_cost_cents: number;
  action_type: 'create_product' | 'add_lot_existing';
  status: 'valido' | 'duplicado' | 'erro';
  reason: string | null;
}

export interface SupplierImportPreviewRow {
  row_number: number;
  name: string;
  document: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  status: 'valido' | 'duplicado' | 'erro';
  reason: string | null;
}

export interface AuditLog {
  id: number;
  company_id: number | null;
  user_id: number | null;
  username: string;
  role_name: string;
  action: string;
  entity: string;
  entity_id: string | null;
  details: string;
  created_at: string;
}

export interface FinancialSummary {
  modality: CompanyModality;
  period_start: string;
  period_end: string;
  total_sales_count: number;
  cancelled_sales_count: number;
  ticket_medio_cents: number;
  faturamento_bruto_cents: number;
  descontos_comerciais_cents: number;
  estornos_periodo_cents: number;
  faturamento_liquido_cents: number;
  receitas_recebidas_cents: number;
  outras_receitas_cents: number;
  cmv_cents: number | null;
  lucro_bruto_cents: number | null;
  despesas_operacionais_cents: number;
  taxas_pagamento_cents: number;
  perdas_estoque_cents: number;
  impostos_estimados_cents: number;
  resultado_liquido_estimado_cents: number | null;
  margem_liquida_percent: number | null;
  fluxo_caixa_entradas_cents: number;
  fluxo_caixa_saidas_cents: number;
  fluxo_caixa_saldo_cents: number;
  saldo_financeiro_cents: number;
  recebiveis_pendentes_cents: number;
  pagaveis_pendentes_cents: number;
}

export interface DashboardSeriesPoint {
  date_label: string;
  iso_date: string;
  faturamento_liquido_cents: number;
  receitas_recebidas_cents: number;
  despesas_totais_cents: number;
  fluxo_caixa_cents: number;
  resultado_liquido_cents: number;
}

export interface DashboardPayload {
  modality: CompanyModality;
  summary: FinancialSummary;
  total_products_count: number;
  unavailable_products_count: number;
  inventory_value_cents: number;
  stock_losses_qty_milli: number;
  stock_losses_value_cents: number;
  stock_status_breakdown: {
    ok_count: number;
    low_count: number;
    unavailable_count: number;
    expired_lots_count: number;
  };
  sales_by_payment_method: {
    payment_method_name: string;
    code: string;
    count: number;
    total_cents: number;
  }[];
  low_stock_products: Product[];
  near_expiry_lots: (ProductLot & { product_name: string; unit_type: UnitType; days_remaining: number })[];
  expired_lots: (ProductLot & { product_name: string; unit_type: UnitType })[];
  top_products: {
    product_id: number;
    product_name: string;
    unit_type: UnitType;
    total_qty_milli: number;
    total_revenue_cents: number;
    total_profit_cents: number;
  }[];
  series: DashboardSeriesPoint[];
}
