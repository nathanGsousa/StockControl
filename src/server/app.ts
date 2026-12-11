import express from 'express';
import { openSqliteConnection } from './db/connection.ts';
import { runMigrations } from './db/migrations.ts';
import { ensureCoreReferenceData } from './db/seed.ts';
import { authRouter } from './routes/authRoutes.ts';
import { inventoryRouter } from './routes/inventoryRoutes.ts';
import { salesRouter } from './routes/salesRoutes.ts';
import { financeRouter } from './routes/financeRoutes.ts';
import { adminRouter } from './routes/adminRoutes.ts';

export function createApp(options: { dbPath?: string } = {}) {
  const db = openSqliteConnection(options.dbPath);
  runMigrations(db);
  ensureCoreReferenceData(db);

  const app = express();
  app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    if (process.env.NODE_ENV === 'production') {
      const proto = req.headers['x-forwarded-proto'];
      const host = req.headers.host || '';
      const isLocal = host.startsWith('localhost') || host.startsWith('127.0.0.1');
      if (proto === 'http' && !isLocal) {
        res.redirect(301, `https://${host}${req.originalUrl}`);
        return;
      }
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  app.use(express.json({ limit: '60mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/auth', authRouter);
  app.use('/api', financeRouter);
  app.use('/api', inventoryRouter);
  app.use('/api', salesRouter);
  app.use('/api', adminRouter);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Rota da API não encontrada.' });
  });

  app.use(
    (
      err: Error & { status?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error('Erro interno na API StockControl:', err);
      res.status(err.status || 500).json({
        error: 'Erro interno ao processar a solicitação.',
      });
    },
  );

  return app;
}
