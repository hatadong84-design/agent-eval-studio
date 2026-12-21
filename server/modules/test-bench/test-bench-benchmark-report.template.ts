import type {
  TestBenchmarkDetail,
  TestBenchmarkResultCell,
  TestBenchmarkRow,
  TestBenchmarkSlot,
} from '@shared/api.interface';
import { escapeHtml } from './test-bench-report-format';

const fmt = (value: number, digits = 1): string =>
  Number.isFinite(value) ? value.toFixed(digits) : '—';

const pillClass = (label: string): string => {
  if (label === '综合推荐') return 'pill pill-brand';
  if (label === '基准') return 'pill pill-ok';
  if (label === '切换失败') return 'pill pill-fail';
  if (label === '执行中') return 'pill pill-warn';
  return 'pill pill-muted';
};

const verdictClass = (verdict: string): string => {
  if (verdict === 'pass') return 'ok';
  if (verdict === 'fail') return 'fail';
  if (verdict === 'unsupported' || verdict === 'not_applicable') {
    return 'muted';
  }
  return 'warn';
};

const layerRows = (cell: TestBenchmarkResultCell): string =>
  cell.layers
    .map(
      (layer) =>
        `<div class="cmp-layer"><span class="cmp-layer-name">${escapeHtml(
          layer.label,
        )}</span><span class="cmp-layer-state${layer.issue ? ' is-issue' : ''}">${escapeHtml(
          layer.status,
        )}</span><span class="cmp-layer-metric">${escapeHtml(
          layer.metric,
        )}</span></div>`,
    )
    .join('');

const completedSlots = (detail: TestBenchmarkDetail): TestBenchmarkSlot[] =>
  detail.slots.filter((slot) => slot.status === 'completed');

const slotHeader = (slot: TestBenchmarkSlot): string =>
  `<th class="model-col"><span class="model-name">${escapeHtml(
    slot.modelLabel,
  )}</span></th>`;

const failedCell = (slot: TestBenchmarkSlot): string => `
  <td class="cell-failed" rowspan="6">
    <strong>切换失败</strong>
    <p>${escapeHtml(slot.errorMessage)}</p>
    <code>${escapeHtml(slot.errorCode)}</code>
  </td>`;

const bestTag = (
  slot: TestBenchmarkSlot,
  key: keyof TestBenchmarkSlot['best'],
  label: string,
): string =>
  slot.best[key] ? `<span class="best-tag">${label}</span>` : '';

const metricCell = (
  slot: TestBenchmarkSlot,
  row: number,
): string => {
  if (slot.status === 'failed') return '';
  if (slot.status !== 'completed' || !slot.metrics) {
    return '<td class="cell-pending">执行中</td>';
  }
  const metrics = slot.metrics;
  if (row === 0) {
    return `<td class="cell-best-wrap${slot.best.accuracy ? ' cell-best' : ''}"><div class="metric-value">${fmt(
      metrics.validPassRate,
    )}%${bestTag(slot, 'accuracy', '最准')}</div><div class="metric-sub">通过 ${
      metrics.pass
    } · 未通过 ${metrics.fail} · 不支持 ${metrics.unsupported}</div></td>`;
  }
  if (row === 1) {
    const speed =
      metrics.speedupPercent !== null && metrics.speedupPercent > 0
        ? `<span class="delta-good">较基准 +${fmt(
            metrics.speedupPercent,
          )}%</span>`
        : '';
    return `<td class="cell-best-wrap${slot.best.speed ? ' cell-best' : ''}"><div class="metric-value">${fmt(
      metrics.medianDurationSec,
    )}s${bestTag(slot, 'speed', '最快')}</div><div class="metric-sub">P90 ${fmt(
      metrics.p90DurationSec,
    )}s ${speed}</div></td>`;
  }
  if (row === 2) {
    return `<td class="cell-best-wrap${slot.best.concise ? ' cell-best' : ''}"><div class="metric-value">${metrics.avgChars} 字${bestTag(
      slot,
      'concise',
      '最精简',
    )}</div><div class="metric-sub">冗余 ${metrics.redundantCount} 条</div></td>`;
  }
  if (row === 3) {
    const recall =
      metrics.avgRecallScore === null
        ? '—'
        : metrics.avgRecallScore.toFixed(3);
    return `<td class="cell-best-wrap${slot.best.tools ? ' cell-best' : ''}"><div class="metric-value">${fmt(
      metrics.avgToolCalls,
    )} 次/题${bestTag(slot, 'tools', '最省')}</div><div class="metric-sub">知识命中 ${fmt(
      metrics.knowledgeHitRate,
    )}% · 均分 ${recall}</div></td>`;
  }
  if (row === 4) {
    return `<td><div class="layer-short">① ${
      metrics.fourLayerShortfalls.prompt_output ?? 0
    } · ② ${metrics.fourLayerShortfalls.knowledge_rag ?? 0} · ③ ${
      metrics.fourLayerShortfalls.tool_api ?? 0
    } · ④ ${
      metrics.fourLayerShortfalls.data_efficiency ?? 0
    }</div></td>`;
  }
  return '<td><span class="muted-text">已完成</span></td>';
};

const renderMatrix = (detail: TestBenchmarkDetail): string => {
  const rows = [
    '有效通过率',
    '响应速度（中位 / P90）',
    '精简度（字数 / 冗余）',
    '工具调用与知识库',
    '四层短板汇总',
    '单组合操作',
  ];
  const head = detail.slots.map(slotHeader).join('');
  const body = rows
    .map((label, row) => {
      const cells = detail.slots
        .map((slot) => {
          if (slot.status === 'failed') {
            return row === 0 ? failedCell(slot) : '';
          }
          return metricCell(slot, row);
        })
        .join('');
      return `<tr><th class="dim-col">${escapeHtml(label)}</th>${cells}</tr>`;
    })
    .join('');
  return `<section class="card">
    <div class="section-head"><h2>核心维度横向对比</h2><span>仅在已完结组合间标记最优值</span></div>
    <div class="table-wrap">
      <table class="matrix-table" style="--col-cnt:${detail.slots.length}">
        <thead>
          <tr><th class="dim-col">对比维度</th>${head}</tr>
          <tr><th class="dim-col">状态 / 批次</th>${detail.slots
            .map(
              (slot) =>
                `<th class="status-col"><span class="${pillClass(
                  slot.recommendationLabel,
                )}">${escapeHtml(
                  slot.recommendationLabel,
                )}</span><span class="batch-id">批次 -${escapeHtml(
                  slot.batchShortId,
                )}</span></th>`,
            )
            .join('')}</tr>
        </thead>
        <tbody>${body}</tbody>
      </table>
    </div>
  </section>`;
};

const diffCell = (cell: TestBenchmarkResultCell | undefined): string => {
  if (!cell) return '<td class="cell-empty">—</td>';
  const tags = cell.tags
    .slice(0, 2)
    .map((tag) => `<span class="mini-tag">${escapeHtml(tag)}</span>`)
    .join('');
  return `<td><div class="run-status"><span class="dot ${verdictClass(
    cell.verdict,
  )}"></span><span>${escapeHtml(
    cell.verdictLabel,
  )}</span></div><div class="mini-tags">${tags}</div><div class="run-metrics">${fmt(
    cell.durationSec,
  )}s · ${cell.charCount} 字 · ${cell.toolCallCount} 次</div></td>`;
};

const modalTemplate = (
  row: TestBenchmarkRow,
  slots: TestBenchmarkSlot[],
): string => {
  const cells = row.cells
    .map((cell) => {
      const slot = slots.find((item) => item.order === cell.order);
      if (!slot) return '';
      return `<div class="cmp-col">
        <div class="cmp-head"><strong>${escapeHtml(
          slot.modelLabel,
        )}</strong><span class="${pillClass(
          slot.recommendationLabel,
        )}">${escapeHtml(slot.recommendationLabel)}</span></div>
        <div class="cmp-metrics">${escapeHtml(
          cell.verdictLabel,
        )} · ${fmt(cell.durationSec)}s · ${cell.charCount} 字 · ${
          cell.toolCallCount
        } 次工具</div>
        <div class="cmp-ans">${escapeHtml(cell.answerSummary || '暂无回答摘要')}</div>
        <div class="cmp-layers">${layerRows(cell)}</div>
      </div>`;
    })
    .join('');
  return `<template id="bench-modal-${row.seq}" data-bench-seq="${row.seq}">
    <div class="modal-title">Q${row.seq} · ${escapeHtml(row.moduleLabel)}</div>
    <p class="modal-question">${escapeHtml(row.question || '—')}</p>
    <div class="compare-cols">${cells}</div>
  </template>`;
};

const renderDiff = (detail: TestBenchmarkDetail): string => {
  const slots = completedSlots(detail);
  const rows = detail.rows.filter((row) => row.isDiff);
  const head = slots
    .map(
      (slot) =>
        `<th class="model-col">${escapeHtml(slot.modelLabel)}</th>`,
    )
    .join('');
  const body = rows
    .map((row) => {
      const cells = slots
        .map((slot) =>
          diffCell(row.cells.find((cell) => cell.order === slot.order)),
        )
        .join('');
      return `<tr class="diff-row" data-open-seq="${row.seq}" tabindex="0" aria-label="查看 Q${row.seq} 同题对照">
        <td class="q-id">Q${row.seq}</td>
        <td><div class="q-title">${escapeHtml(
          row.question || '—',
        )}</div><span class="q-mod">${escapeHtml(
          row.moduleLabel,
        )}</span></td>${cells}</tr>`;
    })
    .join('');
  const empty = rows.length === 0
    ? '<p class="empty">暂无达到分歧或 5s 耗时差的题目。</p>'
    : '';
  const templates = rows
    .map((row) => modalTemplate(row, slots))
    .join('');
  return `<section class="card">
    <div class="section-head"><h2>关键分歧题与耗时差异</h2><span>${rows.length} 题满足「结论不同或耗时差 ≥5s」</span></div>
    ${empty}
    ${
      rows.length > 0
        ? `<div class="table-wrap"><table class="diff-table" style="--col-cnt:${slots.length}"><thead><tr><th class="q-id-col">题号</th><th>测试问题与模块</th>${head}</tr></thead><tbody>${body}</tbody></table></div>`
        : ''
    }
  </section>
  ${templates}
  <div class="modal-backdrop" id="bench-modal" hidden role="dialog" aria-modal="true" aria-labelledby="bench-modal-title" tabindex="-1">
    <div class="detail-modal">
      <div class="modal-header"><h3 id="bench-modal-title">同题多模型对照</h3><button type="button" class="modal-close" id="bench-modal-close" aria-label="关闭">×</button></div>
      <div class="modal-body" id="bench-modal-body"></div>
      <div class="modal-footer"><span id="bench-modal-count"></span><span class="footer-actions"><button type="button" class="btn btn-secondary" id="bench-modal-prev">上一题</button><button type="button" class="btn btn-secondary" id="bench-modal-next">下一题</button><button type="button" class="btn btn-primary" id="bench-modal-done">关闭</button></span></div>
    </div>
  </div>`;
};

const script = `
  <script>
  (function(){
    var modal = document.getElementById('bench-modal');
    var body = document.getElementById('bench-modal-body');
    var title = document.getElementById('bench-modal-title');
    var count = document.getElementById('bench-modal-count');
    var prev = document.getElementById('bench-modal-prev');
    var next = document.getElementById('bench-modal-next');
    var done = document.getElementById('bench-modal-done');
    var close = document.getElementById('bench-modal-close');
    var templates = Array.prototype.slice.call(document.querySelectorAll('template[data-bench-seq]'));
    var seqs = templates.map(function(t){ return t.getAttribute('data-bench-seq'); });
    var current = -1;
    function setModal(seq){
      var template = document.getElementById('bench-modal-' + seq);
      if(!template) return;
      current = seqs.indexOf(String(seq));
      var fragment = template.content.cloneNode(true);
      body.replaceChildren(fragment);
      title.textContent = '同题多模型对照 · Q' + seq;
      count.textContent = '第 ' + (current + 1) + ' / ' + seqs.length + ' 题';
      prev.disabled = current <= 0;
      next.disabled = current < 0 || current >= seqs.length - 1;
      modal.hidden = false;
      document.body.style.overflow = 'hidden';
      modal.focus();
    }
    function closeModal(){
      modal.hidden = true;
      document.body.style.overflow = '';
      body.replaceChildren();
      current = -1;
    }
    function step(delta){
      if(current < 0) return;
      var nextIndex = current + delta;
      if(nextIndex < 0 || nextIndex >= seqs.length) return;
      setModal(seqs[nextIndex]);
    }
    document.addEventListener('click', function(event){
      var row = event.target.closest ? event.target.closest('[data-open-seq]') : null;
      if(row){ event.preventDefault(); setModal(row.getAttribute('data-open-seq')); }
    });
    document.addEventListener('keydown', function(event){
      if(modal.hidden) return;
      if(event.key === 'Escape') closeModal();
      if(event.key === 'ArrowLeft') { event.preventDefault(); step(-1); }
      if(event.key === 'ArrowRight') { event.preventDefault(); step(1); }
    });
    [prev, next, done, close].forEach(function(button){
      if(button) button.addEventListener('click', function(){
        if(button === prev) step(-1);
        else if(button === next) step(1);
        else closeModal();
      });
    });
    if(modal) modal.addEventListener('click', function(event){
      if(event.target === modal) closeModal();
    });
    var print = document.getElementById('bench-print');
    if(print) print.addEventListener('click', function(){ window.print(); });
  })();
  </script>`;

export const buildBenchmarkReportHtml = (
  detail: TestBenchmarkDetail,
): string => {
  const completed = completedSlots(detail);
  const failed = detail.slots.filter((slot) => slot.status === 'failed');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(detail.title)}</title>
<style>
:root{--bg:#f5f6f8;--surface:#fff;--brand:#2563eb;--fail:#dc2626;--warn:#b45309;--ok:#15803d;--border:#e5e7eb;--text:#111827;--muted:#6b7280;--soft:#f9fafb;--shadow:0 8px 24px rgba(15,23,42,.06)}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.shell{max-width:1160px;margin:0 auto;padding:24px 20px 48px}.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:18px 20px;margin-bottom:14px}
.hero{display:flex;justify-content:space-between;gap:16px;align-items:flex-start}.hero h1{margin:0;font-size:20px;letter-spacing:-.02em}.meta{display:flex;flex-wrap:wrap;gap:8px 14px;margin-top:8px;color:var(--muted);font-size:12px}.meta strong{color:var(--text);font-weight:600}
.btn{border:1px solid var(--border);background:var(--surface);border-radius:8px;padding:7px 12px;font:inherit;cursor:pointer}.btn-primary{background:var(--brand);border-color:var(--brand);color:#fff}.btn-secondary:hover{border-color:#93c5fd;color:var(--brand)}
.pill{display:inline-flex;align-items:center;border-radius:999px;padding:2px 8px;font-size:11px;font-weight:600;white-space:nowrap}.pill-brand{background:#eff6ff;color:var(--brand)}.pill-ok{background:#f0fdf4;color:var(--ok)}.pill-warn{background:#fffbeb;color:var(--warn)}.pill-fail{background:#fef2f2;color:var(--fail)}.pill-muted{background:#f3f4f6;color:#4b5563}
.verdict{border:1px solid #bfdbfe;background:#eff6ff;border-radius:10px;padding:13px 15px;margin-top:14px;color:#1e3a8a;font-size:13px}.verdict strong{display:block;margin-bottom:3px;color:#1d4ed8}
.section-head{display:flex;justify-content:space-between;align-items:baseline;gap:12px;margin-bottom:12px}.section-head h2{margin:0;font-size:15px}.section-head span{color:var(--muted);font-size:12px}
.table-wrap{width:100%;overflow-x:auto;border:1px solid var(--border);border-radius:10px}table{border-collapse:collapse;width:100%;min-width:820px}.matrix-table{min-width:max(720px,calc(164px + var(--col-cnt,4) * 208px))}.matrix-table th,.matrix-table td{border-bottom:1px solid var(--border);border-right:1px solid var(--border);padding:10px 12px;vertical-align:top;text-align:left}.matrix-table tr:last-child th,.matrix-table tr:last-child td{border-bottom:0}.matrix-table th:last-child,.matrix-table td:last-child{border-right:0}
.matrix-table thead th{background:#f8fafc;font-size:12px}.dim-col{position:sticky;left:0;z-index:2;width:180px;min-width:150px;color:#374151;background:#fbfcfe!important;box-shadow:1px 0 0 #e5e7eb}.matrix-table thead .dim-col{background:#f8fafc!important;z-index:3}.matrix-table tbody tr{background:#fff}.matrix-table tbody tr:nth-child(even){background:#fcfcfd}.matrix-table tbody tr:hover{background:#f8fbff}.matrix-table tbody .dim-col{background:#fff!important}.matrix-table tbody tr:nth-child(even) .dim-col{background:#fcfcfd!important}.matrix-table tbody tr:hover .dim-col{background:#f8fbff!important}.model-col{min-width:190px}.model-name{display:block;font-size:13px;font-weight:700;margin-bottom:5px}.batch-id{display:block;margin-top:4px;color:var(--muted);font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}.status-col{padding-top:8px!important;padding-bottom:8px!important}
.metric-value{font-size:17px;font-weight:700;line-height:1.2}.metric-sub{color:var(--muted);font-size:11px;margin-top:4px;white-space:nowrap}.cell-best{background:#f5f9ff}.cell-best-wrap{position:relative}.best-tag{display:inline-block;margin-left:6px;background:#dbeafe;color:var(--brand);border-radius:999px;padding:1px 6px;font-size:10px;font-weight:700;vertical-align:middle}.delta-good{color:var(--ok);font-weight:600}
.cell-failed{background:#fff8f8;color:var(--fail);vertical-align:middle!important;min-width:190px}.cell-failed strong{font-size:13px}.cell-failed p{margin:5px 0;color:#991b1b;font-size:12px}.cell-failed code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;background:#fee2e2;border-radius:4px;padding:1px 5px}.cell-pending{color:var(--warn);background:#fffbeb;font-size:12px}.cell-empty{color:var(--muted);text-align:center}.layer-short{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:#374151}.muted-text{color:var(--muted);font-size:12px}
.diff-table{min-width:max(760px,calc(320px + var(--col-cnt,4) * 165px))}.diff-table th,.diff-table td{border-bottom:1px solid var(--border);border-right:1px solid var(--border);padding:9px 10px;text-align:left;vertical-align:top}.diff-table th:last-child,.diff-table td:last-child{border-right:0}.diff-table thead th{background:#f8fafc;font-size:12px}.diff-row{cursor:pointer}.diff-row:hover{background:#f8fbff}.diff-row:nth-child(even){background:#fcfcfd}.diff-row:nth-child(even) .q-id{background:#fcfcfd}.diff-row:hover .q-id{background:#f8fbff}.q-id,.q-id-col{width:64px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--brand);font-weight:700}.q-id{position:sticky;left:0;z-index:2;background:#fff;box-shadow:1px 0 0 #e5e7eb}.q-id-col{position:sticky;left:0;z-index:3;background:#f8fafc;box-shadow:1px 0 0 #e5e7eb}.q-title{font-weight:600;margin-bottom:3px}.q-mod{color:var(--muted);font-size:11px}.run-status{display:flex;align-items:center;gap:6px;font-weight:600;font-size:12px}.dot{width:6px;height:6px;border-radius:50%;display:inline-block;background:#9ca3af}.dot.ok{background:var(--ok)}.dot.fail{background:var(--fail)}.dot.warn{background:var(--warn)}.dot.muted{background:#9ca3af}.mini-tags{display:flex;gap:4px;flex-wrap:wrap;margin-top:4px}.mini-tag{background:#f3f4f6;color:#4b5563;border-radius:4px;padding:1px 5px;font-size:10px}.run-metrics{color:var(--muted);font-size:10px;margin-top:4px;font-variant-numeric:tabular-nums}
.empty{color:var(--muted);text-align:center;padding:26px 0;margin:0}
.modal-backdrop{position:fixed;inset:0;background:rgba(15,23,42,.44);display:flex;align-items:center;justify-content:center;padding:24px;z-index:50}.modal-backdrop[hidden]{display:none}.detail-modal{width:min(980px,100%);max-height:86vh;background:var(--surface);border-radius:14px;box-shadow:0 24px 80px rgba(15,23,42,.24);display:flex;flex-direction:column;overflow:hidden}.modal-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 18px;border-bottom:1px solid var(--border)}.modal-header h3{margin:0;font-size:15px}.modal-close{border:0;background:transparent;font-size:22px;line-height:1;cursor:pointer;color:var(--muted)}.modal-body{padding:16px 18px;overflow:auto}.modal-title{font-size:14px;font-weight:700}.modal-question{margin:4px 0 14px;color:#374151;font-size:12px}.compare-cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:12px;align-items:stretch;flex-shrink:0}.cmp-col{min-width:0;border:1px solid var(--border);border-radius:10px;padding:12px;background:#fcfdff}.cmp-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px}.cmp-metrics{color:var(--muted);font-size:11px;margin:6px 0}.cmp-ans{background:#f8fafc;border:1px solid #eef2f7;border-radius:8px;padding:9px;color:#374151;font-size:12px;line-height:1.6;max-height:180px;overflow:auto}.cmp-layers{margin-top:9px;display:flex;flex-direction:column;gap:5px}.cmp-layer{display:grid;grid-template-columns:76px 70px 1fr;gap:6px;font-size:10px;align-items:baseline}.cmp-layer-name{color:#374151;font-weight:600}.cmp-layer-state{color:var(--muted)}.cmp-layer-state.is-issue{color:var(--warn);font-weight:600}.cmp-layer-metric{color:#6b7280;word-break:break-word}.modal-footer{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:12px 18px;border-top:1px solid var(--border);color:var(--muted);font-size:12px}.footer-actions{display:flex;gap:8px}
@media(max-width:720px){.shell{padding:14px 10px 30px}.hero{flex-direction:column}.section-head{flex-direction:column;align-items:flex-start}.compare-cols{grid-template-columns:1fr}.detail-modal{max-height:92vh}}
@media print{body{background:#fff}.shell{max-width:none;padding:0}.card{break-inside:avoid;box-shadow:none}.btn,#bench-print,.modal-backdrop{display:none!important}.table-wrap{overflow:visible}table,.matrix-table,.diff-table{min-width:0}.matrix-table th,.matrix-table td,.diff-table th,.diff-table td{padding:6px}.diff-row{transform:none!important;box-shadow:none!important}.pill,.best-tag{box-shadow:none!important}}
</style>
</head>
<body>
<div class="shell">
  <header class="card hero">
    <div>
      <h1>${escapeHtml(detail.title)}</h1>
      <div class="meta">
        <span>横评组 <strong>${escapeHtml(detail.groupId)}</strong></span>
        <span>题库 <strong>${escapeHtml(detail.datasetName)}</strong></span>
        <span>发起 <strong>${escapeHtml(detail.createdAt.replace('T', ' ').slice(0, 19))}</strong></span>
        <span>组合 <strong>${detail.completedSlots}/${detail.totalSlots}</strong></span>
        <span>AI 复核 <strong>${escapeHtml(detail.aiReviewVersion)}</strong></span>
        ${failed.length > 0 ? `<span class="pill pill-fail">${failed.length} 组切换失败</span>` : ''}
      </div>
    </div>
    <button type="button" class="btn btn-primary" id="bench-print">打印 / 导出 PDF</button>
  </header>
  <section class="card">
    <div class="section-head"><h2>一句话选型结论</h2><span>按有效通过率、速度与精简度规则生成</span></div>
    <div class="verdict"><strong>选型建议</strong>${escapeHtml(detail.conclusion)}</div>
  </section>
  ${renderMatrix(detail)}
  ${renderDiff(detail)}
</div>
${script}
</body>
</html>`;
};
