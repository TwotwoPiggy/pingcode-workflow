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
import { TaskFileWatcher } from '../core/file-watcher.js';
import { EventBroadcaster } from './events.js';
import { createApiRouter } from './routes.js';


export function createApp(
  configManager: ConfigManager,
  client: PingCodeClient,
  taskStore: TaskStore,
  markdownEngine: MarkdownEngine,
  scheduler: TaskScheduler,
  releaseGen: ReleaseNotesGenerator,
  fileWatcher?: TaskFileWatcher,
  eventBroadcaster?: EventBroadcaster
) {
  const app = express();

  // 安全 CORS 配置：仅允许本地开发回环来源及同源请求
  app.use(cors({
    origin: (origin, callback) => {
      if (!origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
        callback(null, true);
      } else {
        callback(new Error('Blocked by CORS policy: Only local access is permitted.'));
      }
    },
    credentials: true,
  }));

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // API 路由
  const apiRouter = createApiRouter(
    configManager,
    client,
    taskStore,
    markdownEngine,
    scheduler,
    releaseGen,
    fileWatcher,
    eventBroadcaster
  );
  app.use('/api', apiRouter);


  // API 404 捕获 (防止落入 SPA fallback 返回 HTML)
  app.all('/api/*', (req, res) => {
    res.status(404).json({ success: false, error: `API endpoint ${req.method} ${req.path} not found` });
  });

  // 静态页面托管 (兼容开发环境与构建环境)
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  let uiPath = path.resolve(__dirname, '../ui');
  if (!fs.existsSync(path.join(uiPath, 'index.html'))) {
    uiPath = path.resolve(process.cwd(), 'src/ui');
  }
  app.use(express.static(uiPath));

  // SPA fallback
  app.get('*', (req, res, next) => {
    const indexPath = path.join(uiPath, 'index.html');
    if (fs.existsSync(indexPath)) {
      res.sendFile(indexPath);
    } else {
      res.status(404).send('PingCode DevHub UI assets not found.');
    }
  });

  // 全局异常捕获中间件
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error('[Server Global Error]:', err);
    if (res.headersSent) {
      return next(err);
    }
    res.status(err.status || 500).json({
      success: false,
      error: err.message || 'Internal Server Error',
    });
  });

  return app;
}

