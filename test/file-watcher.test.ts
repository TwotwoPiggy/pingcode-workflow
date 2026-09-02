import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { TaskFileWatcher } from '../src/core/file-watcher.js';

describe('TaskFileWatcher 单元测试', () => {
  const testDir = path.resolve(process.cwd(), './.test_watcher_' + Date.now());
  let watcher: TaskFileWatcher;

  beforeEach(() => {
    if (!fs.existsSync(testDir)) {
      fs.mkdirSync(testDir, { recursive: true });
    }
    watcher = new TaskFileWatcher(testDir, 100);
  });

  afterEach(() => {
    watcher.stop();
    if (fs.existsSync(testDir)) {
      try {
        fs.rmSync(testDir, { recursive: true, force: true });
      } catch {}
    }
  });

  it('应该支持正确开启与停止监听', () => {
    expect(watcher.isActive()).toBe(false);
    watcher.start();
    expect(watcher.isActive()).toBe(true);
    watcher.stop();
    expect(watcher.isActive()).toBe(false);
  });

  it('应该捕获目录下的文件新增事件', async () => {
    watcher.start();

    let eventFired = false;
    watcher.onChange((event) => {
      if (event.filename === 'NEW_TASK.md') {
        eventFired = true;
      }
    });

    const pendingDir = path.join(testDir, 'pending');
    if (!fs.existsSync(pendingDir)) {
      fs.mkdirSync(pendingDir, { recursive: true });
    }

    fs.writeFileSync(path.join(pendingDir, 'NEW_TASK.md'), '# Test Task');

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(eventFired).toBe(true);
  });
});
