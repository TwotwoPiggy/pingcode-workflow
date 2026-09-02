import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { TaskStore } from '../src/core/task-store.js';
import { ReleaseNotesGenerator } from '../src/core/release-notes.js';
import { MarkdownEngine } from '../src/core/markdown-engine.js';
import { DevHubConfig, PingCodeWorkItem } from '../src/core/types.js';

describe('ReleaseNotesGenerator 发版汇总测试', () => {
  const testTaskDir = './.test_release_tasks_' + Date.now();
  const testConfig: DevHubConfig = {
    api: { baseUrl: 'https://open.pingcode.com', clientId: 'test', clientSecret: 'test' },
    filter: {},
    workflow: { taskDir: testTaskDir, completedTargetStatus: '待部署', autoStatusTransition: false },
    pollIntervalMinutes: 0,
    port: 3780,
  };

  let store: TaskStore;
  let releaseGen: ReleaseNotesGenerator;

  beforeEach(() => {
    store = new TaskStore(testConfig, new MarkdownEngine());
    releaseGen = new ReleaseNotesGenerator(store);
  });

  afterEach(() => {
    const fullDir = path.resolve(process.cwd(), testTaskDir);
    if (fs.existsSync(fullDir)) {
      fs.rmSync(fullDir, { recursive: true, force: true });
    }
  });

  const mockItems: PingCodeWorkItem[] = [
    {
      id: 'i1',
      identifier: 'FEAT-1',
      title: '上线微信扫码登录',
      type: 'story',
      state: { id: 's1', name: '待部署' },
    },
    {
      id: 'i2',
      identifier: 'BUG-1',
      title: '修复金额偶发负数漏洞',
      type: 'bug',
      state: { id: 's2', name: '待部署' },
    },
  ];

  it('应该正确聚合已完成的任务并分类生成 Release Notes', async () => {
    await store.saveIncomingWorkItems(mockItems);
    store.transitionTask('FEAT-1', 'completed');
    store.transitionTask('BUG-1', 'completed');

    const draft = releaseGen.generateDraft('v1.2.0');
    expect(draft.version).toBe('v1.2.0');
    expect(draft.features.length).toBe(1);
    expect(draft.bugfixes.length).toBe(1);
    expect(draft.markdownContent).toContain('# 🚀 Release Notes - v1.2.0');
    expect(draft.markdownContent).toContain('## ✨ 新增功能与需求 (Features)');
    expect(draft.markdownContent).toContain('## 🐛 缺陷修复 (Bug Fixes)');
    expect(draft.markdownContent).toContain('上线微信扫码登录');
    expect(draft.markdownContent).toContain('修复金额偶发负数漏洞');
  });

  it('应该成功一键归档所有 completed 任务至 archived 目录', async () => {
    await store.saveIncomingWorkItems(mockItems);
    store.transitionTask('FEAT-1', 'completed');
    store.transitionTask('BUG-1', 'completed');


    const res = releaseGen.archiveCompletedTasks();
    expect(res.archivedCount).toBe(2);

    const all = store.getAllTasks();
    expect(all.every(t => t.status === 'archived')).toBe(true);
  });
});
