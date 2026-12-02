import { Router, Request, Response } from 'express';
import { execFile } from 'child_process';
import path from 'path';
import fs from 'fs';
import { ConfigManager } from '../core/config.js';
import { PingCodeClient } from '../core/pingcode-api.js';
import { TaskStore } from '../core/task-store.js';
import { MarkdownEngine } from '../core/markdown-engine.js';
import { TaskScheduler } from '../core/scheduler.js';
import { ReleaseNotesGenerator } from '../core/release-notes.js';
import { TaskWorkflowStatus } from '../core/types.js';

import { TaskFileWatcher } from '../core/file-watcher.js';
import { EventBroadcaster } from './events.js';
import { GitHelper } from '../core/git-helper.js';


export function createApiRouter(
  configManager: ConfigManager,
  client: PingCodeClient,
  taskStore: TaskStore,
  markdownEngine: MarkdownEngine,
  scheduler: TaskScheduler,
  releaseGen: ReleaseNotesGenerator,
  fileWatcher?: TaskFileWatcher,
  eventBroadcaster?: EventBroadcaster
): Router {
  const router = Router();

  const validStatuses: TaskWorkflowStatus[] = ['pending', 'in_progress', 'completed', 'archived'];


  // 1. 获取所有任务
  router.get('/tasks', (req: Request, res: Response) => {
    try {
      const tasks = taskStore.getAllTasks();
      const grouped = {
        pending: tasks.filter(t => t.status === 'pending'),
        in_progress: tasks.filter(t => t.status === 'in_progress'),
        completed: tasks.filter(t => t.status === 'completed'),
        archived: tasks.filter(t => t.status === 'archived'),
      };
      res.json({ success: true, tasks, grouped });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // 2. 触发即时同步拉取
  router.post('/tasks/sync', async (req: Request, res: Response) => {
    try {
      const result = await scheduler.syncNow();
      res.json({ success: true, result });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // 3. 状态流转
  router.post('/tasks/:id/transition', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const { targetStatus, syncToPingCode } = req.body as {
        targetStatus: TaskWorkflowStatus;
        syncToPingCode?: boolean;
      };

      if (!targetStatus || !validStatuses.includes(targetStatus)) {
        return res.status(400).json({
          success: false,
          error: `缺少或无效的 targetStatus 参数，支持的状态为: ${validStatuses.join(', ')}`,
        });
      }

      const updated = taskStore.transitionTask(id, targetStatus);
      let pingcodeSynced = false;

      // 如果需要回写状态到 PingCode
      const config = configManager.getConfig();
      if ((syncToPingCode || config.workflow.autoStatusTransition) && targetStatus === 'completed') {
        const targetPingCodeState = config.workflow.completedTargetStatus || '待部署';
        pingcodeSynced = await client.updateWorkItemState(updated.id, targetPingCodeState);
      }

      // 如果流转到 in_progress 且开启了自动唤起 VSCode
      if (targetStatus === 'in_progress' && config.workflow.openInVsCodeOnStart) {
        execFile('code', [updated.filePath], { shell: true }, err => {
          if (err) console.warn('[VSCode Open Warn]:', err.message);
        });
      }

      res.json({ success: true, task: updated, pingcodeSynced });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // 3.1 状态回滚 (快捷退回上一个阶段)
  router.post('/tasks/:id/rollback', async (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const found = taskStore.findTask(id);
      if (!found) {
        return res.status(404).json({ success: false, error: `任务 ${id} 不存在` });
      }

      const rollbackMap: Record<TaskWorkflowStatus, TaskWorkflowStatus | null> = {
        in_progress: 'pending',
        completed: 'in_progress',
        archived: 'completed',
        pending: null,
      };

      const targetStatus = rollbackMap[found.task.status];
      if (!targetStatus) {
        return res.status(400).json({ success: false, error: '当前状态已处于初始待办状态，无法继续回退' });
      }

      const updated = taskStore.transitionTask(id, targetStatus);
      res.json({ success: true, task: updated, previousStatus: found.task.status });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // 4. 在 VSCode 中打开
  router.post('/tasks/:id/open-vscode', (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const found = taskStore.findTask(id);
      if (!found) {
        return res.status(404).json({ success: false, error: `任务 ${id} 不存在` });
      }

      const winPath = path.resolve(found.fullPath);
      execFile('code', [winPath], { shell: true }, err => {
        if (err) {
          console.warn('[VSCode Open]', err.message);
        }
      });

      const vscodeUri = `vscode://file/${encodeURI(winPath.replace(/\\/g, '/'))}`;
      res.json({ success: true, filePath: winPath, vscodeUri });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // 5. 在系统资源管理器中打开定位
  router.post('/tasks/:id/open-dir', (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const found = taskStore.findTask(id);
      if (!found) {
        return res.status(404).json({ success: false, error: `任务 ${id} 不存在` });
      }

      const winPath = path.resolve(found.fullPath);
      if (process.platform === 'win32') {
        execFile('explorer.exe', [`/select,${winPath}`], err => {
          if (err) console.warn('[Explorer Open]', err.message);
        });
      } else if (process.platform === 'darwin') {
        execFile('open', ['-R', winPath], err => {
          if (err) console.warn('[Finder Open]', err.message);
        });
      } else {
        execFile('xdg-open', [path.dirname(winPath)], err => {
          if (err) console.warn('[File Manager Open]', err.message);
        });
      }

      res.json({ success: true, filePath: winPath });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // 6. 获取 Copilot / Qoder 一键复制 Prompt
  router.get('/tasks/:id/prompt', (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const found = taskStore.findTask(id);
      if (!found) {
        return res.status(404).json({ success: false, error: `任务 ${id} 不存在` });
      }

      const content = fs.readFileSync(found.fullPath, 'utf-8');
      const item: any = {
        identifier: found.task.identifier,
        title: found.task.title,
        type: found.task.type,
        priority: { name: found.task.priority },
        description: content,
      };

      const prompt = markdownEngine.generateCopyablePrompt(item, true);
      res.json({ success: true, prompt });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // 6.1 获取推荐的 Git 分支名与 Conventional Commit 规范
  router.get('/tasks/:id/git-info', (req: Request, res: Response) => {
    try {
      const { id } = req.params;
      const found = taskStore.findTask(id);
      if (!found) {
        return res.status(404).json({ success: false, error: `任务 ${id} 不存在` });
      }

      const gitInfo = GitHelper.getGitInfo(found.task);
      res.json({ success: true, gitInfo });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // 7.1 授权码模式 - 获取验证码图片
  router.get('/auth/captcha', async (req: Request, res: Response) => {
    try {
      const config = configManager.getConfig();
      const { teamDomain, baseUrl } = config.api;
      let loginBaseUrl: string;
      if (teamDomain && teamDomain.trim()) {
        const domain = teamDomain.trim().replace(/^https?:\/\//, '').replace(/\.pingcode\.com.*$/, '');
        loginBaseUrl = `https://${domain}.pingcode.com`;
      } else if (!baseUrl.includes('open.pingcode.com')) {
        loginBaseUrl = baseUrl;
      } else {
        loginBaseUrl = 'https://www.pingcode.com';
      }
      const captchaUrl = new URL('/api/typhon/passport/captcha?t=' + Date.now(), loginBaseUrl);
      // 代理获取验证码图片
      const resp = await fetch(captchaUrl.toString(), {
        headers: {
          'Accept': 'image/svg+xml,image/*;q=0.8,*/*;q=0.5',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        },
      });
      const contentType = resp.headers.get('content-type') || 'image/svg+xml';
      const setCookie = resp.headers.get('set-cookie') || '';
      const body = await resp.text();
      // 将 cookie 通过 header 传回，前端在登录时带回
      res.setHeader('Content-Type', contentType);
      if (setCookie) {
        res.setHeader('X-Captcha-Cookie', setCookie);
      }
      res.send(body);
    } catch (err) {
      res.status(500).json({ success: false, message: `获取验证码失败: ${(err as Error).message}` });
    }
  });

  // 7.2 授权码模式 - 登录
  router.post('/auth/login', async (req: Request, res: Response) => {
    try {
      const loginConfig = req.body && Object.keys(req.body).length > 0 ? req.body : undefined;
      // 如果密码保持掩码，则用原配置的密码
      if (loginConfig?.api?.password && loginConfig.api.password.includes('****')) {
        const current = configManager.getConfig();
        loginConfig.api.password = current.api.password;
      }
      // 从请求中提取验证码和验证码 cookie
      const captchaCode = req.body?.captchaCode as string | undefined;
      const captchaCookie = req.body?.captchaCookie as string | undefined;
      const result = await client.loginWithAuthCode({
        ...loginConfig,
        captchaCode,
        captchaCookie,
      });

      // 如果登录成功，将缓存的 token 持久化到配置文件
      if (result.success) {
        const cached = client.getCachedTokens();
        const current = configManager.getConfig();
        configManager.saveConfig({
          api: {
            ...current.api,
            authMode: loginConfig?.api?.authMode || current.api.authMode,
            username: loginConfig?.api?.username || current.api.username,
            password: loginConfig?.api?.password || current.api.password,
            teamDomain: loginConfig?.api?.teamDomain || current.api.teamDomain,
            accessToken: cached.accessToken || '',
            refreshToken: cached.refreshToken || '',
            tokenExpiresAt: cached.tokenExpiresAt || 0,
          },
        });
      }

      res.json(result);
    } catch (err) {
      res.json({ success: false, message: (err as Error).message });
    }
  });

  // 7.2 配置管理

  router.get('/config', (req: Request, res: Response) => {
    const conf = configManager.getConfig();
    // 隐藏 secret 关键位
    const masked = {
      ...conf,
      api: {
        ...conf.api,
        clientSecret: conf.api.clientSecret ? `${conf.api.clientSecret.substring(0, 4)}****` : '',
        password: conf.api.password ? `${conf.api.password.substring(0, 2)}****` : '',
        accessToken: conf.api.accessToken ? `${conf.api.accessToken.substring(0, 6)}****` : '',
        refreshToken: conf.api.refreshToken ? `${conf.api.refreshToken.substring(0, 6)}****` : '',
      },
    };
    res.json({ success: true, config: masked });
  });

  router.post('/config', (req: Request, res: Response) => {
    try {
      const newConfig = req.body;
      const current = configManager.getConfig();
      // 如果前端没有修改 secret (保持了掩码)，则保留原来的 secret
      if (newConfig.api?.clientSecret && newConfig.api.clientSecret.includes('****')) {
        newConfig.api.clientSecret = current.api.clientSecret;
      }
      // 如果前端没有修改 password (保持了掩码)，则保留原来的 password
      if (newConfig.api?.password && newConfig.api.password.includes('****')) {
        newConfig.api.password = current.api.password;
      }
      // 保留原有的 token 缓存信息
      if (newConfig.api && !newConfig.api.accessToken && current.api.accessToken) {
        newConfig.api.accessToken = current.api.accessToken;
      }
      if (newConfig.api && !newConfig.api.refreshToken && current.api.refreshToken) {
        newConfig.api.refreshToken = current.api.refreshToken;
      }
      if (newConfig.api && !newConfig.api.tokenExpiresAt && current.api.tokenExpiresAt) {
        newConfig.api.tokenExpiresAt = current.api.tokenExpiresAt;
      }

      const saved = configManager.saveConfig(newConfig);
      client.updateConfig(saved);
      if (newConfig.workflow?.taskDir) {
        taskStore.updateBaseDir(
          newConfig.workflow.taskDir,
          saved.workflow?.downloadAssets,
          saved.port,
          saved.workflow?.maxAttachmentSizeMB
        );
        if (fileWatcher) {
          fileWatcher.updateBaseDir(newConfig.workflow.taskDir);
        }
      }
      // 即使没有修改 taskDir，也要更新 downloadAssets、port 和 maxAttachmentSizeMB
      if (
        saved.workflow?.downloadAssets !== undefined ||
        saved.port !== undefined ||
        saved.workflow?.maxAttachmentSizeMB !== undefined
      ) {
        taskStore.updateBaseDir(
          saved.workflow?.taskDir || './.tasks',
          saved.workflow?.downloadAssets,
          saved.port,
          saved.workflow?.maxAttachmentSizeMB
        );
      }
      if (saved.workflow?.enableFileWatcher !== undefined && fileWatcher) {
        if (saved.workflow.enableFileWatcher) {
          fileWatcher.start();
        } else {
          fileWatcher.stop();
        }
      }
      if (saved.pollIntervalMinutes !== undefined) {
        scheduler.startPolling(saved.pollIntervalMinutes);
      }

      res.json({ success: true, config: saved });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // 8. 连通性测试 (支持无副作用传入临时表单配置测试)
  router.post('/config/test', async (req: Request, res: Response) => {
    try {
      let testPayload = req.body && Object.keys(req.body).length > 0 ? req.body : undefined;
      if (testPayload?.api?.clientSecret && testPayload.api.clientSecret.includes('****')) {
        const current = configManager.getConfig();
        testPayload = {
          ...testPayload,
          api: {
            ...testPayload.api,
            clientSecret: current.api.clientSecret,
          },
        };
      }
      if (testPayload?.api?.password && testPayload.api.password.includes('****')) {
        const current = configManager.getConfig();
        testPayload = {
          ...testPayload,
          api: {
            ...testPayload.api,
            password: current.api.password,
          },
        };
      }
      const result = await client.testConnection(testPayload);
      res.json(result);
    } catch (err) {
      res.json({ success: false, message: (err as Error).message });
    }
  });

  // 9. SSE 实时推流
  router.get('/events', (req: Request, res: Response) => {
    if (eventBroadcaster) {
      eventBroadcaster.addClient(res);
    } else {
      res.status(503).json({ success: false, error: 'SSE events broadcaster not initialized' });
    }
  });

  // 10. 文件系统监听器状态与控制开关
  router.get('/watcher/status', (req: Request, res: Response) => {
    res.json({
      success: true,
      active: fileWatcher ? fileWatcher.isActive() : false,
      clientCount: eventBroadcaster ? eventBroadcaster.getClientCount() : 0,
    });
  });

  router.post('/watcher/toggle', (req: Request, res: Response) => {
    const { enabled } = req.body;
    if (fileWatcher) {
      if (enabled) {
        fileWatcher.start();
      } else {
        fileWatcher.stop();
      }
    }
    const current = configManager.getConfig();
    configManager.saveConfig({
      workflow: {
        ...current.workflow,
        enableFileWatcher: !!enabled,
      },
    });
    res.json({
      success: true,
      active: fileWatcher ? fileWatcher.isActive() : false,
    });
  });

  // 11. 轮询状态
  router.get('/sync/status', (req: Request, res: Response) => {
    res.json({ success: true, status: scheduler.getStatus() });
  });

  router.post('/sync/polling', (req: Request, res: Response) => {
    const { enabled, intervalMinutes } = req.body;
    if (enabled) {
      scheduler.startPolling(intervalMinutes);
    } else {
      scheduler.stopPolling();
    }
    res.json({ success: true, status: scheduler.getStatus() });
  });


  // 10. Release Notes
  router.get('/release/draft', (req: Request, res: Response) => {
    try {
      const version = (req.query.version as string) || 'v1.0.0';
      if (!/^v?[0-9a-zA-Z._-]+$/.test(version) || version.includes('..')) {
        return res.status(400).json({ success: false, error: '版本号格式不合法' });
      }
      const draft = releaseGen.generateDraft(version);
      res.json({ success: true, draft });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  router.post('/release/publish', (req: Request, res: Response) => {
    try {
      const { version = 'v1.0.0', saveToFile = true } = req.body;
      if (!/^v?[0-9a-zA-Z._-]+$/.test(version) || version.includes('..')) {
        return res.status(400).json({ success: false, error: '版本号格式不合法，仅支持字母、数字、点、下划线及短横线' });
      }

      const draft = releaseGen.generateDraft(version);

      if (saveToFile) {
        const releaseDir = path.resolve(process.cwd(), './releases');
        if (!fs.existsSync(releaseDir)) {
          fs.mkdirSync(releaseDir, { recursive: true });
        }
        const filePath = path.join(releaseDir, `RELEASE-${version}.md`);
        fs.writeFileSync(filePath, draft.markdownContent, 'utf-8');
      }

      const archiveResult = releaseGen.archiveCompletedTasks();
      res.json({ success: true, draft, archiveResult });
    } catch (err) {
      res.status(500).json({ success: false, error: (err as Error).message });
    }
  });

  // 9. 代理 PingCode 图片/附件资源（统一复用 PingCodeClient.fetchAsset，兼容企业令牌 public_image_token 与 302 跨域预签名）
  router.get('/proxy-asset', async (req: Request, res: Response) => {
    const rawUrl = (req.query.url as string || '').trim();
    if (!rawUrl) {
      res.status(400).json({ success: false, error: '缺少 url 参数' });
      return;
    }

    if (!/^https?:\/\//i.test(rawUrl) && !rawUrl.startsWith('/')) {
      res.status(400).json({ success: false, error: '不支持的 url 协议' });
      return;
    }

    try {
      const config = configManager.getConfig();
      let publicImageToken = (req.query.token as string || '').trim() || undefined;
      const taskId = (req.query.taskId as string || '').trim() || undefined;

      if (!publicImageToken && taskId && (config.api.authMode || 'client_credentials') === 'client_credentials') {
        try {
          const detail = await client.getWorkItemDetail(taskId);
          publicImageToken = detail.public_image_token;
        } catch {
          // 忽略补查失败，交由 fetchAsset 兜底处理
        }
      }

      const fetched = await client.fetchAsset(rawUrl, { publicImageToken });
      if (!fetched) {
        res.status(404).send('Not Found');
        return;
      }

      res.setHeader('Content-Type', fetched.contentType || 'application/octet-stream');
      res.setHeader('Content-Length', String(fetched.buffer.length));
      res.setHeader('Cache-Control', 'public, max-age=86400');
      res.status(fetched.status || 200).send(fetched.buffer);
    } catch (err) {
      console.error(`[ProxyAsset] 代理异常: ${rawUrl}`, err);
      res.status(502).json({ success: false, error: (err as Error).message });
    }
  });

  return router;
}

