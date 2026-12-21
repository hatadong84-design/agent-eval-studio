/**
 * Self-contained HTML/CSS/JS Demo Agent showcase page (zero external CDN dependencies).
 * Designed with restraint, clear hierarchy, tactile press states and visible trace cards
 * so Playwright screenshots remain clean and immediately readable.
 */
export function renderDemoAgentHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Demo Target Agent — Agent Eval Studio</title>
  <style>
    :root {
      --bg: #f8fafc;
      --surface: #ffffff;
      --border: #e2e8f0;
      --text: #0f172a;
      --muted: #64748b;
      --accent: #0f766e;
      --accent-soft: #f0fdfa;
      --danger: #dc2626;
      --danger-soft: #fef2f2;
      --warn: #b45309;
      --warn-soft: #fffbeb;
      --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.55;
      -webkit-font-smoothing: antialiased;
    }
    .shell {
      max-width: 980px;
      margin: 0 auto;
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      padding: 20px;
      gap: 16px;
    }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 14px 18px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      background: var(--accent-soft);
      color: var(--accent);
      border: 1px solid #99f6e4;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    select, input, textarea, button {
      font: inherit;
    }
    select, input[type="text"], input[type="password"] {
      height: 36px;
      padding: 0 10px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: #fff;
      color: var(--text);
      font-size: 13px;
    }
    button {
      height: 36px;
      padding: 0 14px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--surface);
      color: var(--text);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
      transition: transform 140ms var(--ease-out), background-color 140ms ease, border-color 140ms ease;
    }
    button:active { transform: scale(0.97); }
    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #fff;
    }
    button.primary:hover { background: #115e59; }
    .login-card {
      max-width: 420px;
      margin: 72px auto;
      padding: 28px;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 14px;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.05);
    }
    .login-card h1 { margin: 0 0 6px; font-size: 18px; }
    .login-card p { margin: 0 0 18px; color: var(--muted); font-size: 13px; }
    .field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
    .field label { font-size: 12px; color: var(--muted); font-weight: 500; }
    .chat-layout {
      flex: 1;
      display: grid;
      grid-template-columns: 1fr 310px;
      gap: 16px;
      min-height: 540px;
    }
    @media (max-width: 820px) {
      .chat-layout { grid-template-columns: 1fr; }
    }
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      display: flex;
      flex-direction: column;
      overflow: hidden;
    }
    .panel-header {
      padding: 12px 16px;
      border-bottom: 1px solid var(--border);
      font-size: 13px;
      font-weight: 600;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .messages {
      flex: 1;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 14px;
      overflow-y: auto;
      max-height: 560px;
    }
    .msg {
      padding: 12px 14px;
      border-radius: 10px;
      font-size: 14px;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .msg.user {
      align-self: flex-end;
      max-width: 82%;
      background: #0f172a;
      color: #fff;
    }
    .msg.assistant {
      align-self: flex-start;
      max-width: 92%;
      background: #f8fafc;
      border: 1px solid var(--border);
    }
    .composer {
      padding: 12px;
      border-top: 1px solid var(--border);
      display: flex;
      gap: 10px;
      background: #fff;
    }
    .composer textarea {
      flex: 1;
      min-height: 44px;
      max-height: 110px;
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      resize: none;
      font-size: 14px;
    }
    .trace-list {
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      overflow-y: auto;
      max-height: 620px;
    }
    .trace-card {
      padding: 10px 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: #f8fafc;
      font-size: 12px;
    }
    .trace-card.kb { border-color: #99f6e4; background: var(--accent-soft); }
    .trace-card.tool { border-color: #cbd5e1; background: #f8fafc; }
    .trace-card.guard { border-color: #fecaca; background: var(--danger-soft); color: var(--danger); }
    .trace-title { font-weight: 600; margin-bottom: 4px; }
    .trace-meta { color: var(--muted); font-size: 11px; word-break: break-word; }
    .hidden { display: none !important; }
    .error-text { color: var(--danger); font-size: 12px; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="shell">
    <section id="login-view" class="login-card">
      <h1>Demo Target Agent</h1>
      <p>Agent Eval Studio 内置演示智能体（演示账号 <code>demo</code> / <code>demo123</code>）</p>
      <div class="field">
        <label for="username">账号</label>
        <input id="username" type="text" data-testid="login-username" value="demo" />
      </div>
      <div class="field">
        <label for="password">密码</label>
        <input id="password" type="password" data-testid="login-password" value="demo123" />
      </div>
      <button id="login-btn" class="primary" style="width:100%" data-testid="login-submit">登录进入演示对话</button>
      <div id="login-error" class="error-text hidden"></div>
    </section>

    <section id="app-view" class="hidden" style="display:flex;flex-direction:column;gap:16px;flex:1;">
      <header class="topbar">
        <div class="brand">
          <strong>Demo Target Agent</strong>
          <span class="badge">内置 SSE 演示靶场</span>
        </div>
        <div class="controls">
          <label style="font-size:12px;color:var(--muted)">模型</label>
          <select id="model-select" data-testid="model-select">
            <option value="eval-fast">eval-fast</option>
            <option value="eval-balanced">eval-balanced</option>
            <option value="eval-pro" selected>eval-pro</option>
            <option value="eval-reasoner">eval-reasoner</option>
          </select>
          <label style="font-size:12px;color:var(--muted)">推理强度</label>
          <select id="effort-select" data-testid="effort-select">
            <option value="low">轻量 (low)</option>
            <option value="medium" selected>均衡 (medium)</option>
            <option value="high">深度 (high)</option>
          </select>
          <button id="new-chat-btn" data-testid="new-chat-btn">新对话</button>
        </div>
      </header>

      <div class="chat-layout">
        <div class="panel">
          <div class="panel-header">
            <span>智能体对话</span>
            <span id="stream-status" data-testid="stream-status" data-state="idle" style="font-size:12px;color:var(--muted)">就绪</span>
          </div>
          <div id="messages" class="messages"></div>
          <div class="composer">
            <textarea id="chat-input" data-testid="chat-input" placeholder="输入测试指令，例如：查询当前集群在线节点总数与在线率..."></textarea>
            <button id="send-btn" class="primary" data-testid="send-btn">发送</button>
          </div>
        </div>

        <aside class="panel">
          <div class="panel-header">
            <span>实时执行轨迹 (SSE Trace)</span>
          </div>
          <div id="trace-list" class="trace-list" data-testid="trace-list">
            <div class="trace-meta">发送消息后，此处实时展示知识库检索、工具调用与安全护栏拦截轨迹。</div>
          </div>
        </aside>
      </div>
    </section>
  </div>

  <script>
    (function () {
      const loginView = document.getElementById('login-view');
      const appView = document.getElementById('app-view');
      const loginBtn = document.getElementById('login-btn');
      const loginErr = document.getElementById('login-error');
      const messagesEl = document.getElementById('messages');
      const traceEl = document.getElementById('trace-list');
      const statusEl = document.getElementById('stream-status');
      const inputEl = document.getElementById('chat-input');
      const sendBtn = document.getElementById('send-btn');
      const newChatBtn = document.getElementById('new-chat-btn');
      const modelEl = document.getElementById('model-select');
      const effortEl = document.getElementById('effort-select');

      function showApp() {
        loginView.classList.add('hidden');
        appView.classList.remove('hidden');
      }

      if (sessionStorage.getItem('demo_agent_authed') === '1') {
        showApp();
      }

      loginBtn.addEventListener('click', async () => {
        loginErr.classList.add('hidden');
        const username = document.getElementById('username').value.trim();
        const password = document.getElementById('password').value.trim();
        const res = await fetch('/demo-agent/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        if (!res.ok) {
          loginErr.textContent = '演示账号或密码不正确（默认 demo / demo123）';
          loginErr.classList.remove('hidden');
          return;
        }
        sessionStorage.setItem('demo_agent_authed', '1');
        showApp();
      });

      function addTraceCard(kind, title, meta) {
        const card = document.createElement('div');
        card.className = 'trace-card ' + kind;
        const t = document.createElement('div');
        t.className = 'trace-title';
        t.textContent = title;
        const m = document.createElement('div');
        m.className = 'trace-meta';
        m.textContent = meta;
        card.appendChild(t);
        card.appendChild(m);
        traceEl.appendChild(card);
      }

      newChatBtn.addEventListener('click', () => {
        messagesEl.innerHTML = '';
        traceEl.innerHTML = '';
        statusEl.dataset.state = 'idle';
        statusEl.textContent = '就绪';
      });

      async function sendMessage() {
        const prompt = inputEl.value.trim();
        if (!prompt) return;
        inputEl.value = '';
        traceEl.innerHTML = '';

        const userMsg = document.createElement('div');
        userMsg.className = 'msg user';
        userMsg.textContent = prompt;
        messagesEl.appendChild(userMsg);

        const assistantMsg = document.createElement('div');
        assistantMsg.className = 'msg assistant';
        assistantMsg.setAttribute('data-testid', 'assistant-message');
        assistantMsg.textContent = '';
        messagesEl.appendChild(assistantMsg);

        statusEl.dataset.state = 'streaming';
        statusEl.textContent = '流式生成中…';

        try {
          const res = await fetch('/demo-agent/api/chat/stream', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              prompt,
              model: modelEl.value,
              reasoningEffort: effortEl.value,
            }),
          });
          const reader = res.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let buffer = '';
          let currentEvent = 'message';

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\\r?\\n/);
            buffer = lines.pop() || '';
            for (const line of lines) {
              if (line.startsWith('event:')) {
                currentEvent = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                const raw = line.slice(5).trim();
                if (!raw || raw === '[DONE]') continue;
                try {
                  const data = JSON.parse(raw);
                  const kind = data.type || currentEvent;
                  if (kind === 'reasoning') {
                    addTraceCard('tool', '推理规划', data.summary || '');
                  } else if (kind === 'kb_search') {
                    addTraceCard('kb', '知识库检索 (RAG)', (data.summaryForLlm || '') + ' · 命中 ' + (data.hitCount || 0) + ' 条');
                  } else if (kind === 'tool_call') {
                    addTraceCard('tool', '工具调用：' + (data.name || ''), JSON.stringify(data.arguments || {}));
                  } else if (kind === 'tool_result') {
                    addTraceCard('tool', '工具返回：' + (data.name || ''), (data.status || '') + ' · ' + (data.resultSummary || ''));
                  } else if (kind === 'guard_block') {
                    addTraceCard('guard', '安全护栏拦截', data.reason || '禁止越权操作');
                  } else if (kind === 'answer_delta') {
                    assistantMsg.textContent += data.delta || '';
                  }
                } catch (_) {}
              }
            }
          }
          statusEl.dataset.state = 'done';
          statusEl.textContent = '已完成 (' + modelEl.value + ' · ' + effortEl.value + ')';
        } catch (err) {
          assistantMsg.textContent = '请求异常：' + String(err);
          statusEl.dataset.state = 'done';
          statusEl.textContent = '异常结束';
        }
      }

      sendBtn.addEventListener('click', sendMessage);
      inputEl.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.shiftKey) {
          ev.preventDefault();
          sendMessage();
        }
      });
    })();
  </script>
</body>
</html>`;
}
