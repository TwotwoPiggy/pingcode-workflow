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

  it('应该协同下载正文图片与独立附件，自动去重已内嵌图片并跳过超大非图片附件', async () => {
    const downloadedCalls: Array<{ url: string; targetPath: string; token?: string }> = [];
    const mockClient = {
      downloadAsset: async (url: string, targetPath: string, options?: { publicImageToken?: string }) => {
        downloadedCalls.push({ url, targetPath, token: options?.publicImageToken });
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, Buffer.from('mock-bytes'));
        return true;
      },
      getWorkItemAttachmentsResult: async () => ({
        ok: true,
        attachments: [
          // 与正文 img 相同文件 ID，应被去重跳过
          {
            id: '65f1a2990011223344556677',
            name: 'inline-dup.png',
            contentType: 'image/png',
            downloadUrl: 'https://atlas.pingcode.com/files/public/65f1a2990011223344556677',
          },
          // 独立截图附件，应下载并渲染
          {
            id: 'att-extra-1',
            name: 'extra-console.png',
            size: 10240,
            contentType: 'image/png',
            downloadUrl: 'https://open.pingcode.com/v1/attachments/att-extra-1/download',
          },
          // 超大非图片附件，应跳过下载并写入提示
          {
            id: 'att-huge-2',
            name: 'heapdump.hprof',
            size: 50 * 1024 * 1024,
            contentType: 'application/octet-stream',
            downloadUrl: 'https://open.pingcode.com/v1/attachments/att-huge-2/download',
          },
        ],
      }),
    };

    const itemWithAssets: PingCodeWorkItem = {
      id: 'item-asset-1',
      identifier: 'ASSET-101',
      title: '富文本图片与独立附件联合同步测试',
      type: 'bug',
      public_image_token: 'pit-token-abc',
      description: '<p>正文截图：<img src="https://atlas.pingcode.com/files/public/65f1a2990011223344556677" /></p>',
      state: { id: 's1', name: '未开始' },
      priority: { id: 'p1', name: '高' },
    };

    const res = await store.saveIncomingWorkItems([itemWithAssets], mockClient);
    expect(res.created).toBe(1);
    expect(downloadedCalls.length).toBe(2);
    expect(downloadedCalls[0].token).toBe('pit-token-abc');
    expect(downloadedCalls[1].url).toContain('att-extra-1/download');

    const mdPath = path.join(process.cwd(), testTaskDir, 'pending', 'ASSET-101.md');
    const mdContent = fs.readFileSync(mdPath, 'utf-8');
    expect(mdContent).toContain('../assets/ASSET-101/img_1.png');
    expect(mdContent).toContain('../assets/ASSET-101/att_1_extra-console.png');
    expect(mdContent).not.toContain('inline-dup.png');
    expect(mdContent).toContain('heapdump.hprof');
    expect(mdContent).toContain('超过 20 MB 下载上限');
  });

  it('应该对包含未本地化远程图片的存量 pending 任务自动执行裂图自愈，但不触碰 in_progress 任务', async () => {
    // 1. 首次同步失败：模拟老版本未能下载图片，pending 文件中残留远程 atlas 链接
    const failingClient = {
      downloadAsset: async () => false,
      getWorkItemAttachmentsResult: async () => ({ ok: false, attachments: [] }),
    };

    const items: PingCodeWorkItem[] = [
      {
        id: 'heal-1',
        identifier: 'HEAL-101',
        title: '待自愈的任务',
        type: 'bug',
        public_image_token: 'pit-heal',
        description: '<p>图片：<img src="https://atlas.pingcode.com/files/public/65f100000000000000000088" /></p>',
        state: { id: 's1', name: '未开始' },
        updated_at: 1700000000,
      },
      {
        id: 'heal-2',
        identifier: 'HEAL-102',
        title: '进行中不受影响的任务',
        type: 'task',
        public_image_token: 'pit-heal-2',
        description: '<p>图片：<img src="https://atlas.pingcode.com/files/public/65f100000000000000000099" /></p>',
        state: { id: 's1', name: '未开始' },
        updated_at: 1700000000,
      },
    ];

    await store.saveIncomingWorkItems(items, failingClient);
    store.transitionTask('HEAL-102', 'in_progress');

    const heal1Path = path.join(process.cwd(), testTaskDir, 'pending', 'HEAL-101.md');
    expect(fs.readFileSync(heal1Path, 'utf-8')).toContain('https://atlas.pingcode.com/files/public/65f100000000000000000088');

    // 2. 再次同步（远端 updated_at 未变），但这次客户端能够成功下载图片与附件
    let attCalls = 0;
    const workingClient = {
      downloadAsset: async (_url: string, targetPath: string) => {
        fs.mkdirSync(path.dirname(targetPath), { recursive: true });
        fs.writeFileSync(targetPath, Buffer.from('real-image'));
        return true;
      },
      getWorkItemAttachmentsResult: async (id: string) => {
        attCalls++;
        expect(id).toBe('heal-1'); // 不应为 in_progress 的 HEAL-102 发请求
        return { ok: true, attachments: [] };
      },
    };

    const healRes = await store.saveIncomingWorkItems(items, workingClient);
    expect(healRes.updated).toBe(1);
    expect(healRes.skipped).toBe(1);
    expect(attCalls).toBe(1);

    const healedContent = fs.readFileSync(heal1Path, 'utf-8');
    expect(healedContent).toContain('../assets/HEAL-101/img_1.png');
    expect(healedContent).not.toContain('https://atlas.pingcode.com/files/public/65f100000000000000000088');

    // 3. 第三次同步已自愈且无变更，应直接跳过并不再重复探测附件
    const thirdRes = await store.saveIncomingWorkItems(items, workingClient);
    expect(thirdRes.updated).toBe(0);
    expect(thirdRes.skipped).toBe(2);
    expect(attCalls).toBe(1);
  });
});
