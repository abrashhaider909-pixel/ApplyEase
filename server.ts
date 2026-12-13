import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import chatHandler from './api/chat.js';
import usersHandler from './api/users.js';
import supabaseAuthHandler from './api/supabase-auth.js';

const PORT = 3000;
const HOST = '0.0.0.0';
const isProd = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();

  // Server-side Gemini proxy endpoint (keeps API keys off the client)
  app.all('/api/chat', express.json({ limit: '1mb' }), (req, res, next) => {
    Promise.resolve(chatHandler(req, res)).catch(next);
  });
  app.all('/api/users', express.json({ limit: '1mb' }), (req, res, next) => {
    Promise.resolve(usersHandler(req, res)).catch(next);
  });
  app.all('/api/supabase-auth', express.json({ limit: '1mb' }), (req, res, next) => {
    Promise.resolve(supabaseAuthHandler(req, res)).catch(next);
  });

  if (isProd) {
    const distDir = path.resolve('dist');
    const indexFile = path.join(distDir, 'index.html');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output missing. Run `npm run build`.');
      }
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, HOST, () => {
    console.log(`[ApplyEase] Server listening on http://${HOST}:${PORT} (${isProd ? 'production' : 'development'})`);
  });
}

startServer().catch((err) => {
  console.error('[ApplyEase] Failed to start server:', err);
  process.exit(1);
});
