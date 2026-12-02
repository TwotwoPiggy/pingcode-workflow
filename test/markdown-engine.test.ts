import { describe, it, expect } from 'vitest';
import { MarkdownEngine } from '../src/core/markdown-engine.js';
import { PingCodeWorkItem } from '../src/core/types.js';

describe('MarkdownEngine 单元测试', () => {
  const engine = new MarkdownEngine();

  const mockItem: PingCodeWorkItem = {
    id: 'workitem-test-1',
    identifier: 'DEV-101',
    title: '修复登录并发死锁缺陷',
    type: 'bug',
    html_url: 'https://pingcode.example.com/pjm/workitems/DEV-101',
    description: '<h3>缺陷详情</h3><p>在多线程并发登录时偶现 <strong>500 Deadlock</strong> 异常。</p>',
    state: { id: 's1', name: '未开始', type: 'pending' },
    priority: { id: 'p1', name: '紧急' },
    assignee: { id: 'u1', name: 'developer', display_name: '张开发' },
    project: { id: 'proj1', identifier: 'DEV', name: '核心系统' },
  };

  it('应该将 HTML 富文本正确转换为 Markdown', () => {
    const md = engine.htmlToMarkdown('<h3>标题3</h3><p>这是<strong>加粗</strong>和<code>代码</code></p>');
    expect(md).toContain('### 标题3');
    expect(md).toContain('**加粗**');
    expect(md).toContain('`代码`');
  });

  it('应该正确生成带有 YAML Frontmatter 的完整任务 Markdown', () => {
    const fileContent = engine.generateTaskMarkdown(mockItem, 'pending');

    expect(fileContent).toContain('identifier: "DEV-101"');
    expect(fileContent).toContain('workflow_status: "pending"');
    expect(fileContent).toContain('priority: "紧急"');
    expect(fileContent).toContain('# [DEV-101] 修复登录并发死锁缺陷');
    expect(fileContent).toContain('## 🤖 AI 智能体执行指引 (Copilot / Qoder)');
    expect(fileContent).toContain('## 🎯 验收与验证清单 (Checklist)');
  });

  it('应该生成适合粘贴给 AI 的结构化 Prompt', () => {
    const prompt = engine.generateCopyablePrompt(mockItem);
    expect(prompt).toContain('【任务编号】: DEV-101');
    expect(prompt).toContain('【任务标题】: 修复登录并发死锁缺陷');
    expect(prompt).toContain('【你的行动目标】:');
  });

  it('应该正确从 HTML 中提取全部图片 URL', () => {
    const html = '<p>截图如下：</p><img src="https://open.pingcode.com/api/v1/files/abc123" /><p>还有一张</p><img src="https://cdn.example.com/img2.png" alt="test">';
    const urls = engine.extractImageUrls(html);
    expect(urls.length).toBe(2);
    expect(urls[0]).toBe('https://open.pingcode.com/api/v1/files/abc123');
    expect(urls[1]).toBe('https://cdn.example.com/img2.png');
  });

  it('应该将远程图片 URL 替换为本地相对路径并转换 Markdown', () => {
    const html = '<p>缺陷截图：</p><img src="https://open.pingcode.com/api/v1/files/abc123" />';
    const map = new Map<string, string>();
    map.set('https://open.pingcode.com/api/v1/files/abc123', '../assets/DEV-101/img_1.png');

    const md = engine.htmlToMarkdown(html, map);
    expect(md).toContain('../assets/DEV-101/img_1.png');
  });

  it('应该兼容 &amp; HTML 转义实体的图片 URL 提取与本地化替换', () => {
    const html = '<p>截图：<img src="https://atlas.pingcode.com/files/public/abc?w=100&amp;h=200" /></p>';
    const urls = engine.extractImageUrls(html);
    expect(urls).toEqual(['https://atlas.pingcode.com/files/public/abc?w=100&h=200']);

    const map = new Map<string, string>([
      ['https://atlas.pingcode.com/files/public/abc?w=100&h=200', '../assets/DEV-101/img_1.png'],
    ]);
    const md = engine.htmlToMarkdown(html, map);
    expect(md).toContain('../assets/DEV-101/img_1.png');
    expect(md).not.toContain('atlas.pingcode.com');
  });

  it('应该在任务 Markdown 中正确渲染独立图片附件、非图片文件链接及超限提示', () => {
    const md = engine.generateTaskMarkdown(
      mockItem,
      'pending',
      undefined,
      [
        {
          name: 'error-screen.png',
          relativePath: '../assets/DEV-101/att_1_error-screen.png',
          isImage: true,
          size: 20480,
        },
        {
          name: 'trace.json',
          relativePath: '../assets/DEV-101/att_2_trace.json',
          isImage: false,
          size: 512,
        },
        {
          name: 'dump.zip',
          relativePath: '',
          isImage: false,
          size: 31457280,
          skippedReason: '超过 20 MB 下载上限，请在 PingCode 网页端查看',
        },
      ],
      { attachmentsSynced: true }
    );

    expect(md).toContain('attachments_synced: "true"');
    expect(md).toContain('## 📎 任务附件与截图');
    expect(md).toContain('![error-screen.png](../assets/DEV-101/att_1_error-screen.png)');
    expect(md).toContain('[trace.json (512 B)](../assets/DEV-101/att_2_trace.json)');
    expect(md).toContain('超过 20 MB 下载上限');
  });

  it('generateCopyablePrompt 在 isMarkdown=true 时应保留本地图片与附件路径且剥离 Frontmatter', () => {
    const mdContent = engine.generateTaskMarkdown(
      mockItem,
      'pending',
      undefined,
      [{ name: 'shot.png', relativePath: '../assets/DEV-101/att_1_shot.png', isImage: true }]
    );
    const prompt = engine.generateCopyablePrompt({ ...mockItem, description: mdContent }, true);
    expect(prompt).not.toContain('workflow_status:');
    expect(prompt).toContain('![shot.png](../assets/DEV-101/att_1_shot.png)');
  });
});

