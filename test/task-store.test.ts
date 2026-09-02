import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { TaskStore } from '../src/core/task-store.js';
import { MarkdownEngine } from '../src/core/markdown-engine.js';
import { DevHubConfig, PingCodeWorkItem } from '../src/core/types.js';

describe('TaskStore 状态机与生命周期测试', () => {
  const testTaskDir = './.test_tasks_' + Date.now();
  const testConfig: DevHubConfig = {
    api: { baseUrl: 'https://open.pingcode.com', clientId: 'test', clientSecret: 'test' },
    filter: {},
    workflow: {
      taskDir: testTaskDir,
      completedTargetStatus: '待部署',
      autoStatusTransition: false,
    },
    pollIntervalMinutes: 0,
    port: 3780,
  };

  let store: TaskStore;
  const engine = new MarkdownEngine();

  beforeEach(() => {
    store = new TaskStore(testConfig, engine);
  });

  afterEach(() => {
    const fullDir = path.resolve(process.cwd(), testTaskDir);
    if (fs.existsSync(fullDir)) {
      fs.rmSync(fullDir, { recursive: true, force: true });
    }
  });

  const mockItems: PingCodeWorkItem[] = [
    {
      id: 'item-1',
      identifier: 'TASK-101',
      title: '实现商品列表接口',
      type: 'story',
      description: '<p>开发商品列表及分页</p>',
      state: { id: 's1', name: '未开始' },
      priority: { id: 'p1', name: '高' },
    },
    {
      id: 'item-2',
      identifier: 'BUG-202',
      title: '修复购物车结算金额错误',
      type: 'bug',
      description: '<p>优惠券计算逻辑缺失</p>',
      state: { id: 's2', name: '待办' },
      priority: { id: 'p2', name: '高' },
    },
  ];

  it('应该正确保存传入的 PingCode 任务到 pending 目录', async () => {
    const res = await store.saveIncomingWorkItems(mockItems);
    expect(res.created).toBe(2);

    const tasks = store.getAllTasks();
    expect(tasks.length).toBe(2);
    expect(tasks.some(t => t.identifier === 'TASK-101' && t.status === 'pending')).toBe(true);
    expect(tasks.some(t => t.identifier === 'BUG-202' && t.status === 'pending')).toBe(true);
  });

  it('应该具备幂等性，不覆盖已在进行中或已完成的任务', async () => {
    await store.saveIncomingWorkItems(mockItems);
    store.transitionTask('TASK-101', 'in_progress');

    // 再次同步
    const res2 = await store.saveIncomingWorkItems(mockItems);
    expect(res2.created).toBe(0);
    expect(res2.skipped).toBe(2);

    const task101 = store.findTask('TASK-101');
    expect(task101?.task.status).toBe('in_progress');
  });

  it('应该支持任务在四态之间流转 (pending -> in_progress -> completed -> archived)', async () => {
    await store.saveIncomingWorkItems(mockItems);


    // 1. 开始开发
    const t1 = store.transitionTask('TASK-101', 'in_progress');
    expect(t1.status).toBe('in_progress');
    expect(fs.existsSync(path.join(process.cwd(), testTaskDir, 'in_progress', 'TASK-101.md'))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), testTaskDir, 'pending', 'TASK-101.md'))).toBe(false);

    // 2. 完成交付
    const t2 = store.transitionTask('TASK-101', 'completed');
    expect(t2.status).toBe('completed');
    expect(fs.existsSync(path.join(process.cwd(), testTaskDir, 'completed', 'TASK-101.md'))).toBe(true);

    // 3. 发版归档
    const t3 = store.transitionTask('TASK-101', 'archived');
    expect(t3.status).toBe('archived');
    expect(fs.existsSync(path.join(process.cwd(), testTaskDir, 'archived', 'TASK-101.md'))).toBe(true);

    // 4. 逆向回滚测试 (archived -> completed -> in_progress -> pending)
    const r1 = store.transitionTask('TASK-101', 'completed');
    expect(r1.status).toBe('completed');
    expect(fs.existsSync(path.join(process.cwd(), testTaskDir, 'completed', 'TASK-101.md'))).toBe(true);

    const r2 = store.transitionTask('TASK-101', 'in_progress');
    expect(r2.status).toBe('in_progress');
    expect(fs.existsSync(path.join(process.cwd(), testTaskDir, 'in_progress', 'TASK-101.md'))).toBe(true);

    const r3 = store.transitionTask('TASK-101', 'pending');
    expect(r3.status).toBe('pending');
    expect(fs.existsSync(path.join(process.cwd(), testTaskDir, 'pending', 'TASK-101.md'))).toBe(true);
  });
});
