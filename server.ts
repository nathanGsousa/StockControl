import dotenv from 'dotenv';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createApp } from './src/server/app.ts';
import { startPeriodicBackupScheduler } from './src/server/services/backupService.ts';

dotenv.config();

if (!process.env.DEMO_SEED_PASSCODE && process.env.NODE_ENV !== 'production') {
  for (const envFile of ['.env', '.env.example']) {
    const fullPath = path.resolve(process.cwd(), envFile);
    if (fs.existsSync(fullPath)) {
      const parsed = dotenv.parse(fs.readFileSync(fullPath));
      const candidate = parsed.ADMIN_INITIAL_PASSCODE?.trim();
      if (candidate) {
        process.env.DEMO_SEED_PASSCODE = candidate;
        break;
      }
    }
  }
}

async function startServer() {
  const app = createApp();
  const port = 3000;

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build não encontrado.');
      }
    });
  }

  startPeriodicBackupScheduler();

  app.listen(port, '0.0.0.0', () => {
    console.log(`StockControl ativo na porta ${port}`);
  });
}

startServer().catch((err) => {
  console.error('Falha ao iniciar o servidor StockControl:', err);
  process.exit(1);
});
