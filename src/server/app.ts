import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { ConfigManager } from '../core/config.js';
import { PingCodeClient } from '../core/pingcode-api.js';
import { TaskStore } from '../core/task-store.js';
import { MarkdownEngine } from '../core/markdown-engine.js';
import { TaskScheduler } from '../core/scheduler.js';
import { ReleaseNotesGenerator } from '../core/release-notes.js';
import { createApiRouter } from './routes.js';

export function createApp(
  configManager: ConfigManager,
  client: PingCodeClient,
  taskStore: TaskStore,
  markdownEngine: MarkdownEngine,
  scheduler: TaskScheduler,
  releaseGen: ReleaseNotesGenerator
) {
  const app = express();

  app.use(cors());
  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // API 路由
  const apiRouter = createApiRouter(
    configManager,
    client,
    taskStore,
    markdownEngine,
    scheduler,
    releaseGen
  );
  app.use('/api', apiRouter);

  // 静态页面托管 (兼容开发环境与构建环境)
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  let uiPath = path.resolve(__dirname, '../ui');
  if (!fs.existsSync(path.join(uiPath, 'index.html'))) {
    uiPath = path.resolve(process.cwd(), 'src/ui');
  }
  app.use(express.static(uiPath));

  // SPA fallback
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) {
      return next();
    }
    res.sendFile(path.join(uiPath, 'index.html'));
  });

  return app;
}
