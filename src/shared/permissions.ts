export const PERMISSIONS = {
  DASHBOARD_READ: 'dashboard:read',
  SALES_CREATE: 'sales:create',
  SALES_READ_OWN: 'sales:read_own',
  SALES_READ_ALL: 'sales:read_all',
  SALES_DISCOUNT_UNLIMITED: 'sales:discount_unlimited',
  SALES_CANCEL: 'sales:cancel',
  PRODUCTS_READ: 'products:read',
  PRODUCTS_WRITE: 'products:write',
  PRODUCTS_DELETE: 'products:delete',
  LOTS_ENTRY: 'lots:entry',
  LOTS_ADJUST_LOSS: 'lots:adjust_loss',
  CASH_OPEN_CLOSE_OWN: 'cash:open_close_own',
  CASH_READ_ALL: 'cash:read_all',
  FINANCE_READ_SUMMARY: 'finance:read_summary',
  FINANCE_READ_DETAILED: 'finance:read_detailed',
  FINANCE_WRITE: 'finance:write',
  FINANCE_IMPORT: 'finance:import',
  SUPPLIERS_READ: 'suppliers:read',
  SUPPLIERS_WRITE: 'suppliers:write',
  TAXES_READ: 'taxes:read',
  TAXES_CONFIGURE: 'taxes:configure',
  REPORTS_EXPORT: 'reports:export',
  USERS_MANAGE: 'users:manage',
  SETTINGS_MANAGE: 'settings:manage',
  INTEGRATIONS_MANAGE: 'integrations:manage',
  BACKUP_MANAGE: 'backup:manage',
  AUDIT_READ: 'audit:read',
  DEMO_PURGE: 'demo:purge',
} as const;

export type PermissionKey = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const PERMISSION_DESCRIPTIONS: Record<PermissionKey, string> = {
  [PERMISSIONS.DASHBOARD_READ]: 'Visualizar painel de indicadores',
  [PERMISSIONS.SALES_CREATE]: 'Registrar vendas no PDV e emitir comprovante',
  [PERMISSIONS.SALES_READ_OWN]: 'Consultar vendas do próprio operador',
  [PERMISSIONS.SALES_READ_ALL]: 'Consultar todo o histórico de vendas',
  [PERMISSIONS.SALES_DISCOUNT_UNLIMITED]: 'Aplicar descontos acima do limite do caixa',
  [PERMISSIONS.SALES_CANCEL]: 'Cancelar vendas (estorno único e triagem de devolução)',
  [PERMISSIONS.PRODUCTS_READ]: 'Consultar produtos, lotes e alertas de validade',
  [PERMISSIONS.PRODUCTS_WRITE]: 'Cadastrar, editar, inativar produtos e alterar preços',
  [PERMISSIONS.PRODUCTS_DELETE]: 'Excluir permanentemente produtos sem histórico',
  [PERMISSIONS.LOTS_ENTRY]: 'Registrar entradas de lotes de mercadorias',
  [PERMISSIONS.LOTS_ADJUST_LOSS]: 'Registrar perdas, avarias e vencimentos',
  [PERMISSIONS.CASH_OPEN_CLOSE_OWN]: 'Abrir, movimentar e fechar o próprio caixa',
  [PERMISSIONS.CASH_READ_ALL]: 'Consultar sessões de caixa de todos os operadores',
  [PERMISSIONS.FINANCE_READ_SUMMARY]: 'Visualizar resumo financeiro básico',
  [PERMISSIONS.FINANCE_READ_DETAILED]: 'Acessar módulo financeiro completo e margens',
  [PERMISSIONS.FINANCE_WRITE]: 'Lançar receitas, despesas, contas a pagar/receber e vendas externas',
  [PERMISSIONS.FINANCE_IMPORT]: 'Importar movimentações financeiras e vendas externas por CSV',
  [PERMISSIONS.SUPPLIERS_READ]: 'Consultar fornecedores',
  [PERMISSIONS.SUPPLIERS_WRITE]: 'Cadastrar e editar fornecedores',
  [PERMISSIONS.TAXES_READ]: 'Consultar estimativas tributárias',
  [PERMISSIONS.TAXES_CONFIGURE]: 'Configurar regime tributário e alíquotas',
  [PERMISSIONS.REPORTS_EXPORT]: 'Exportar relatórios em PDF e CSV',
  [PERMISSIONS.USERS_MANAGE]: 'Gerenciar usuários, perfis e revogar sessões',
  [PERMISSIONS.SETTINGS_MANAGE]: 'Alterar dados da empresa, modalidade e configurações gerais',
  [PERMISSIONS.INTEGRATIONS_MANAGE]: 'Gerenciar chaves e integrações externas por API',
  [PERMISSIONS.BACKUP_MANAGE]: 'Gerar e restaurar backups do banco de dados',
  [PERMISSIONS.AUDIT_READ]: 'Consultar histórico completo de auditoria',
  [PERMISSIONS.DEMO_PURGE]: 'Limpar dados de demonstração do sistema',
};

export const CASHIER_DEFAULT_PERMISSIONS: PermissionKey[] = [
  PERMISSIONS.DASHBOARD_READ,
  PERMISSIONS.SALES_CREATE,
  PERMISSIONS.SALES_READ_OWN,
  PERMISSIONS.PRODUCTS_READ,
  PERMISSIONS.CASH_OPEN_CLOSE_OWN,
  PERMISSIONS.FINANCE_READ_SUMMARY,
  PERMISSIONS.SUPPLIERS_READ,
  PERMISSIONS.TAXES_READ,
];

export const ADMIN_DEFAULT_PERMISSIONS: PermissionKey[] = Object.values(PERMISSIONS);

export function hasPermission(userPermissions: string[] | undefined, required: PermissionKey): boolean {
  if (!userPermissions) return false;
  return userPermissions.includes(required);
}
