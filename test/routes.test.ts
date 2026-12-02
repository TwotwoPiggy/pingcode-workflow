import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { createApp } from '../src/server/app.js';
import { ConfigManager } from '../src/core/config.js';
import { PingCodeClient } from '../src/core/pingcode-api.js';
import { TaskStore } from '../src/core/task-store.js';
import { MarkdownEngine } from '../src/core/markdown-engine.js';
import { TaskScheduler } from '../src/core/scheduler.js';
import { ReleaseNotesGenerator } from '../src/core/release-notes.js';

describe('Server API Routes & Security', () => {
  const testTaskDir = path.resolve(process.cwd(), './.test_routes_tasks_' + Date.now());
  const testConfigPath = path.resolve(process.cwd(), './.test_routes_config_' + Date.now() + '.json');

  let server: any;
  let baseUrl: string;

  beforeEach(async () => {
    const configManager = new ConfigManager(testConfigPath);
    configManager.saveConfig({
      mockMode: true,
      workflow: {
        taskDir: testTaskDir,
        completedTargetStatus: '待部署',
        autoStatusTransition: false,
        openInVsCodeOnStart: false,
      },
    });

    const client = new PingCodeClient(configManager.getConfig());
    const markdownEngine = new MarkdownEngine();
    const taskStore = new TaskStore(configManager.getConfig(), markdownEngine);
    const scheduler = new TaskScheduler(configManager, client, taskStore);
    const releaseGen = new ReleaseNotesGenerator(taskStore);

    const app = createApp(
      configManager,
      client,
      taskStore,
      markdownEngine,
      scheduler,
      releaseGen
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(resolve));
    }
    if (fs.existsSync(testTaskDir)) {
      try {
        fs.rmSync(testTaskDir, { recursive: true, force: true });
      } catch {}
    }
    if (fs.existsSync(testConfigPath)) {
      try {
        fs.unlinkSync(testConfigPath);
      } catch {}
    }
  });

  it('GET /api/tasks should return empty groups initially', async () => {
    const res = await fetch(`${baseUrl}/api/tasks`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.grouped.pending).toEqual([]);
    expect(json.grouped.in_progress).toEqual([]);
  });

  it('POST /api/tasks/sync should populate pending tasks in mock mode', async () => {
    const res = await fetch(`${baseUrl}/api/tasks/sync`, { method: 'POST' });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.result.created).toBeGreaterThan(0);

    const tasksRes = await fetch(`${baseUrl}/api/tasks`);
    const tasksJson = await tasksRes.json();
    expect(tasksJson.grouped.pending.length).toBeGreaterThan(0);
  });

  it('POST /api/tasks/:id/transition should reject invalid targetStatus', async () => {
    await fetch(`${baseUrl}/api/tasks/sync`, { method: 'POST' });

    const res = await fetch(`${baseUrl}/api/tasks/DEV-101/transition`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetStatus: 'invalid_hacked_status' }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toContain('缺少或无效的 targetStatus');
  });

  it('POST /api/release/publish should reject path traversal in version', async () => {
    const res = await fetch(`${baseUrl}/api/release/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: '../../dangerous_path' }),
    });

    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toContain('版本号格式不合法');
  });

  it('POST /api/config/test should support transient test without modifying saved config', async () => {
    const res = await fetch(`${baseUrl}/api/config/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mockMode: true,
      }),
    });

    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
  });

  it('GET /api/tasks/:id/git-info should return branch and commit templates', async () => {
    await fetch(`${baseUrl}/api/tasks/sync`, { method: 'POST' });

    const res = await fetch(`${baseUrl}/api/tasks/DEV-101/git-info`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.gitInfo.branchType).toBe('fix');
    expect(json.gitInfo.checkoutCommand).toContain('git checkout -b fix/DEV-101-');
    expect(json.gitInfo.commitMessage).toContain('[DEV-101]');
  });

  it('should return 404 JSON for non-existent API routes', async () => {
    const res = await fetch(`${baseUrl}/api/unknown_endpoint`);
    expect(res.status).toBe(404);
    const json = await res.json();
    expect(json.success).toBe(false);
  });

  it('GET /api/tasks/:id/prompt should preserve localized asset markdown paths', async () => {
    await fetch(`${baseUrl}/api/tasks/sync`, { method: 'POST' });

    const res = await fetch(`${baseUrl}/api/tasks/DEV-101/prompt`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.success).toBe(true);
    expect(json.prompt).toContain('../assets/DEV-101/att_1_oauth-timeout-screenshot.png');
    expect(json.prompt).not.toContain('workflow_status:');
  });

  it('GET /api/proxy-asset should validate protocol and serve asset bytes via fetchAsset', async () => {
    const badRes = await fetch(`${baseUrl}/api/proxy-asset?url=${encodeURIComponent('file:///etc/passwd')}`);
    expect(badRes.status).toBe(400);

    const okRes = await fetch(
      `${baseUrl}/api/proxy-asset?url=${encodeURIComponent('https://atlas.pingcode.com/files/public/mock-123')}`
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('content-type')).toContain('image/png');
  });
});

