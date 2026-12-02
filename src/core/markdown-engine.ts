import TurndownService from 'turndown';
import { LocalizedAttachment, PingCodeWorkItem, TaskWorkflowStatus } from './types.js';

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
   * 解码 HTML 属性中常见的 & 转义实体
   */
  private decodeHtmlAmpEntities(str: string): string {
    return str.replace(/&amp;/gi, '&').replace(/&#38;/g, '&').replace(/&#x26;/gi, '&');
  }

  /**
   * 将数字（兼容秒/毫秒时间戳）或日期字符串归一化为 ISO 字符串
   */
  private formatIsoDate(updatedAt?: number | string): string {
    if (!updatedAt) return new Date().toISOString();
    if (typeof updatedAt === 'number') {
      const ms = updatedAt > 0 && updatedAt < 1e11 ? updatedAt * 1000 : updatedAt;
      const d = new Date(ms);
      return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
    }
    const d = new Date(updatedAt);
    return isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
  }

  /**
   * 格式化字节大小为可读字符串
   */
  private formatFileSize(bytes?: number): string {
    if (typeof bytes !== 'number' || isNaN(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  /**
   * 从 HTML 中提取所有图片链接（自动还原 &amp; 实体并去重）
   */
  public extractImageUrls(html?: string): string[] {
    if (!html) return [];
    const urls: string[] = [];
    const seen = new Set<string>();
    const regex = /<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null) {
      if (match[1] && match[1].trim()) {
        const cleanUrl = this.decodeHtmlAmpEntities(match[1].trim());
        if (!seen.has(cleanUrl)) {
          seen.add(cleanUrl);
          urls.push(cleanUrl);
        }
      }
    }
    return urls;
  }

  /**
   * 替换 HTML 富文本中的图片 URL 为本地相对路径（兼容未解码的 &amp; 实体）
   */
  public replaceHtmlImageUrls(html: string, urlMap: Map<string, string>): string {
    if (!html || urlMap.size === 0) return html;
    let modified = html;
    for (const [origUrl, localPath] of urlMap.entries()) {
      const variants = new Set<string>([
        origUrl,
        this.decodeHtmlAmpEntities(origUrl),
        this.decodeHtmlAmpEntities(origUrl).replace(/&/g, '&amp;'),
      ]);
      for (const variant of variants) {
        const escapedOrig = variant.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
        const regex = new RegExp(`(<img\\b[^>]*\\bsrc=["'])${escapedOrig}(["'][^>]*>)`, 'gi');
        modified = modified.replace(regex, `$1${localPath}$2`);
      }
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
   * 渲染独立附件与截图 Markdown 段落
   */
  private renderAttachmentsSection(attachments?: LocalizedAttachment[]): string {
    if (!attachments || attachments.length === 0) return '';

    const lines = attachments.map(att => {
      const safeName = (att.name || 'attachment').replace(/[\[\]\r\n]/g, '_');
      const sizeText = this.formatFileSize(att.size);
      const sizeSuffix = sizeText ? ` (${sizeText})` : '';

      if (att.skippedReason || !att.relativePath) {
        return `- 📦 **${safeName}**${sizeSuffix} — *${att.skippedReason || '未能下载到本地'}*`;
      }
      if (att.isImage) {
        return `### 🖼️ ${safeName}${sizeSuffix}\n\n![${safeName}](${att.relativePath})`;
      }
      return `- 📄 [${safeName}${sizeSuffix}](${att.relativePath})`;
    });

    return `\n---\n\n## 📎 任务附件与截图\n\n${lines.join('\n\n')}\n`;
  }

  /**
   * 将 PingCode WorkItem 转换为结构化的本地 Markdown 文件内容
   */
  public generateTaskMarkdown(
    item: PingCodeWorkItem,
    workflowStatus: TaskWorkflowStatus = 'pending',
    urlMap?: Map<string, string>,
    attachments?: LocalizedAttachment[],
    options?: { attachmentsSynced?: boolean }
  ): string {
    const descMarkdown = this.htmlToMarkdown(item.description, urlMap);
    const dateStr = this.formatIsoDate(item.updated_at);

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

    const extraFmLine = options?.attachmentsSynced ? `\nattachments_synced: "true"` : '';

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
updated_at: "${dateStr}"${extraFmLine}
---`;

    const attachmentsSection = this.renderAttachmentsSection(attachments);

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
${attachmentsSection}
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
   * @param isMarkdown 若为 true，说明 description 已是本地落盘的 Markdown 文件内容，跳过 HTML 转 Markdown 避免破坏本地图片路径
   */
  public generateCopyablePrompt(item: PingCodeWorkItem, isMarkdown: boolean = false): string {
    let desc: string;
    if (isMarkdown && item.description) {
      desc = item.description.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '').trim();
    } else {
      desc = this.htmlToMarkdown(item.description);
    }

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