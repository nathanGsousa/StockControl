# Guia do StockControl

O StockControl é um aplicativo web para acompanhar estoque, vendas e finanças. Ele reúne os dados de várias empresas em uma instalação e usa o CNPJ para identificar cada empresa. Os módulos disponíveis dependem do modo de operação da empresa ativa e das permissões do usuário.

## Rodar no Windows

1. Instale o Node.js 24 LTS, que inclui o npm.
2. Abra o PowerShell na pasta do projeto e execute:

   ```powershell
   npm.cmd install
   npm.cmd run dev
   ```

3. Abra <http://localhost:3000> e mantenha o terminal do servidor aberto durante o uso.
4. No primeiro acesso, cadastre o administrador e a empresa principal com um CNPJ válido. Se quiser explorar o sistema com dados fictícios, selecione a opção de carregar empresas demonstrativas durante o cadastro inicial.

O arquivo `.env` é opcional para uso local. O sistema cria o banco SQLite em `data/stockcontrol.db`. Para personalizar a configuração, copie `.env.example` para `.env`. Use `SQLITE_DB_PATH` para mudar o caminho do banco e `SESSION_SECRET` para manter estável a chave de assinatura das sessões entre reinicializações. O aplicativo funciona localmente sem chave do Gemini e sem um servidor de banco de dados separado.

## Modos de operação

| Modo | Quando usar | O que fica disponível |
| --- | --- | --- |
| Gestão Integrada | O estabelecimento usa o StockControl para registrar produtos e vender. | Estoque, lotes, PDV, caixa físico e financeiro. Ao concluir uma venda, o sistema baixa os produtos do estoque e registra os efeitos financeiros do pagamento. |
| Gestão Exclusivamente Financeira | O estabelecimento já registra as vendas em outro sistema. | Receitas, despesas, contas a pagar e receber, fluxo de caixa e vendas externas registradas manualmente, importadas ou recebidas por integração. O menu oculta Estoque e PDV. |

A empresa ativa aparece na interface. Usuários vinculados a mais de uma empresa podem alternar entre elas e consultar os dados da empresa selecionada.

## Funcionalidades por tela

| Tela | O que você pode fazer |
| --- | --- |
| **Dashboard** | Acompanhar indicadores de vendas, receitas, despesas e resultado no período. No modo integrado, consultar também informações de estoque e produtos mais vendidos. |
| **Estoque** | Cadastrar produtos e categorias, informar preço e estoque mínimo, registrar entradas por lote e consultar movimentações. É possível trabalhar com produtos por unidade, peso ou volume, registrar perdas e importar produtos e entradas de lotes. |
| **Vendas (PDV)** | Abrir caixa, montar o carrinho, aplicar descontos e registrar pagamentos. O caixa permite suprimento (entrada de dinheiro na gaveta), sangria (retirada) e fechamento com conferência do valor contado. O histórico permite consultar vendas e, com permissão, cancelá-las. |
| **Financeiro** | Lançar receitas e despesas, registrar vendas externas, acompanhar entradas e saídas, dar baixa em contas a pagar e a receber, importar lançamentos e consultar margens e estimativas de impostos. |
| **Fornecedores** | Cadastrar, editar, consultar e importar fornecedores. No estoque, os fornecedores podem ser associados aos produtos. |
| **Relatórios** | Selecionar um intervalo de datas e exportar relatórios em CSV ou PDF. |
| **Usuários** | Cadastrar usuários, gerenciar seus vínculos e perfis de acesso, ativar ou desativar acessos e revogar sessões. As permissões controlam tanto a exibição das telas quanto as operações aceitas pelo servidor. |
| **Configurações** | Ajustar parâmetros da empresa, configurar formas de pagamento, gerenciar chaves de integração, consultar a auditoria e administrar backups. Quando há dados demonstrativos, a tela oferece uma opção para removê-los. |

## Fluxos para experimentar

### Registrar uma venda no modo integrado

1. Em **Estoque**, cadastre um produto e registre a entrada de um lote com quantidade e custo. Informe a validade quando aplicável.
2. Em **Vendas (PDV)**, abra o caixa, adicione o produto ao carrinho e conclua a venda com a forma de pagamento escolhida.
3. Confira a baixa em **Estoque** e o lançamento em **Financeiro**. No fechamento do caixa, informe quanto dinheiro foi contado na gaveta.

Para perecíveis, o sistema prioriza os lotes que vencem primeiro (FEFO) e bloqueia a venda de lotes vencidos. Para os demais produtos, prioriza os lotes que entraram primeiro (FIFO). Dinheiro e Pix têm recebimento imediato. Pagamentos com prazo, como cartões configurados para liquidação futura, aparecem em contas a receber até a baixa. O fechamento da gaveta considera dinheiro em espécie.

### Registrar vendas de outro sistema

1. Em **Financeiro**, abra **Receitas e Vendas Externas** e registre uma venda manualmente, ou use a aba **Importação CSV / XLSX** para enviar várias linhas.
2. Na importação, escolha o tipo de lançamento, use o modelo correspondente e revise a prévia. O sistema sinaliza linhas inválidas e duplicadas antes da confirmação. O histórico financeiro mostra o resultado de cada importação.
3. Confira os valores no resumo financeiro e no fluxo de caixa. Informe o custo das mercadorias vendidas (CMV) quando tiver esse dado para que o sistema possa calcular o lucro correspondente.

Para integração contínua, um usuário autorizado pode criar uma chave em **Configurações**. O sistema externo envia vendas a `POST /api/integrations/external-sales` com a chave no cabeçalho `X-API-Key`.

## Como os dados circulam

- A interface em React envia os formulários e consultas à API em Express. O servidor valida as permissões, identifica a empresa ativa e grava os dados no SQLite.
- Uma venda interna reúne a baixa dos lotes, o registro dos pagamentos e os lançamentos financeiros na mesma transação. O custo histórico do lote é usado no cálculo do CMV.
- O faturamento acompanha as vendas do período. O fluxo de caixa acompanha as entradas e saídas efetivas, por isso uma venda no cartão pode afetar o faturamento hoje e o caixa em outra data. Suprimentos e sangrias movimentam a gaveta sem gerar receita ou despesa.
- As estimativas de impostos servem para acompanhamento gerencial. A tela **Impostos e Margens** reúne as regras tributárias e os valores estimados.
- Os dados ficam no arquivo SQLite entre reinicializações. Em **Configurações**, usuários autorizados podem gerar, baixar e restaurar backups. A restauração substitui o banco da instalação, que pode conter várias empresas.

Para consultar a estrutura do banco, as rotas da API e os comandos de testes e build, veja o [README técnico](README.md).
