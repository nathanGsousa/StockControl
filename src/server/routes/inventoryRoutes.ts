import { Router } from 'express';
import { getDb, runInImmediateTransaction } from '../db/connection.ts';
import { requireAuth, requireModality, requirePermission, type AuthenticatedRequest } from '../middleware/auth.ts';
import {
  addProductLot,
  BusinessError,
  createProduct,
  deleteProductWithoutHistory,
  listProducts,
  listStockMovements,
  registerStockLoss,
  updateProduct,
} from '../services/inventoryService.ts';
import {
  commitProductsImport,
  commitSuppliersImport,
  previewProductsImport,
  previewSuppliersImport,
} from '../services/importService.ts';
import { logAudit } from '../services/auditService.ts';
import { PERMISSIONS } from '../../shared/permissions.ts';

export const inventoryRouter = Router();

inventoryRouter.use(['/products', '/lots', '/stock-losses', '/stock-movements', '/categories', '/suppliers'], requireAuth);

inventoryRouter.get('/products', requirePermission(PERMISSIONS.PRODUCTS_READ), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const includeInactive = req.query.includeInactive === 'true';
  const includeLots = req.query.includeLots !== 'false';
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const categoryId = req.query.categoryId ? Number(req.query.categoryId) : undefined;
  res.json({
    products: listProducts(db, req.companyId!, { includeInactive, includeLots, search, categoryId }),
  });
});

inventoryRouter.post('/products', requirePermission(PERMISSIONS.PRODUCTS_WRITE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const product = createProduct(db, req.user!, req.body);
    res.status(201).json({ product });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

inventoryRouter.put('/products/:id', requirePermission(PERMISSIONS.PRODUCTS_WRITE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const product = updateProduct(db, req.user!, Number(req.params.id), req.body);
    res.json({ product });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

inventoryRouter.delete('/products/:id', requirePermission(PERMISSIONS.PRODUCTS_DELETE), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    deleteProductWithoutHistory(db, req.user!, Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

inventoryRouter.post(
  '/products/import/preview',
  requireModality('integrated'),
  requirePermission(PERMISSIONS.PRODUCTS_WRITE),
  (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const { csv_text, file_base64, filename } = req.body || {};
      if (typeof csv_text !== 'string' && typeof file_base64 !== 'string') {
        res.status(400).json({ error: 'Envie um arquivo CSV/XLSX ou conteúdo CSV para pré-visualização.' });
        return;
      }
      res.json(
        previewProductsImport(db, req.companyId!, {
          csv_text: typeof csv_text === 'string' ? csv_text : undefined,
          file_base64: typeof file_base64 === 'string' ? file_base64 : undefined,
          filename: typeof filename === 'string' ? filename : undefined,
        }),
      );
    } catch (err) {
      const status = err instanceof BusinessError ? err.status : 400;
      res.status(status).json({ error: (err as Error).message });
    }
  },
);

inventoryRouter.post(
  '/products/import/commit',
  requireModality('integrated'),
  requirePermission(PERMISSIONS.PRODUCTS_WRITE),
  (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const { csv_text, file_base64, filename, source_system } = req.body || {};
      if (typeof csv_text !== 'string' && typeof file_base64 !== 'string') {
        res.status(400).json({ error: 'Envie um arquivo CSV/XLSX ou conteúdo CSV para importação.' });
        return;
      }
      const result = commitProductsImport(db, req.user!, {
        csv_text: typeof csv_text === 'string' ? csv_text : undefined,
        file_base64: typeof file_base64 === 'string' ? file_base64 : undefined,
        filename: typeof filename === 'string' ? filename : 'produtos.xlsx',
        source_system: typeof source_system === 'string' ? source_system : 'Estoque (Planilha)',
      });
      res.status(201).json(result);
    } catch (err) {
      const status = err instanceof BusinessError ? err.status : 400;
      res.status(status).json({ error: (err as Error).message });
    }
  },
);

inventoryRouter.post('/lots', requirePermission(PERMISSIONS.LOTS_ENTRY), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    const lot = addProductLot(db, req.user!, req.body);
    res.status(201).json({ lot });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

inventoryRouter.post('/stock-losses', requirePermission(PERMISSIONS.LOTS_ADJUST_LOSS), (req: AuthenticatedRequest, res) => {
  try {
    const db = getDb();
    registerStockLoss(db, req.user!, req.body);
    res.status(201).json({ ok: true });
  } catch (err) {
    const status = err instanceof BusinessError ? err.status : 400;
    res.status(status).json({ error: (err as Error).message });
  }
});

inventoryRouter.get('/stock-movements', requirePermission(PERMISSIONS.PRODUCTS_READ), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const limit = req.query.limit ? Math.min(500, Number(req.query.limit)) : 150;
  res.json({ movements: listStockMovements(db, req.companyId!, limit) });
});

inventoryRouter.get('/categories', requirePermission(PERMISSIONS.PRODUCTS_READ), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM categories WHERE company_id = ? AND active = 1 ORDER BY name ASC')
    .all(req.companyId!);
  res.json({ categories: rows });
});

inventoryRouter.post('/categories', requirePermission(PERMISSIONS.PRODUCTS_WRITE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const cid = req.companyId!;
  const { name, description } = req.body || {};
  if (typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'Nome da categoria é obrigatório.' });
    return;
  }
  try {
    const created = runInImmediateTransaction(db, () => {
      const info = db
        .prepare('INSERT INTO categories (company_id, name, description, active, is_demo) VALUES (?, ?, ?, 1, 0)')
        .run(cid, name.trim(), typeof description === 'string' ? description.trim() : null);
      logAudit(db, {
        companyId: cid,
        userId: req.user!.id,
        username: req.user!.username,
        roleName: req.user!.role_name,
        action: 'CREATE_CATEGORY',
        entity: 'categories',
        entityId: Number(info.lastInsertRowid),
        details: `Categoria criada: ${name.trim()}`,
      });
      return db.prepare('SELECT * FROM categories WHERE id = ?').get(info.lastInsertRowid);
    });
    res.status(201).json({ category: created });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

inventoryRouter.get('/suppliers', requirePermission(PERMISSIONS.SUPPLIERS_READ), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM suppliers WHERE company_id = ? ORDER BY active DESC, name ASC')
    .all(req.companyId!) as Record<string, unknown>[];
  res.json({
    suppliers: rows.map((r) => ({
      ...r,
      active: r.active === 1,
      is_demo: r.is_demo === 1,
    })),
  });
});

inventoryRouter.post('/suppliers', requirePermission(PERMISSIONS.SUPPLIERS_WRITE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const cid = req.companyId!;
  const { name, document, phone, email, address } = req.body || {};
  if (typeof name !== 'string' || !name.trim()) {
    res.status(400).json({ error: 'Nome do fornecedor é obrigatório.' });
    return;
  }
  const supplier = runInImmediateTransaction(db, () => {
    const info = db
      .prepare(
        `INSERT INTO suppliers (company_id, name, document, phone, email, address, active, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, 1, 0)`,
      )
      .run(
        cid,
        name.trim(),
        document?.trim() || null,
        phone?.trim() || null,
        email?.trim() || null,
        address?.trim() || null,
      );
    logAudit(db, {
      companyId: cid,
      userId: req.user!.id,
      username: req.user!.username,
      roleName: req.user!.role_name,
      action: 'CREATE_SUPPLIER',
      entity: 'suppliers',
      entityId: Number(info.lastInsertRowid),
      details: `Fornecedor cadastrado: ${name.trim()}`,
    });
    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(info.lastInsertRowid) as Record<
      string,
      unknown
    >;
  });
  res.status(201).json({
    supplier: { ...supplier, active: supplier.active === 1, is_demo: supplier.is_demo === 1 },
  });
});

inventoryRouter.put('/suppliers/:id', requirePermission(PERMISSIONS.SUPPLIERS_WRITE), (req: AuthenticatedRequest, res) => {
  const db = getDb();
  const cid = req.companyId!;
  const id = Number(req.params.id);
  const existing = db
    .prepare('SELECT * FROM suppliers WHERE id = ? AND company_id = ?')
    .get(id, cid) as Record<string, unknown> | undefined;
  if (!existing) {
    res.status(404).json({ error: 'Fornecedor não encontrado nesta empresa.' });
    return;
  }
  const { name, document, phone, email, address, active } = req.body || {};
  const updated = runInImmediateTransaction(db, () => {
    db.prepare(
      `UPDATE suppliers SET name = ?, document = ?, phone = ?, email = ?, address = ?, active = ? WHERE id = ? AND company_id = ?`,
    ).run(
      typeof name === 'string' && name.trim() ? name.trim() : existing.name,
      document !== undefined ? document?.trim() || null : existing.document,
      phone !== undefined ? phone?.trim() || null : existing.phone,
      email !== undefined ? email?.trim() || null : existing.email,
      address !== undefined ? address?.trim() || null : existing.address,
      active !== undefined ? (active ? 1 : 0) : existing.active,
      id,
      cid,
    );
    logAudit(db, {
      companyId: cid,
      userId: req.user!.id,
      username: req.user!.username,
      roleName: req.user!.role_name,
      action: 'UPDATE_SUPPLIER',
      entity: 'suppliers',
      entityId: id,
      details: `Fornecedor atualizado: ${name || existing.name}`,
    });
    return db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id) as Record<string, unknown>;
  });
  res.json({
    supplier: { ...updated, active: updated.active === 1, is_demo: updated.is_demo === 1 },
  });
});

inventoryRouter.post(
  '/suppliers/import/preview',
  requirePermission(PERMISSIONS.SUPPLIERS_WRITE),
  (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const { csv_text, file_base64, filename } = req.body || {};
      if (typeof csv_text !== 'string' && typeof file_base64 !== 'string') {
        res.status(400).json({ error: 'Envie um arquivo CSV/XLSX ou conteúdo CSV para pré-visualização.' });
        return;
      }
      res.json(
        previewSuppliersImport(db, req.companyId!, {
          csv_text: typeof csv_text === 'string' ? csv_text : undefined,
          file_base64: typeof file_base64 === 'string' ? file_base64 : undefined,
          filename: typeof filename === 'string' ? filename : undefined,
        }),
      );
    } catch (err) {
      const status = err instanceof BusinessError ? err.status : 400;
      res.status(status).json({ error: (err as Error).message });
    }
  },
);

inventoryRouter.post(
  '/suppliers/import/commit',
  requirePermission(PERMISSIONS.SUPPLIERS_WRITE),
  (req: AuthenticatedRequest, res) => {
    try {
      const db = getDb();
      const { csv_text, file_base64, filename, source_system } = req.body || {};
      if (typeof csv_text !== 'string' && typeof file_base64 !== 'string') {
        res.status(400).json({ error: 'Envie um arquivo CSV/XLSX ou conteúdo CSV para importação.' });
        return;
      }
      const result = commitSuppliersImport(db, req.user!, {
        csv_text: typeof csv_text === 'string' ? csv_text : undefined,
        file_base64: typeof file_base64 === 'string' ? file_base64 : undefined,
        filename: typeof filename === 'string' ? filename : 'fornecedores.xlsx',
        source_system: typeof source_system === 'string' ? source_system : 'Fornecedores (Planilha)',
      });
      res.status(201).json(result);
    } catch (err) {
      const status = err instanceof BusinessError ? err.status : 400;
      res.status(status).json({ error: (err as Error).message });
    }
  },
);
