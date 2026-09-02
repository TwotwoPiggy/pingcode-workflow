#!/usr/bin/env node
import { ConfigManager } from './core/config.js';
import { PingCodeClient } from './core/pingcode-api.js';
import { TaskStore } from './core/task-store.js';
import { MarkdownEngine } from './core/markdown-engine.js';
import { TaskScheduler } from './core/scheduler.js';
import { ReleaseNotesGenerator } from './core/release-notes.js';
import { createApp } from './server/app.js';
import open from 'open';

// 支持通过 `pingcode-devhub mcp` 快速启动 MCP Server
if (process.argv.includes('mcp')) {
  await import('./mcp/pingcode-mcp.js');
} else {
  bootstrap().catch(err => {
    console.error('❌ 启动失败:', err);
    process.exit(1);
  });
}

async function bootstrap() {
  console.log('\n⚡ 正在启动 PingCode DevHub (智能研发协同中枢)...');

  const configManager = new ConfigManager();
  const config = configManager.getConfig();

  const client = new PingCodeClient(config);
  const markdownEngine = new MarkdownEngine();
  const taskStore = new TaskStore(config, markdownEngine);
  const scheduler = new TaskScheduler(configManager, client, taskStore);
  const releaseGen = new ReleaseNotesGenerator(taskStore);

  // 启动后台定时轮询 (如果配置了 pollIntervalMinutes > 0)
  if (config.pollIntervalMinutes && config.pollIntervalMinutes > 0) {
    scheduler.startPolling(config.pollIntervalMinutes);
  } else {
    // 首次静默拉取一次
    scheduler.syncNow();
  }

  const app = createApp(
    configManager,
    client,
    taskStore,
    markdownEngine,
    scheduler,
    releaseGen
  );

  const port = config.port || 3780;
  const server = app.listen(port, async () => {
    const url = `http://localhost:${port}`;
    console.log(`\n======================================================`);
    console.log(`🚀 PingCode DevHub 控制台已成功启动！`);
    console.log(`🌐 访问地址: ${url}`);
    console.log(`📁 任务目录: ${config.workflow.taskDir}`);
    console.log(`🔌 MCP 服务命令: npm run mcp (可配置至 VSCode / Qoder)`);
    console.log(`======================================================\n`);

    // 自动打开默认浏览器
    if (process.env.NO_OPEN !== 'true' && process.env.NODE_ENV !== 'test') {
      try {
        await open(url);
      } catch (err) {
        console.log(`💡 请在浏览器中手动打开: ${url}`);
      }
    }
  });

  // 优雅退出处理
  const shutdown = () => {
    console.log('\n🛑 正在停止 PingCode DevHub 服务...');
    scheduler.stopPolling();
    server.close(() => {
      console.log('✅ 服务已安全关闭');
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch(err => {
  console.error('❌ 启动失败:', err);
  process.exit(1);
});
