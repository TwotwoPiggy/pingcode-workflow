import TurndownService from 'turndown';
import { PingCodeWorkItem, TaskWorkflowStatus } from './types.js';

export class MarkdownEngine {
  private turndown: TurndownService;

  constructor() {
    this.turndown = new TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      bulletListMarker: '-',
      emDelimiter: '*',
    });

    // 优化 table 和 code 转换
    this.turndown.addRule('preCode', {
      filter: ['pre'],
      replacement: (content, node) => {
        const lang = (typeof (node as any)?.getAttribute === 'function' ? (node as any).getAttribute('data-lang') : '') || '';
        return `\n\`\`\`${lang}\n${content.trim()}\n\`\`\`\n`;
      },
    });
  }

  /**
   * 从 HTML 中提取所有图片链接
   */
  public extractImageUrls(html?: string): string[] {
    if (!html) return [];
    const urls: string[] = [];
    const regex = /<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null) {
      if (match[1] && match[1].trim()) {
        urls.push(match[1].trim());
      }
    }
    return urls;
  }

  /**
   * 替换 HTML 富文本中的图片 URL 为本地相对路径
   */
  public replaceHtmlImageUrls(html: string, urlMap: Map<string, string>): string {
    if (!html || urlMap.size === 0) return html;
    let modified = html;
    for (const [origUrl, localPath] of urlMap.entries()) {
      const escapedOrig = origUrl.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
      const regex = new RegExp(`(<img\\b[^>]*\\bsrc=["'])${escapedOrig}(["'][^>]*>)`, 'gi');
      modified = modified.replace(regex, `$1${localPath}$2`);
    }
    return modified;
  }

  /**
   * 将 HTML 富文本转换为 Markdown
   */
  public htmlToMarkdown(html?: string, urlMap?: Map<string, string>): string {
    if (!html) return '*（无详细描述）*';
    try {
      let processed = html;
      if (urlMap && urlMap.size > 0) {
        processed = this.replaceHtmlImageUrls(processed, urlMap);
      }
      // 安全清理 style 和 script 标签
      const cleanHtml = processed
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
      return this.turndown.turndown(cleanHtml).trim();
    } catch {
      return html;
    }
  }

  /**
   * 将 PingCode WorkItem 转换为结构化的本地 Markdown 文件内容
   */
  public generateTaskMarkdown(
    item: PingCodeWorkItem,
    workflowStatus: TaskWorkflowStatus = 'pending',
    urlMap?: Map<string, string>
  ): string {
    const descMarkdown = this.htmlToMarkdown(item.description, urlMap);
    const dateStr = item.updated_at
      ? (typeof item.updated_at === 'number' ? new Date(item.updated_at).toISOString() : new Date(item.updated_at).toISOString())
      : new Date().toISOString();

    const typeZhMap: Record<string, string> = {
      bug: '缺陷修复 (Bugfix)',
      story: '需求故事 (Story)',
      task: '开发任务 (Task)',
      epic: '史诗特性 (Epic)',
      feature: '功能特性 (Feature)',
    };
    const itemType = (item.type || 'task').toLowerCase();
    const typeLabel = typeZhMap[itemType] || item.type || '任务';

    const sanitizeFm = (str: string = '') =>

      String(str).replace(/[\r\n]+/g, ' ').replace(/"/g, '\\"').replace(/---/g, '- - -');

    const frontmatter = `---
id: "${sanitizeFm(item.id)}"
identifier: "${sanitizeFm(item.identifier)}"
title: "${sanitizeFm(item.title || item.identifier)}"
type: "${sanitizeFm(item.type || 'task')}"
workflow_status: "${workflowStatus}"
pingcode_state: "${sanitizeFm(item.state?.name || '未知')}"
priority: "${sanitizeFm(item.priority?.name || '普通')}"
assignee: "${sanitizeFm(item.assignee?.display_name || item.assignee?.name || '未分配')}"
project_name: "${sanitizeFm(item.project?.name || '默认项目')}"
project_id: "${sanitizeFm(item.project?.id || '')}"
pingcode_url: "${sanitizeFm(item.html_url || '')}"
updated_at: "${dateStr}"
---`;


    const body = `# [${item.identifier}] ${item.title}

> **元数据摘要**：
> - **任务类型**：${typeLabel}
> - **优先级**：${item.priority?.name || '普通'} | **PingCode 状态**：${item.state?.name || '未开始'}
> - **所属项目**：${item.project?.name || '默认项目'} | **负责人**：${item.assignee?.display_name || item.assignee?.name || '当前用户'}
> - **PingCode 直达**：[在 PingCode 中查看详情](${item.html_url || '#'})

---

## 🤖 AI 智能体执行指引 (Copilot / Qoder)

> [!IMPORTANT]
> **目标**：请根据以下描述，自主定位相关代码文件、实现业务逻辑或修复 Bug，并编写/运行对应的测试用例确保 100% 绿灯通过。
> **原则**：保持最小侵入性，不破坏既有功能，遵循代码规范与命名约定。

---

## 📋 任务描述与背景

${descMarkdown}

---

## 🎯 验收与验证清单 (Checklist)

- [ ] 1. 定位并阅读相关核心代码模块与依赖关系
- [ ] 2. 按照需求实现业务逻辑或修复缺陷
- [ ] 3. 编写/更新自动化测试用例，覆盖正常流与异常边界
- [ ] 4. 本地运行测试，确保所有测试用例通过
- [ ] 5. 提交代码并流转任务至完成归档
`;

    return `${frontmatter}\n\n${body}`;
  }

  /**
   * 生成一键粘贴给 AI (Copilot/Qoder) 的精简 Prompt
   */
  public generateCopyablePrompt(item: PingCodeWorkItem): string {
    const desc = this.htmlToMarkdown(item.description);
    return `你是一名专业的系统开发工程师。请协助我完成以下 PingCode 任务并完成验证：

【任务编号】: ${item.identifier}
【任务标题】: ${item.title}
【任务类型】: ${item.type}
【优先级】: ${item.priority?.name || '普通'}
【任务背景与描述】:
${desc}

【你的行动目标】:
1. 深入分析代码库，找到与此任务关联的核心代码文件与接口；
2. 按照上述要求进行编码实现或 Bug 修复；
3. 编写针对性的单元测试并运行验证，确保无副作用；
4. 总结你的修改点与测试结果。请开始分析并执行！`;
  }
}
