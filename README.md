# StockControl — Gestão Integrada de Estoque, Vendas e Finanças (Multiempresa)

**Grupo:** Grupo 10  
**Integrantes:** Kayan Marques Barreto · Francivaldo Cabral de Andrade · Gabriele Trajano de Lima · Antônio Gabriel Lima de Oliveira · Letícia Lígia

Aplicação web responsiva destinada ao gerenciamento integrado de estoque, vendas e finanças de pequenos estabelecimentos comerciais, com suporte multiempresa isolado por **CNPJ** e duas modalidades operacionais configuráveis:

- **Gestão Integrada (`integrated`):** Controle completo de produtos (unidade, peso e volume com precisão em milésimos), importação em lote de produtos, lotes e fornecedores via **CSV e XLSX**, controle de validade (**FEFO** para perecíveis e **FIFO** para não perecíveis), bloqueio automático de lotes vencidos, ponto de venda (PDV) atômico com idempotência, fechamento de caixa físico, gestão financeira, estimativa tributária gerencial e painel analítico.
- **Gestão Exclusivamente Financeira (`finance_only`):** Voltada a estabelecimentos que já possuem sistema externo de estoque/PDV. Oculta os módulos internos de Estoque/PDV, bloqueia vendas internas no servidor e concentra receitas, despesas, contas a pagar/receber, fluxo de caixa, vendas externas (com CMV e imposto opcionais — sem inventar lucro quando o CMV não é informado), importação de planilhas **CSV e XLSX** com pré-visualização, modelos baixáveis e bloqueio de duplicidades, além de chaves de API para integração contínua via REST.

---

## 1. Tecnologias Utilizadas

- **Front-end:** React 19, TypeScript, Tailwind CSS v4, Lucide Icons, `jsPDF` + `jspdf-autotable`
- **Back-end:** Node.js, Express, TypeScript (`tsx`)
- **Banco de Dados:** SQLite (`better-sqlite3`) em modo `WAL`, `PRAGMA foreign_keys = ON`, migrações versionadas (`schema_migrations`) e backups consistentes online (`db.backup()`)
- **Segurança:** Hash `scrypt` com sal aleatório por usuário, sessões assinadas persistidas no banco com expiração e revogação explícita, bloqueio contra força bruta no login, RBAC aplicado no servidor, validação matemática dos 14 dígitos do CNPJ e isolamento estrito por `company_id`

---

## 2. Estrutura de Dados e Isolamento Multiempresa

O banco SQLite organiza todas as operações por `company_id` nas tabelas principais:

- **Empresas e Segurança:** `companies`, `company_settings`, `users`, `company_users`, `roles`, `permissions`, `role_permissions`, `user_sessions`, `login_attempts`, `audit_logs`
- **Estoque e Vendas (`integrated`):** `categories`, `suppliers`, `products`, `product_lots`, `stock_movements`, `sales`, `sale_items`, `sale_payments`, `payment_methods`, `cash_sessions`, `cash_movements`
- **Finanças, Tributos e Integrações:** `financial_categories`, `financial_transactions`, `accounts_payable`, `accounts_receivable`, `tax_rules`, `tax_estimates`, `external_integrations`, `import_history`, `backup_history`, `schema_migrations`

---

## 3. Principais Endpoints da API

- **Autenticação e Empresas:** `/api/auth/status`, `/api/auth/bootstrap-admin`, `/api/auth/register-company`, `/api/auth/login`, `/api/auth/logout`, `/api/auth/me`, `/api/auth/switch-company`, `/api/auth/change-password`
- **Estoque (`integrated`):** `/api/products` (`GET`, `POST`, `PUT`, `DELETE` apenas sem histórico), `/api/products/import/preview`, `/api/products/import/commit`, `/api/lots`, `/api/stock-losses`, `/api/stock-movements`, `/api/categories`, `/api/suppliers`, `/api/suppliers/import/preview`, `/api/suppliers/import/commit`
- **PDV e Caixa:** `/api/payment-methods`, `/api/cash-sessions`, `/api/sales`, `/api/sales/:id/cancel`
- **Finanças, Planilhas e Tributos:** `/api/dashboard`, `/api/finance/summary`, `/api/finance/transactions`, `/api/finance/revenues`, `/api/finance/expenses`, `/api/finance/external-sales`, `/api/finance/payables`, `/api/finance/receivables`, `/api/finance/margins`, `/api/finance/import/preview`, `/api/finance/import/commit`, `/api/finance/import/history`, `/api/import/template`, `/api/taxes`, `/api/taxes/estimates`, `/api/taxes/rules`, `/api/reports/export`
- **Integração Externa (API Key):** `POST /api/integrations/external-sales` (autenticado via cabeçalho `X-API-Key`)
- **Administração e Backups:** `/api/users`, `/api/roles`, `/api/settings`, `/api/integrations`, `/api/audit-logs`, `/api/backups`, `/api/demo/purge`

---

## 4. Instalação e Execução

1. **Instale as dependências:**
   ```bash
   npm install
   ```

2. **Configure as variáveis de ambiente (opcional):**
   Copie `.env.example` para `.env` e ajuste caso necessário:
   ```env
   SQLITE_DB_PATH="./data/stockcontrol.db"
   SESSION_SECRET="sua-chave-secreta"
   ```

3. **Execute em modo de desenvolvimento (porta 3000):**
   ```bash
   npm run dev
   ```

4. **Build e execução em produção:**
   ```bash
   npm run build
   npm start
   ```

5. **Execute a suíte de testes automatizados:**
   ```bash
   npm test
   ```

6. **Verificação de tipos:**
   ```bash
   npm run lint
   ```

---

## 5. Fórmulas Financeiras e Regras de Negócio

- **Faturamento Bruto:** Soma do valor bruto das vendas concluídas (internas ou externas) no período.
- **Faturamento após Descontos e Estornos:** $\text{Faturamento Bruto} - \text{Descontos Comerciais} - \text{Estornos do Período}$.
- **Receitas Efetivamente Recebidas:** Vendas em Dinheiro/Pix (liquidação imediata), liquidações efetivadas de cartões (`D+N`) e receitas avulsas/importadas, descontando estornos na data efetiva do cancelamento.
- **CMV (Custo das Mercadorias Vendidas):** No modo integrado, $\sum (\text{Quantidade baixada por lote} \times \text{Custo unitário histórico do lote})$. No modo exclusivamente financeiro, se nenhuma venda externa informar CMV, o sistema exibe **"Não disponível"** em vez de fabricar lucro fictício.
- **Lucro Bruto:** $\text{Faturamento Líquido} - \text{CMV}$ (quando disponível).
- **Resultado Líquido Estimado:** $\text{Lucro Bruto} - \text{Despesas Operacionais} - \text{Taxas Financeiras} - \text{Perdas de Estoque} - \text{Impostos Estimados}$.
- **Fluxo de Caixa:** $\text{Entradas Efetivamente Recebidas} - \text{Saídas Efetivamente Pagas}$. Suprimentos e sangrias são transferências internas de gaveta e **não** entram como despesas ou receitas.
- **Fechamento do Caixa Físico:** Contabiliza apenas espécie ($\text{Abertura} + \text{Vendas em Dinheiro} + \text{Suprimentos} - \text{Sangrias} - \text{Estornos em Dinheiro}$), apresentando Pix e Cartões separadamente.

---

## 6. Segurança, Persistência e Limitações do Ambiente

- **Cadastro Inicial do Administrador:** No primeiro acesso sem administrador cadastrado, a tela inicial protegida cria o primeiro administrador e a empresa principal (podendo opcionalmente ativar duas empresas de demonstração: `11.222.333/0001-81` integrada e `45.997.418/0001-53` exclusivamente financeira). Após esse primeiro registro em transação `BEGIN IMMEDIATE`, o endpoint `/api/auth/bootstrap-admin` é bloqueado permanentemente. Novas empresas isoladas são criadas por `/api/auth/register-company` com validação de CNPJ.
- **Persistência SQLite e Limitações de Hospedagem:** O arquivo SQLite é persistido em `SQLITE_DB_PATH` (padrão `./data/stockcontrol.db`) com `WAL` e sobrevive a reinicializações normais do processo Node.js. Em ambientes de contêiner com sistema de arquivos efêmero (sem volume persistente montado), uma recriação do contêiner reinicia o disco local; utilize volume persistente em produção e os backups consistentes (`.db`) para restauração.
- **Nota sobre Estimativa Tributária:** Os cálculos tributários seguem as alíquotas configuráveis por produto/regime ou informadas externamente para fins exclusivamente gerenciais, não substituindo a apuração fiscal oficial ou orientação contábil.
