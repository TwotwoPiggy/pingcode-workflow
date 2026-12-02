// PingCode DevHub 前端交互逻辑
(function () {
  const API_BASE = '/api';

  // 状态变量
  let tasks = [];
  let currentGrouped = {};
  let currentConfig = null;
  let syncStatus = null;
  let filterState = {
    search: '',
    type: 'all',
    priority: 'all',
    project: 'all',
  };
  let availableProjects = []; // [{id, name, identifier}] 从任务中动态提取

  // DOM 元素引用
  const countPending = document.getElementById('countPending');
  const countInProgress = document.getElementById('countInProgress');
  const countCompleted = document.getElementById('countCompleted');
  const countArchived = document.getElementById('countArchived');

  const badgePending = document.getElementById('badgePending');
  const badgeInProgress = document.getElementById('badgeInProgress');
  const badgeCompleted = document.getElementById('badgeCompleted');
  const badgeArchived = document.getElementById('badgeArchived');

  const listPending = document.getElementById('listPending');
  const listInProgress = document.getElementById('listInProgress');
  const listCompleted = document.getElementById('listCompleted');
  const listArchived = document.getElementById('listArchived');

  const inputSearch = document.getElementById('inputSearch');
  const btnClearSearch = document.getElementById('btnClearSearch');
  const filterMatchCount = document.getElementById('filterMatchCount');

  const pollingBadge = document.getElementById('pollingBadge');
  const pollingText = document.getElementById('pollingText');


  const btnSync = document.getElementById('btnSync');
  const btnRelease = document.getElementById('btnRelease');
  const btnSettings = document.getElementById('btnSettings');

  // 模态弹窗元素
  const modalSettings = document.getElementById('modalSettings');
  const btnCloseSettings = document.getElementById('btnCloseSettings');
  const btnSaveSettings = document.getElementById('btnSaveSettings');
  const btnTestConn = document.getElementById('btnTestConn');
  const btnLoginAuthCode = document.getElementById('btnLoginAuthCode');
  const testResultBox = document.getElementById('testResultBox');
  const authCodeFields = document.getElementById('authCodeFields');

  const modalRelease = document.getElementById('modalRelease');
  const btnCloseRelease = document.getElementById('btnCloseRelease');
  const relVersion = document.getElementById('relVersion');
  const relMarkdownContent = document.getElementById('relMarkdownContent');
  const btnRefreshReleaseDraft = document.getElementById('btnRefreshReleaseDraft');
  const btnCopyReleaseMd = document.getElementById('btnCopyReleaseMd');
  const btnConfirmRelease = document.getElementById('btnConfirmRelease');

  const toastContainer = document.getElementById('toastContainer');

  let eventSource = null;

  // --- 初始化与数据加载 ---
  async function init() {
    bindEvents();
    setupSSE();
    await loadConfig();
    await loadTasks();
    await loadSyncStatus();
    // 每 15 秒同步一次 UI 状态
    setInterval(loadSyncStatus, 15000);
  }

  // SSE 实时推流连接 (文件变动毫秒级感知)
  function setupSSE() {
    if (!window.EventSource) return;
    if (eventSource) {
      try { eventSource.close(); } catch {}
    }
    try {
      eventSource = new EventSource(`${API_BASE}/events`);
      eventSource.addEventListener('tasks_updated', (e) => {
        loadTasks();
      });
      eventSource.onerror = () => {
        // 连接断开时，浏览器内部会自动重试
      };
    } catch (err) {
      console.warn('SSE 初始化异常:', err);
    }
  }


  // 加载任务列表
  async function loadTasks() {
    try {
      const res = await fetch(`${API_BASE}/tasks`);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      if (data.success) {
        tasks = data.tasks || [];
        currentGrouped = data.grouped || {};
        updateProjectPills(tasks);
        renderKanban(currentGrouped);
      } else {
        showToast('加载任务列表失败: ' + (data.error || '未知错误'), 'error');
      }
    } catch (err) {
      showToast('加载任务列表失败: ' + err.message, 'error');
    }
  }

  // 从配置与任务列表中提取项目信息并动态生成项目过滤 pills
  // 结合用户在设置界面配置的 filter.projectIds（支持项目名、前缀或 ID）与本地任务自动提取的项目
  function updateProjectPills(taskList) {
    const projectMap = new Map(); // key: 归一化标识(前缀或项目名), value: {ids: Set, name, identifier, filterKey}

    // 1. 先从本地已有的任务列表中提取项目信息
    for (const t of (taskList || [])) {
      const prefix = (t.identifier || '').split('-')[0]?.trim() || '';
      const projName = (t.projectName || '').trim();
      const pid = (t.projectId || '').trim();
      const key = (prefix || projName || pid).toLowerCase();
      if (!key) continue;

      if (!projectMap.has(key)) {
        projectMap.set(key, {
          ids: new Set(),
          name: projName || prefix || pid,
          identifier: prefix || projName || pid,
          filterKey: prefix || projName || pid,
        });
      }
      const entry = projectMap.get(key);
      if (pid) entry.ids.add(pid.toLowerCase());
      if (projName && (!entry.name || entry.name === entry.identifier)) {
        entry.name = projName;
      }
    }

    // 2. 合并设置中配置的 filter.projectIds（即使新配置的项目当前还没有拉取到任务，也会显示胶囊）
    const configuredProjects = currentConfig?.filter?.projectIds || [];
    for (const rawCfg of configuredProjects) {
      const cfgItem = (rawCfg || '').trim();
      if (!cfgItem) continue;
      const cfgLower = cfgItem.toLowerCase();

      // 检查是否已经与任务提取出的项目匹配（按前缀、项目名或 24 位 ID）
      let matchedEntry = null;
      for (const entry of projectMap.values()) {
        if (
          entry.identifier.toLowerCase() === cfgLower ||
          entry.name.toLowerCase() === cfgLower ||
          entry.ids.has(cfgLower) ||
          (entry.name && entry.name.toLowerCase().includes(cfgLower))
        ) {
          matchedEntry = entry;
          break;
        }
      }

      if (!matchedEntry) {
        // 如果是 24 位 Hex ID 则截取短显示，如果是项目名或前缀则直接显示
        const isHexId = /^[a-f0-9]{24}$/i.test(cfgItem);
        const displayLabel = isHexId ? `ID:${cfgItem.substring(0, 6)}` : cfgItem;
        projectMap.set(cfgLower, {
          ids: new Set(isHexId ? [cfgLower] : []),
          name: cfgItem,
          identifier: displayLabel,
          filterKey: cfgItem,
        });
      }
    }

    availableProjects = Array.from(projectMap.values()).map(p => ({
      ...p,
      id: p.filterKey,
      label: p.name && p.name !== p.identifier && !/^[a-f0-9]{24}$/i.test(p.name)
        ? `${p.name} (${p.identifier})`
        : (p.identifier || p.name),
    })).sort((a, b) =>
      (a.label || '').localeCompare(b.label || '')
    );

    // 若当前选中的项目过滤项已不存在，重置回 all
    if (
      filterState.project !== 'all' &&
      !availableProjects.some(p => p.id.toLowerCase() === filterState.project.toLowerCase())
    ) {
      filterState.project = 'all';
    }

    const group = document.getElementById('projectPillsGroup');
    if (!group) return;
    // 保留 "全部" 按钮，清除其余
    const allBtn = group.querySelector('[data-value="all"]');
    group.innerHTML = '';
    const label = document.createElement('span');
    label.className = 'pill-label';
    label.textContent = '项目:';
    group.appendChild(label);
    if (filterState.project === 'all') {
      allBtn.classList.add('active');
    } else {
      allBtn.classList.remove('active');
    }
    group.appendChild(allBtn);

    for (const p of availableProjects) {
      const btn = document.createElement('button');
      btn.className = 'filter-pill';
      btn.setAttribute('data-filter', 'project');
      btn.setAttribute('data-value', p.id);
      btn.textContent = p.label;
      btn.title = p.name;
      if (filterState.project.toLowerCase() === p.id.toLowerCase()) {
        btn.classList.add('active');
        allBtn.classList.remove('active');
      }
      btn.addEventListener('click', () => {
        group.querySelectorAll('.filter-pill').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        filterState.project = p.id;
        renderFilteredKanban();
      });
      group.appendChild(btn);
    }

    // "全部" 按钮点击
    allBtn.addEventListener('click', () => {
      group.querySelectorAll('.filter-pill').forEach(b => b.classList.remove('active'));
      allBtn.classList.add('active');
      filterState.project = 'all';
      renderFilteredKanban();
    });
  }

  // 重新按当前筛选条件渲染
  function renderFilteredKanban() {
    renderKanban(currentGrouped);
  }

  // 加载系统配置
  async function loadConfig() {
    try {
      const res = await fetch(`${API_BASE}/config`);
      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          currentConfig = data.config;
          populateSettingsForm(currentConfig);
          updateProjectPills(tasks);
          renderFilteredKanban();
        }
      }
    } catch (err) {
      console.warn('加载配置失败:', err);
    }
  }

  // 加载轮询状态
  async function loadSyncStatus() {
    try {
      const res = await fetch(`${API_BASE}/sync/status`);
      if (res.ok) {
        const data = await res.json();
        if (data.success) {
          syncStatus = data.status;
          renderPollingStatus(syncStatus);
        }
      }
    } catch (err) {
      console.warn('加载轮询状态失败:', err);
    }
  }

  // 渲染轮询状态徽章
  function renderPollingStatus(status) {
    if (!status) return;
    if (status.isPolling) {
      pollingBadge.style.display = 'flex';
      pollingText.textContent = `自动轮询: ${status.intervalMinutes}m`;
    } else {
      pollingBadge.style.display = 'flex';
      pollingText.textContent = `轮询已暂停`;
    }
  }

  // 渲染四态看板 (含前端多维过滤)
  function renderKanban(grouped) {
    const rawPending = grouped.pending || [];
    const rawInProgress = grouped.in_progress || [];
    const rawCompleted = grouped.completed || [];
    const rawArchived = grouped.archived || [];

    // 更新指标与 Badge (真实全量总数)
    countPending.textContent = rawPending.length;
    badgePending.textContent = rawPending.length;
    countInProgress.textContent = rawInProgress.length;
    badgeInProgress.textContent = rawInProgress.length;
    countCompleted.textContent = rawCompleted.length;
    badgeCompleted.textContent = rawCompleted.length;
    countArchived.textContent = rawArchived.length;
    badgeArchived.textContent = rawArchived.length;

    // 过滤逻辑
    const filterFn = (task) => {
      // 1. 搜索关键词过滤 (匹配 Identifier、Title、ProjectName、Assignee)
      if (filterState.search) {
        const q = filterState.search.toLowerCase();
        const ident = (task.identifier || '').toLowerCase();
        const title = (task.title || '').toLowerCase();
        const proj = (task.projectName || '').toLowerCase();
        const assignee = (task.assignee || '').toLowerCase();
        if (!ident.includes(q) && !title.includes(q) && !proj.includes(q) && !assignee.includes(q)) {
          return false;
        }
      }

      // 2. 类型过滤
      if (filterState.type !== 'all') {
        const tType = (task.type || '').toLowerCase();
        if (filterState.type === 'bug' && !tType.includes('bug') && !tType.includes('defect') && !tType.includes('缺陷')) return false;
        if (filterState.type === 'story' && !tType.includes('story') && !tType.includes('feature') && !tType.includes('需求')) return false;
        if (filterState.type === 'task' && !tType.includes('task') && !tType.includes('任务')) return false;
      }

      // 3. 优先级过滤
      if (filterState.priority !== 'all') {
        const p = (task.priority || '').toLowerCase();
        if (filterState.priority === 'high' && !p.includes('高') && !p.includes('紧') && !p.includes('high') && !p.includes('urgent')) return false;
        if (filterState.priority === 'normal' && (p.includes('高') || p.includes('紧') || p.includes('high') || p.includes('urgent'))) return false;
      }

      // 4. 项目过滤（兼容任务编号前缀、项目名称 projectName 与 projectId）
      if (filterState.project !== 'all') {
        const target = filterState.project.trim().toLowerCase();
        const taskPrefix = ((task.identifier || '').split('-')[0] || '').trim().toLowerCase();
        const taskProjName = (task.projectName || '').trim().toLowerCase();
        const taskProjId = (task.projectId || '').trim().toLowerCase();
        if (
          taskPrefix !== target &&
          taskProjName !== target &&
          taskProjId !== target &&
          !(taskProjName && taskProjName.includes(target))
        ) {
          return false;
        }
      }

      return true;
    };

    const pendingList = rawPending.filter(filterFn);
    const inProgressList = rawInProgress.filter(filterFn);
    const completedList = rawCompleted.filter(filterFn);
    const archivedList = rawArchived.filter(filterFn);

    const totalFiltered = pendingList.length + inProgressList.length + completedList.length + archivedList.length;
    const totalAll = rawPending.length + rawInProgress.length + rawCompleted.length + rawArchived.length;

    if (filterMatchCount) {
      if (filterState.search || filterState.type !== 'all' || filterState.priority !== 'all' || filterState.project !== 'all') {
        filterMatchCount.textContent = `匹配 ${totalFiltered} / ${totalAll} 项`;
        filterMatchCount.style.color = 'var(--primary)';
      } else {
        filterMatchCount.textContent = `共 ${totalAll} 项`;
        filterMatchCount.style.color = 'var(--text-sub)';
      }
    }

    // 渲染各列
    renderColumn(listPending, pendingList, 'pending');
    renderColumn(listInProgress, inProgressList, 'in_progress');
    renderColumn(listCompleted, completedList, 'completed');
    renderColumn(listArchived, archivedList, 'archived');
  }

  function renderColumn(container, items, status) {
    container.innerHTML = '';
    if (items.length === 0) {
      const emptyTextMap = {
        pending: '暂无待开发任务，点击“即时同步”拉取',
        in_progress: '暂无进行中任务',
        completed: '暂无待部署任务',
        archived: '暂无已归档任务',
      };
      container.innerHTML = `<div class="empty-state">${escapeHtml(emptyTextMap[status] || '暂无任务')}</div>`;
      return;
    }

    items.forEach(task => {
      const card = document.createElement('div');
      card.className = 'task-card';
      card.setAttribute('data-id', task.identifier);

      const typeClass = (task.type || 'task').toLowerCase();
      const typeZhMap = { bug: '缺陷 Bug', story: '需求 Story', task: '任务 Task', epic: '史诗 Epic' };
      const typeLabel = typeZhMap[typeClass] || task.type;

      // 格式化时间
      const timeStr = new Date(task.updatedAt).toLocaleDateString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });

      const safeId = escapeHtml(task.identifier);
      const safeJsId = task.identifier.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
      const safePingcodeUrl = task.pingcodeUrl && /^https?:\/\//i.test(task.pingcodeUrl) && !/[<>{}|\\^`]/.test(task.pingcodeUrl) ? task.pingcodeUrl : '';

      // 动作按钮按状态定制 (支持推进与回滚)
      let flowBtnHtml = '';
      if (status === 'pending') {
        flowBtnHtml = `<button class="action-btn btn-flow" onclick="window.app.transitionTask('${safeJsId}', 'in_progress')">🚀 开始开发</button>`;
      } else if (status === 'in_progress') {
        flowBtnHtml = `
          <button class="action-btn btn-rollback" title="退回待开发" onclick="window.app.rollbackTask('${safeJsId}')">↩️ 退回待办</button>
          <button class="action-btn btn-flow" onclick="window.app.transitionTask('${safeJsId}', 'completed')">✅ 交付待部署</button>
        `;
      } else if (status === 'completed') {
        flowBtnHtml = `
          <button class="action-btn btn-rollback" title="重开并退回开发中" onclick="window.app.rollbackTask('${safeJsId}')">↩️ 退回开发</button>
          <button class="action-btn btn-flow" onclick="window.app.transitionTask('${safeJsId}', 'archived')">📦 归档</button>
        `;
      } else if (status === 'archived') {
        flowBtnHtml = `
          <button class="action-btn btn-rollback" title="从归档中恢复到待部署" onclick="window.app.rollbackTask('${safeJsId}')">↩️ 恢复待部署</button>
        `;
      }

// 组装卡片 DOM (全部动态字段经转义防御 XSS，包含 Git 分支与 Commit 快捷按钮)
const priName = (task.priority || '').trim();
const priClass = (function() {
  const n = priName.toLowerCase();
  if (n.includes('最高') || n === 'highest' || n === 'urgent') return 'pri-highest';
  if (n.includes('较高') || n.includes('高') || n === 'high') return 'pri-high';
  if (n.includes('普通') || n === 'normal' || n === 'medium') return 'pri-normal';
  if (n.includes('较低') || n.includes('低') || n === 'low') return 'pri-low';
  if (n.includes('最低') || n === 'lowest') return 'pri-lowest';
  return '';
})();
card.innerHTML = `
<div class="card-top">
<div class="badge-group">
<span class="tag-type ${escapeHtml(typeClass)}">${escapeHtml(typeLabel)}</span>
<span class="tag-priority ${escapeHtml(priClass)}">${escapeHtml(task.priority)}</span>
</div>
<span class="card-identifier">${safeId}</span>
</div>
        <div class="card-title">${escapeHtml(task.title)}</div>
        <div class="card-info">
          <span>📁 ${escapeHtml(task.projectName)}</span>
          <span>🕒 ${escapeHtml(timeStr)}</span>
        </div>
        <div class="card-actions">
          <button class="action-btn btn-vscode" title="在 VSCode 中高亮打开" onclick="window.app.openInVsCode('${safeJsId}')">
            🚀 VSCode
          </button>
          ${safePingcodeUrl ? `
          <a class="action-btn" href="${encodeURI(safePingcodeUrl)}" target="_blank" rel="noopener noreferrer" title="跳转 PingCode Web 端">
            🌐 PingCode
          </a>` : ''}
          <button class="action-btn" title="在系统资源管理器中打开定位" onclick="window.app.openInExplorer('${safeJsId}')">
            📁 文件
          </button>
          <button class="action-btn" title="复制 Git 切分支命令 (如 git checkout -b fix/...)" onclick="window.app.copyGitBranch('${safeJsId}')">
            🌿 分支
          </button>
          <button class="action-btn" title="复制 Conventional Commit 提交命令" onclick="window.app.copyGitCommit('${safeJsId}')">
            💬 Commit
          </button>
          <button class="action-btn" title="复制用于 Qoder/Copilot 的结构化 Prompt" onclick="window.app.copyTaskPrompt('${safeJsId}')">
            📋 Prompt
          </button>
          ${flowBtnHtml}
        </div>
      `;
      container.appendChild(card);
    });
  }

  // 剪贴板复制降级方案


  async function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (e) {
        // 降级使用 textarea
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const success = document.execCommand('copy');
    document.body.removeChild(ta);
    return success;
  }

  // --- 全局暴露的动作方法 ---
  window.app = {
    // 切换鉴权模式表单显示
    toggleAuthMode() {
      const mode = document.getElementById('cfgAuthMode').value;
      const show = mode === 'authorization_code';
      authCodeFields.style.display = show ? 'block' : 'none';
      btnLoginAuthCode.style.display = show ? 'inline-flex' : 'none';
      const captchaFields = document.getElementById('captchaFields');
      if (captchaFields) {
        captchaFields.style.display = show ? 'block' : 'none';
      }

      // 授权码模式下，Client ID/Secret 标为可选
      const lblClientId = document.getElementById('lblClientId');
      const lblClientSecret = document.getElementById('lblClientSecret');
      const clientIdHint = document.getElementById('clientIdHint');
      if (show) {
        lblClientId.textContent = 'Client ID (可选)';
        lblClientSecret.textContent = 'Client Secret (可选)';
        clientIdHint.style.display = 'block';
        // 自动加载验证码
        window.app.refreshCaptcha();
      } else {
        lblClientId.textContent = 'Client ID';
        lblClientSecret.textContent = 'Client Secret';
        clientIdHint.style.display = 'none';
      }
    },

    // 刷新验证码图片
    async refreshCaptcha() {
      const captchaImg = document.getElementById('captchaImg');
      const captchaCode = document.getElementById('captchaCode');
      if (!captchaImg) return;
      try {
        const res = await fetch(`${API_BASE}/auth/captcha`);
        const cookie = res.headers.get('X-Captcha-Cookie') || '';
        const svgText = await res.text();
        // 将 SVG 转为 data URL 显示
        const dataUrl = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svgText)));
        captchaImg.src = dataUrl;
        captchaImg.dataset.cookie = cookie;
        if (captchaCode) captchaCode.value = '';
      } catch (err) {
        console.error('刷新验证码失败:', err);
      }
    },

    // 授权码模式登录
    async loginWithAuthCode() {
      const payload = getSettingsPayload();
      // 附加验证码
      const captchaCode = document.getElementById('captchaCode')?.value?.trim() || '';
      const captchaCookie = document.getElementById('captchaImg')?.dataset?.cookie || '';
      payload.captchaCode = captchaCode;
      payload.captchaCookie = captchaCookie;
      btnLoginAuthCode.disabled = true;
      btnLoginAuthCode.textContent = '登录中...';
      testResultBox.style.display = 'none';
      try {
        const res = await fetch(`${API_BASE}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        testResultBox.style.display = 'block';
        if (data.success) {
          testResultBox.className = 'test-result success';
          testResultBox.textContent = `✅ ${data.message} (Token: ${data.tokenPreview || '***'})`;
          // 刷新配置
          await loadConfig();
        } else {
          testResultBox.className = 'test-result error';
          testResultBox.textContent = `❌ ${data.message}`;
        }
      } catch (err) {
        testResultBox.style.display = 'block';
        testResultBox.className = 'test-result error';
        testResultBox.textContent = `❌ 登录异常: ${err.message}`;
      } finally {
        btnLoginAuthCode.disabled = false;
        btnLoginAuthCode.textContent = '🔑 授权码登录';
      }
    },

    // 状态流转
    async transitionTask(identifier, targetStatus) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${encodeURIComponent(identifier)}/transition`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetStatus, syncToPingCode: true }),
        });
        const data = await res.json();
        if (data.success) {
          const statusZh = {
            in_progress: '开发中',
            completed: '已交付待部署',
            archived: '已归档',
            pending: '待开发'
          }[targetStatus] || targetStatus;
          showToast(`任务 [${identifier}] 已流转为【${statusZh}】`, 'success');
          await loadTasks();
        } else {
          showToast(`流转失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('请求异常: ' + err.message, 'error');
      }
    },

    // 状态回滚/退回
    async rollbackTask(identifier) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${encodeURIComponent(identifier)}/rollback`, {
          method: 'POST',
        });
        const data = await res.json();
        if (data.success) {
          const statusZh = {
            in_progress: '开发中',
            completed: '已交付待部署',
            archived: '已归档',
            pending: '待开发'
          }[data.task?.status] || data.task?.status || '';
          showToast(`已成功将 [${identifier}] 退回至【${statusZh}】`, 'info');
          await loadTasks();
        } else {
          showToast(`回滚失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('回滚请求异常: ' + err.message, 'error');
      }
    },

    // 在 VSCode 中打开
    async openInVsCode(identifier) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${encodeURIComponent(identifier)}/open-vscode`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          showToast(`正在 VSCode 中打开 ${identifier}...`, 'info');
          if (data.vscodeUri) {
            window.location.href = data.vscodeUri;
          }
        } else {
          showToast(`打开失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('唤起 VSCode 异常: ' + err.message, 'error');
      }
    },

    // 在系统资源管理器中打开
    async openInExplorer(identifier) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${encodeURIComponent(identifier)}/open-dir`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          showToast(`已在系统资源管理器中定位 ${identifier}`, 'info');
        } else {
          showToast(`打开文件目录失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('打开目录异常: ' + err.message, 'error');
      }
    },

    // 复制 Git 分支命令 (例如 git checkout -b fix/DEV-101-xxx)
    async copyGitBranch(identifier) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${encodeURIComponent(identifier)}/git-info`);
        const data = await res.json();
        if (data.success && data.gitInfo) {
          await copyToClipboard(data.gitInfo.checkoutCommand);
          showToast(`已复制切分支命令: ${data.gitInfo.checkoutCommand}`, 'success');
        } else {
          showToast(`获取 Git 分支信息失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('复制分支命令异常: ' + err.message, 'error');
      }
    },

    // 复制 Conventional Commit 提交命令
    async copyGitCommit(identifier) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${encodeURIComponent(identifier)}/git-info`);
        const data = await res.json();
        if (data.success && data.gitInfo) {
          await copyToClipboard(data.gitInfo.commitCommand);
          showToast(`已复制提交命令: ${data.gitInfo.commitCommand}`, 'success');
        } else {
          showToast(`获取 Commit 信息失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('复制提交命令异常: ' + err.message, 'error');
      }
    },

    // 复制 AI Prompt
    async copyTaskPrompt(identifier) {
      try {
        const res = await fetch(`${API_BASE}/tasks/${encodeURIComponent(identifier)}/prompt`);
        const data = await res.json();
        if (data.success && data.prompt) {
          await copyToClipboard(data.prompt);
          showToast(`已复制 [${identifier}] 的 AI 提示词，可直接粘贴给 Qoder / Copilot！`, 'success');
        } else {
          showToast(`获取提示词失败: ${data.error}`, 'error');
        }
      } catch (err) {
        showToast('复制异常: ' + err.message, 'error');
      }
    }
  };


  // --- 事件绑定 ---
  function bindEvents() {
    // 即时同步按钮
    btnSync.addEventListener('click', async () => {
      btnSync.disabled = true;
      btnSync.innerHTML = '<span class="icon">⏳</span><span>同步中...</span>';
      try {
        const res = await fetch(`${API_BASE}/tasks/sync`, { method: 'POST' });
        const data = await res.json();
        if (data.success) {
          const r = data.result;
          if (r.success) {
            const updateMsg = r.updated ? `，更新/补全资源 ${r.updated} 项` : '';
            showToast(`同步完成！拉取 ${r.totalFetched} 项，新建本地待办 ${r.created} 项${updateMsg}`, 'success');
            await loadTasks();
          } else {
            showToast(`同步提示: ${r.error || '未知错误'}`, 'error');
          }
        } else {
          showToast(`同步失败: ${data.error || '网络错误'}`, 'error');
        }
      } catch (err) {
        showToast('同步网络异常: ' + err.message, 'error');
      } finally {
        btnSync.disabled = false;
        btnSync.innerHTML = '<span class="icon">🔄</span><span>即时同步</span>';
      }
    });

    // 打开设置弹窗
    btnSettings.addEventListener('click', () => {
      testResultBox.style.display = 'none';
      modalSettings.classList.add('active');
    });
    btnCloseSettings.addEventListener('click', () => {
      modalSettings.classList.remove('active');
    });

    // 打开发版弹窗
    btnRelease.addEventListener('click', async () => {
      await loadReleaseDraft();
      modalRelease.classList.add('active');
    });
    btnCloseRelease.addEventListener('click', () => {
      modalRelease.classList.remove('active');
    });
    btnRefreshReleaseDraft.addEventListener('click', loadReleaseDraft);

    // 复制 Release Markdown
    btnCopyReleaseMd.addEventListener('click', async () => {
      const content = relMarkdownContent.value;
      if (content) {
        await copyToClipboard(content);
        showToast('Release Notes 已复制到剪贴板！', 'success');
      }
    });

    // 确认发版并归档
    btnConfirmRelease.addEventListener('click', async () => {
      const version = relVersion.value.trim() || 'v1.0.0';
      btnConfirmRelease.disabled = true;
      try {
        const res = await fetch(`${API_BASE}/release/publish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ version, saveToFile: true }),
        });
        const data = await res.json();
        if (data.success) {
          showToast(`发版成功！已生成 releases/RELEASE-${version}.md 并归档 ${data.archiveResult.archivedCount} 项任务`, 'success');
          modalRelease.classList.remove('active');
          await loadTasks();
        } else {
          showToast('发版失败: ' + data.error, 'error');
        }
      } catch (err) {
        showToast('发版异常: ' + err.message, 'error');
      } finally {
        btnConfirmRelease.disabled = false;
      }
    });

    // 保存设置
    btnSaveSettings.addEventListener('click', async () => {
      const payload = getSettingsPayload();
      btnSaveSettings.disabled = true;
      try {
        const res = await fetch(`${API_BASE}/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (data.success) {
          showToast('配置已成功保存并热更新！', 'success');
          modalSettings.classList.remove('active');
          await loadConfig();
          await loadSyncStatus();
        } else {
          showToast('保存配置失败: ' + data.error, 'error');
        }
      } catch (err) {
        showToast('保存配置异常: ' + err.message, 'error');
      } finally {
        btnSaveSettings.disabled = false;
      }
    });

    btnLoginAuthCode.addEventListener('click', () => {
      window.app.loginWithAuthCode();
    });

    // 验证码图片点击刷新
    const captchaImg = document.getElementById('captchaImg');
    if (captchaImg) {
      captchaImg.addEventListener('click', () => {
        window.app.refreshCaptcha();
      });
    }
    const btnRefreshCaptcha = document.getElementById('btnRefreshCaptcha');
    if (btnRefreshCaptcha) {
      btnRefreshCaptcha.addEventListener('click', () => {
        window.app.refreshCaptcha();
      });
    }

    // 测试连接 (直接传递当前表单数据进行验证，不破坏性覆盖已保存配置)
    btnTestConn.addEventListener('click', async () => {
      btnTestConn.disabled = true;
      btnTestConn.textContent = '测试中...';
      testResultBox.style.display = 'none';

      try {
        const payload = getSettingsPayload();
        const res = await fetch(`${API_BASE}/config/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json();

        testResultBox.style.display = 'block';
        if (data.success) {
          testResultBox.className = 'test-result success';
          testResultBox.textContent = `✅ ${data.message}`;
        } else {
          testResultBox.className = 'test-result error';
          testResultBox.textContent = `❌ ${data.message}`;
        }
      } catch (err) {
        testResultBox.style.display = 'block';
        testResultBox.className = 'test-result error';
        testResultBox.textContent = `❌ 测试异常: ${err.message}`;
      } finally {
        btnTestConn.disabled = false;
        btnTestConn.textContent = '测试连接';
      }
    });

    // 实时搜索框输入监听
    if (inputSearch) {
      inputSearch.addEventListener('input', (e) => {
        filterState.search = e.target.value.trim();
        if (btnClearSearch) {
          btnClearSearch.style.display = filterState.search ? 'block' : 'none';
        }
        renderFilteredKanban();
      });

      if (btnClearSearch) {
        btnClearSearch.addEventListener('click', () => {
          inputSearch.value = '';
          filterState.search = '';
          btnClearSearch.style.display = 'none';
          renderFilteredKanban();
          inputSearch.focus();
        });
      }
    }

    // Pill 标签多维筛选
    document.querySelectorAll('.filter-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        const filterType = btn.getAttribute('data-filter');
        const filterValue = btn.getAttribute('data-value');

        // 同一组 pill 切换 active
        document.querySelectorAll(`.filter-pill[data-filter="${filterType}"]`).forEach(p => p.classList.remove('active'));
        btn.classList.add('active');

        filterState[filterType] = filterValue;
        renderFilteredKanban();
      });
    });

    // 快捷键 / 聚焦搜索
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && document.activeElement !== inputSearch && !['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
        e.preventDefault();
        inputSearch?.focus();
        inputSearch?.select();
      }
    });

    // ESC 键关闭所有模态框并清空搜索
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        modalSettings.classList.remove('active');
        modalRelease.classList.remove('active');
      }
    });

    // 点击模态框背景遮罩关闭
    [modalSettings, modalRelease].forEach(modal => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) {
          modal.classList.remove('active');
        }
      });
    });
  }


  // 加载 Release Notes 草案
  async function loadReleaseDraft() {
    const version = relVersion.value.trim() || 'v1.0.0';
    try {
      const res = await fetch(`${API_BASE}/release/draft?version=${encodeURIComponent(version)}`);
      const data = await res.json();
      if (data.success) {
        relMarkdownContent.value = data.draft.markdownContent;
      } else {
        relMarkdownContent.value = '加载草案失败: ' + data.error;
      }
    } catch (err) {
      relMarkdownContent.value = '加载草案失败: ' + err.message;
    }
  }

  // 填充设置表单
  function populateSettingsForm(config) {
    if (!config) return;
    document.getElementById('cfgAuthMode').value = config.api?.authMode || 'client_credentials';
    document.getElementById('cfgBaseUrl').value = config.api?.baseUrl || 'https://open.pingcode.com';
    document.getElementById('cfgClientId').value = config.api?.clientId || '';
    document.getElementById('cfgClientSecret').value = config.api?.clientSecret || '';
    document.getElementById('cfgUsername').value = config.api?.username || '';
    document.getElementById('cfgPassword').value = config.api?.password || '';
    document.getElementById('cfgTeamDomain').value = config.api?.teamDomain || '';
    document.getElementById('cfgProjectIds').value = (config.filter?.projectIds || []).join(', ');
    document.getElementById('cfgFetchStatuses').value = (config.filter?.fetchStatuses || []).join(', ');
    document.getElementById('cfgCompletedStatus').value = config.workflow?.completedTargetStatus || '待部署';
    document.getElementById('cfgPollInterval').value = config.pollIntervalMinutes ?? 10;
    document.getElementById('cfgAutoTransition').checked = !!config.workflow?.autoStatusTransition;
    document.getElementById('cfgMockMode').checked = !!config.mockMode;
    document.getElementById('cfgEnableWatcher').checked = config.workflow?.enableFileWatcher !== false;
    document.getElementById('cfgDownloadAssets').checked = config.workflow?.downloadAssets !== false;
    // 触发表单切换
    window.app.toggleAuthMode();
  }

  // 获取设置表单 Payload
  function getSettingsPayload() {
    const fetchStatusesRaw = document.getElementById('cfgFetchStatuses').value;
    const fetchStatuses = fetchStatusesRaw.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    const authMode = document.getElementById('cfgAuthMode').value;

    return {
      api: {
        baseUrl: document.getElementById('cfgBaseUrl').value.trim(),
        clientId: document.getElementById('cfgClientId').value.trim(),
        clientSecret: document.getElementById('cfgClientSecret').value.trim(),
        authMode,
        username: document.getElementById('cfgUsername').value.trim(),
        password: document.getElementById('cfgPassword').value.trim(),
        teamDomain: document.getElementById('cfgTeamDomain').value.trim(),
      },
      filter: {
        projectIds: document.getElementById('cfgProjectIds').value
          .split(/[,，]/).map(s => s.trim()).filter(Boolean),
        fetchStatuses: fetchStatuses.length > 0 ? fetchStatuses : ['未开始', '待办', '进行中'],
      },
      workflow: {
        completedTargetStatus: document.getElementById('cfgCompletedStatus').value.trim() || '待部署',
        autoStatusTransition: document.getElementById('cfgAutoTransition').checked,
        enableFileWatcher: document.getElementById('cfgEnableWatcher').checked,
        downloadAssets: document.getElementById('cfgDownloadAssets').checked,
      },
      pollIntervalMinutes: parseInt(document.getElementById('cfgPollInterval').value, 10) || 0,
      mockMode: document.getElementById('cfgMockMode').checked,
    };
  }


  // Toast 提示
  function showToast(msg, type = 'info') {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    const iconMap = { success: '✅', error: '❌', info: 'ℹ️' };
    toast.innerHTML = `<span>${iconMap[type] || 'ℹ️'}</span><span>${escapeHtml(msg)}</span>`;
    toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // 启动初始化
  document.addEventListener('DOMContentLoaded', init);
})();

