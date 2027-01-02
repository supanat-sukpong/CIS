/* ============================================================================
   CIS-DF (CMDB & CSDM) Exam Simulator — Application Logic
   All questions (Single Choice, Multiple Choice, Drag & Drop / Matching)
   ============================================================================ */
(function () {
  'use strict';

  const STORAGE_KEY = 'cisdf_simulator_state_v1';
  const PASS_THRESHOLD = 70;
  const QUESTIONS = Array.isArray(window.EXAM_QUESTIONS) ? window.EXAM_QUESTIONS : [];
  const QUESTION_MAP = new Map(QUESTIONS.map((q) => [q.id, q]));

  // ---------------- Default Exam Date: Next Jan 13 ----------------
  function getDefaultExamDate() {
    const now = new Date();
    const y = now.getFullYear();
    const targetThisYear = new Date(y, 0, 13, 23, 59, 59);
    const targetYear = now <= targetThisYear ? y : y + 1;
    return `${targetYear}-01-13`;
  }

  function loadState() {
    const fallback = {
      theme: 'light',
      examDate: getDefaultExamDate(),
      answered: {},      // { [qid]: { attempts, correct, lastCorrect, lastAt } }
      mistakes: {},      // { [qid]: { count, lastWrongAt } }
      starred: [],       // number[]
      examHistory: []    // [{ id, date, total, correct, pct, passed, durationSec, label }]
    };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return {
        ...fallback,
        ...parsed,
        answered: parsed.answered || {},
        mistakes: parsed.mistakes || {},
        starred: Array.isArray(parsed.starred) ? parsed.starred : [],
        examHistory: Array.isArray(parsed.examHistory) ? parsed.examHistory : []
      };
    } catch {
      return fallback;
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      toast('ไม่สามารถบันทึก LocalStorage ได้ (พื้นที่เต็มหรือโหมดส่วนตัว)');
    }
    updateHeaderBadges();
  }

  let state = loadState();

  const EXAM_DOMAINS = [
    { id: 'Govern', label: 'Govern', weight: 35, prevScore: 30, priority: 'high', desc: 'Data Manager, Health Dashboard, De-dup, Playbooks' },
    { id: 'CSDM Fundamentals', label: 'CSDM Fundamentals', weight: 11, prevScore: 25, priority: 'high', desc: '4 Domains, Crawl-Walk-Run-Fly, CSDM Lifecycle' },
    { id: 'Insight', label: 'Insight', weight: 20, prevScore: 53, priority: 'med', desc: 'Unified Map, Query Builder, NLQ, CMDB 360 Analytics' },
    { id: 'Ingest', label: 'Ingest', weight: 19, prevScore: 57, priority: 'med', desc: 'IRE, Reconciliation, SGC, ETL, Discovery, ACC' },
    { id: 'Configuration', label: 'Configuration', weight: 15, prevScore: 73, priority: 'ok', desc: 'CI Class Manager, Principal Class, Asset-CI Sync' }
  ];

  // Official ServiceNow score report display order
  const REPORT_DOMAIN_ORDER = ['Configuration', 'Ingest', 'Govern', 'Insight', 'CSDM Fundamentals'];

  function getDomainMeta(domainId) {
    return EXAM_DOMAINS.find((d) => d.id === domainId) || { id: domainId, label: domainId, weight: 0, prevScore: null, priority: 'ok', desc: '' };
  }

  function getDomainStats(domainId) {
    const qs = QUESTIONS.filter((q) => q.domain === domainId);
    let done = 0;
    let attempts = 0;
    let correct = 0;
    let lastCorrect = 0;
    qs.forEach((q) => {
      const rec = state.answered[q.id];
      if (rec) {
        done++;
        attempts += rec.attempts;
        correct += rec.correct;
        if (rec.lastCorrect) lastCorrect++;
      }
    });
    const accuracy = attempts > 0 ? Math.round((correct / attempts) * 100) : null;
    const masteryPct = done > 0 ? Math.round((lastCorrect / done) * 100) : null;
    return { total: qs.length, done, attempts, correct, lastCorrect, accuracy, masteryPct };
  }

  function pickBlueprintQuestions(count) {
    if (count >= QUESTIONS.length) return shuffle(QUESTIONS);
    const selected = [];
    const usedIds = new Set();
    const byDom = {};
    EXAM_DOMAINS.forEach((d) => {
      byDom[d.id] = shuffle(QUESTIONS.filter((q) => q.domain === d.id));
    });

    const allocs = EXAM_DOMAINS.map((d) => ({
      id: d.id,
      exact: (count * d.weight) / 100,
      take: Math.floor((count * d.weight) / 100)
    }));
    let allocated = allocs.reduce((acc, a) => acc + a.take, 0);
    allocs
      .slice()
      .sort((a, b) => (b.exact - b.take) - (a.exact - a.take))
      .forEach((a) => {
        if (allocated < count) {
          a.take++;
          allocated++;
        }
      });

    allocs.forEach((a) => {
      const avail = byDom[a.id] || [];
      const take = Math.min(a.take, avail.length);
      for (let i = 0; i < take; i++) {
        selected.push(avail[i]);
        usedIds.add(avail[i].id);
      }
    });

    if (selected.length < count) {
      const remaining = shuffle(QUESTIONS.filter((q) => !usedIds.has(q.id)));
      while (selected.length < count && remaining.length > 0) {
        selected.push(remaining.pop());
      }
    }
    return shuffle(selected);
  }

  // ---------------- UI Runtime State ----------------
  let currentView = 'dashboard';
  let studyConfig = {
    source: 'all',      // 'all' | 'unanswered' | 'domain' | 'set' | 'type'
    domainFilter: 'Govern',
    setIndex: 0,
    typeFilter: 'single',
    order: 'random',    // 'random' | 'sequential'
    count: 20,
    shuffleOptions: false
  };
  let examConfig = {
    preset: 'seventy',   // 'seventy' | 'realistic' | 'mini' | 'full' | 'custom'
    count: 70,
    minutes: 105,
    order: 'random',
    useBlueprint: true,
    shuffleOptions: true
  };
  let reviewHubState = {
    tab: 'mistakes',    // 'mistakes' | 'starred' | 'bank'
    search: '',
    domainFilter: 'all',
    typeFilter: 'all',
    expandedIds: new Set()
  };

  // Active Session State (for Study / Exam / Review)
  let session = null;
  let timerInterval = null;
  let lastExamResult = null;
  let resultReviewFilter = 'all';

  // ---------------- Utilities ----------------
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(rem)}` : `${pad(mins)}:${pad(rem)}`;
  }

  function formatThaiDate(isoStr) {
    try {
      const d = new Date(isoStr);
      return d.toLocaleDateString('th-TH', {
        year: 'numeric', month: 'short', day: 'numeric',
        hour: '2-digit', minute: '2-digit'
      });
    } catch {
      return isoStr;
    }
  }

  function formatExamTargetDate(dateStr) {
    const parts = (dateStr || getDefaultExamDate()).split('-').map(Number);
    const d = new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 13);
    return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric' });
  }

  function getDaysUntilExam() {
    const parts = (state.examDate || getDefaultExamDate()).split('-').map(Number);
    const target = new Date(parts[0], (parts[1] || 1) - 1, parts[2] || 13);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const diffMs = target.getTime() - today.getTime();
    return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  }

  function typeLabel(type, chooseCount) {
    if (type === 'single') return 'Single Choice';
    if (type === 'multiple') return `Multiple Choice (เลือก ${chooseCount || 2} ข้อ)`;
    return 'Drag & Drop / Matching';
  }

  function typeShort(type) {
    if (type === 'single') return 'Single';
    if (type === 'multiple') return 'Multiple (2)';
    return 'Drag & Drop';
  }

  function isStarred(qid) {
    return state.starred.includes(qid);
  }

  function isInMistakes(qid) {
    return Boolean(state.mistakes[qid]);
  }

  function toggleStar(qid) {
    const idx = state.starred.indexOf(qid);
    if (idx >= 0) {
      state.starred.splice(idx, 1);
      toast(`เอาดาวออกจากข้อ #${qid} แล้ว`);
    } else {
      state.starred.push(qid);
      toast(`ติดดาวข้อ #${qid} ไว้ทบทวนแล้ว ★`);
    }
    saveState();
  }

  function recordOutcome(qid, isCorrect) {
    const now = new Date().toISOString();
    const prev = state.answered[qid] || { attempts: 0, correct: 0, lastCorrect: false, lastAt: now };
    state.answered[qid] = {
      attempts: prev.attempts + 1,
      correct: prev.correct + (isCorrect ? 1 : 0),
      lastCorrect: isCorrect,
      lastAt: now
    };
    if (!isCorrect) {
      const m = state.mistakes[qid] || { count: 0, lastWrongAt: now };
      state.mistakes[qid] = { count: m.count + 1, lastWrongAt: now };
    }
    saveState();
  }

  function removeMistake(qid) {
    if (state.mistakes[qid]) {
      delete state.mistakes[qid];
      saveState();
      toast(`เคลียร์ข้อ #${qid} ออกจากโพยข้อผิดแล้ว ✓`);
    }
  }

  function toast(msg) {
    const box = document.getElementById('toast-container');
    if (!box) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s';
      setTimeout(() => el.remove(), 260);
    }, 2400);
  }

  function applyTheme(theme) {
    state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
    const ico = document.getElementById('theme-icon');
    if (ico) ico.textContent = theme === 'dark' ? '☀️' : '🌙';
    saveState();
  }

  function updateHeaderBadges() {
    const count = Object.keys(state.mistakes).length;
    ['nav-review-badge', 'mtab-review-badge'].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = count;
      el.classList.toggle('hidden', count === 0);
    });
  }

  function updateNavActive() {
    const navView = (currentView === 'session' || currentView === 'exam-result') ? '' : currentView;
    document.querySelectorAll('.nav-pill, .mtab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === navView);
    });
    const mobileBar = document.getElementById('mobile-tabbar');
    if (mobileBar) {
      mobileBar.classList.toggle('hidden', currentView === 'session');
    }
  }

  function openModal(html) {
    const back = document.getElementById('modal-backdrop');
    const card = document.getElementById('modal-card');
    card.innerHTML = html;
    back.classList.remove('hidden');
  }

  function closeModal() {
    document.getElementById('modal-backdrop').classList.add('hidden');
  }

  function closeNavDrawer() {
    document.getElementById('nav-drawer-backdrop').classList.add('hidden');
  }

  // ---------------- Answer Evaluation ----------------
  function isQuestionAnswered(q, ans) {
    if (!ans) return false;
    if (q.type === 'single') return typeof ans === 'string' && ans.length > 0;
    if (q.type === 'multiple') return Array.isArray(ans) && ans.length > 0;
    if (q.type === 'dragdrop') return typeof ans === 'object' && Object.keys(ans).length > 0;
    return false;
  }

  function isQuestionComplete(q, ans) {
    if (!ans) return false;
    if (q.type === 'single') return typeof ans === 'string' && ans.length > 0;
    if (q.type === 'multiple') return Array.isArray(ans) && ans.length === (q.chooseCount || 2);
    if (q.type === 'dragdrop') {
      return typeof ans === 'object' && q.targets.every((t) => Boolean(ans[t.id]));
    }
    return false;
  }

  function evaluateAnswer(q, ans) {
    if (!ans) return false;
    if (q.type === 'single') {
      return ans === q.answer[0];
    }
    if (q.type === 'multiple') {
      if (!Array.isArray(ans) || ans.length !== q.answer.length) return false;
      const s1 = [...ans].sort().join(',');
      const s2 = [...q.answer].sort().join(',');
      return s1 === s2;
    }
    if (q.type === 'dragdrop') {
      return q.targets.every((t) => ans[t.id] === t.correct);
    }
    return false;
  }

  // ---------------- Exhibit Renderer ----------------
  function renderExhibit(exhibit) {
    if (!exhibit) return '';
    if (exhibit.type === 'table') {
      return `
        <div class="exhibit-box">
          <div class="exhibit-title">${esc(exhibit.title || 'ข้อมูลประกอบ')}</div>
          <div class="exhibit-table-wrap">
            <table class="exhibit-table">
              <thead><tr>${exhibit.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
              <tbody>
                ${exhibit.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }
    if (exhibit.type === 'kv') {
      return `
        <div class="exhibit-box">
          <div class="exhibit-title">${esc(exhibit.title || 'Configuration')}</div>
          <div class="exhibit-kv">
            ${exhibit.items.map(([k, v]) => `<div class="exhibit-k">${esc(k)}</div><div class="exhibit-v">${esc(v)}</div>`).join('')}
          </div>
        </div>
      `;
    }
    return '';
  }

  // ---------------- Navigation ----------------
  function navigate(view) {
    if (currentView === 'session' && session && session.mode === 'exam' && !session.submitted) {
      confirmLeaveExam(() => {
        stopTimer();
        session = null;
        currentView = view;
        render();
      });
      return;
    }
    if (currentView === 'session') {
      stopTimer();
      session = null;
    }
    currentView = view;
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function confirmLeaveExam(onConfirm) {
    openModal(`
      <h3 style="margin:0 0 8px;font-size:18px;">ออกจากการจำลองสอบ?</h3>
      <p style="margin:0 0 18px;font-size:14px;color:var(--text-secondary);">
        หากออกตอนนี้คำตอบในรอบสอบนี้จะไม่ถูกบันทึกคะแนน คุณแน่ใจหรือไม่?
      </p>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button class="btn btn-secondary" id="modal-cancel" type="button">ทำข้อสอบต่อ</button>
        <button class="btn btn-danger" id="modal-confirm-leave" type="button">ออกจากการสอบ</button>
      </div>
    `);
    document.getElementById('modal-cancel').onclick = closeModal;
    document.getElementById('modal-confirm-leave').onclick = () => {
      closeModal();
      onConfirm();
    };
  }

  function render() {
    updateNavActive();
    updateHeaderBadges();
    const main = document.getElementById('main-view');
    if (currentView === 'dashboard') renderDashboard(main);
    else if (currentView === 'study-setup') renderStudySetup(main);
    else if (currentView === 'exam-setup') renderExamSetup(main);
    else if (currentView === 'review-hub') renderReviewHub(main);
    else if (currentView === 'session') renderSession(main);
    else if (currentView === 'exam-result') renderExamResult(main);
  }

  // ============================================================================
  // VIEW 1: DASHBOARD
  // ============================================================================
  function renderDashboard(root) {
    const total = QUESTIONS.length;
    const answeredIds = Object.keys(state.answered);
    const doneCount = answeredIds.length;
    const progressPct = total > 0 ? Math.round((doneCount / total) * 100) : 0;

    let totalAttempts = 0;
    let totalCorrect = 0;
    let masteredCount = 0;
    answeredIds.forEach((id) => {
      const rec = state.answered[id];
      totalAttempts += rec.attempts;
      totalCorrect += rec.correct;
      if (rec.lastCorrect) masteredCount++;
    });
    const accuracyPct = totalAttempts > 0 ? Math.round((totalCorrect / totalAttempts) * 100) : 0;
    const mistakeCount = Object.keys(state.mistakes).length;
    const starredCount = state.starred.length;

    const daysLeft = getDaysUntilExam();
    const examDateText = formatExamTargetDate(state.examDate);
    let countdownHeadline = '';
    let countdownTip = '';
    if (daysLeft > 0) {
      const remaining = Math.max(0, total - doneCount);
      const perDay = Math.ceil(remaining / daysLeft);
      countdownHeadline = `<span class="countdown-days">${daysLeft}</span><span class="countdown-unit">วัน</span>`;
      countdownTip = remaining > 0
        ? `💡 เหลืออีก ${remaining} ข้อที่ยังไม่เคยทำ แนะนำฝึกวันละ ~${perDay} ข้อจะครบ ${total} ข้อทันวันสอบ!`
        : `🎉 คุณทำครบทั้ง ${total} ข้อแล้ว! โฟกัสทบทวนโพยข้อผิดและลองสอบจำลอง 60 ข้อให้ผ่าน 85%+`;
    } else if (daysLeft === 0) {
      countdownHeadline = `<span class="countdown-days">วันนี้!</span>`;
      countdownTip = `🔥 วันสอบมาถึงแล้ว ขอให้ทำข้อสอบ CIS-DF ผ่านฉลุยเกิน 70%!`;
    } else {
      countdownHeadline = `<span class="countdown-days">0</span><span class="countdown-unit">วัน</span>`;
      countdownTip = `วันสอบที่ตั้งไว้ผ่านไปแล้ว กด "แก้ไขวันสอบ" เพื่อตั้งรอบสอบใหม่ได้`;
    }

    const singleCount = QUESTIONS.filter((q) => q.type === 'single').length;
    const multiCount = QUESTIONS.filter((q) => q.type === 'multiple').length;
    const ddCount = QUESTIONS.filter((q) => q.type === 'dragdrop').length;

    const historyRows = state.examHistory.slice(0, 8).map((h) => `
      <tr>
        <td>${esc(formatThaiDate(h.date))}</td>
        <td>${esc(h.label)}</td>
        <td><strong>${h.correct}/${h.total}</strong></td>
        <td><strong style="color:${h.passed ? 'var(--success)' : 'var(--danger)'}">${h.pct}%</strong></td>
        <td><span class="chip ${h.passed ? 'chip-success' : 'chip-danger'}">${h.passed ? 'ผ่าน (PASS)' : 'ไม่ผ่าน (FAIL)'}</span></td>
        <td>${formatTime(h.durationSec)}</td>
      </tr>
    `).join('');

    root.innerHTML = `
      <div class="hero-grid">
        <section class="hero-progress-card">
          <div class="hero-eyebrow">ServiceNow CIS — Data Foundations</div>
          <h1 class="hero-title">CIS-DF (CMDB &amp; CSDM) Exam Simulator</h1>
          <p class="hero-desc">คลังข้อสอบครบทั้ง ${total} ข้อ พร้อมเฉลยละเอียด รองรับ Single Choice (${singleCount}), Multiple Choice (${multiCount}) และ Drag &amp; Drop (${ddCount})</p>

          <div class="progress-meta">
            <span>ความคืบหน้าทั้งหมด</span>
            <span><strong class="progress-big">${doneCount}</strong> / ${total} ข้อ (${progressPct}%)</span>
          </div>
          <div class="progress-track" role="progressbar" aria-valuenow="${progressPct}" aria-valuemin="0" aria-valuemax="100">
            <div class="progress-fill" style="width:${progressPct}%"></div>
          </div>

          <div class="hero-mini-stats">
            <span>✓ ตอบถูกล่าสุด: <strong>${masteredCount}</strong> ข้อ</span>
            <span>• ยังไม่เคยทำ: <strong>${total - doneCount}</strong> ข้อ</span>
            <span>• เกณฑ์สอบผ่าน: <strong>70%</strong></span>
          </div>
        </section>

        <section class="countdown-card">
          <div>
            <div class="countdown-top">
              <span class="countdown-label">📅 นับถอยหลังวันสอบ</span>
              <button class="btn btn-secondary btn-sm" id="btn-edit-exam-date" type="button">แก้ไขวันสอบ</button>
            </div>
            <div class="countdown-main">${countdownHeadline}</div>
            <div class="countdown-date">วันสอบเป้าหมาย: <strong>${esc(examDateText)}</strong></div>
          </div>
          <div class="countdown-tip">${countdownTip}</div>
        </section>
      </div>

      <section class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">ทำไปแล้ว</span>
          <span class="kpi-val">${doneCount} <span style="font-size:15px;color:var(--text-muted);font-weight:600">/ ${total}</span></span>
          <span class="kpi-sub">${progressPct}% ของคลังข้อสอบ</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">ความแม่นยำเฉลี่ย</span>
          <span class="kpi-val" style="color:${accuracyPct >= 70 ? 'var(--success)' : 'var(--text)'}">${totalAttempts ? accuracyPct + '%' : '—'}</span>
          <span class="kpi-sub">${totalAttempts ? `ถูก ${totalCorrect} จาก ${totalAttempts} ครั้ง` : 'ยังไม่มีประวัติการทำ'}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">โพยข้อผิด</span>
          <span class="kpi-val" style="color:${mistakeCount > 0 ? 'var(--danger)' : 'var(--success)'}">${mistakeCount}</span>
          <span class="kpi-sub">${mistakeCount > 0 ? 'กดทบทวนเพื่อเคลียร์ออก' : 'ยอดเยี่ยม! ไม่มีข้อผิดค้าง'}</span>
        </div>
        <div class="kpi-card">
          <span class="kpi-label">ข้อที่ติดดาว ★</span>
          <span class="kpi-val" style="color:var(--star)">${starredCount}</span>
          <span class="kpi-sub">บันทึกไว้ทบทวนก่อนสอบ</span>
        </div>
      </section>

      <div class="section-head">
        <h2 class="section-title">🎯 ความพร้อมแยกตาม 5 Exam Domains (CIS-DF Blueprint)</h2>
      </div>

      <section class="domain-grid" style="margin-bottom:22px;">
        ${EXAM_DOMAINS.map((d) => {
          const st = getDomainStats(d.id);
          const pct = st.masteryPct;
          const barColor = pct === null ? 'var(--border-strong)' : (pct >= 70 ? 'var(--success)' : (pct >= 50 ? 'var(--warning)' : 'var(--danger)'));
          const statusChip = d.priority === 'high'
            ? `<span class="chip chip-danger">รอบก่อน ${d.prevScore}%</span>`
            : d.priority === 'med'
              ? `<span class="chip chip-warning">รอบก่อน ${d.prevScore}%</span>`
              : `<span class="chip chip-success">รอบก่อน ${d.prevScore}%</span>`;
          return `
            <div class="domain-card priority-${d.priority}">
              <div>
                <div class="domain-head">
                  <span class="domain-name">${esc(d.label)}</span>
                  <span class="chip chip-primary">${d.weight}%</span>
                </div>
                <div class="domain-desc" style="margin-top:4px;">${esc(d.desc)}</div>
              </div>
              <div>
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;margin-bottom:4px;">
                  <span>ทำแล้ว <strong>${st.done}/${st.total}</strong> ข้อ</span>
                  <strong style="color:${barColor}">${pct !== null ? pct + '%' : 'ยังไม่เริ่ม'}</strong>
                </div>
                <div class="domain-bar-wrap" title="เส้นประคือเกณฑ์ผ่าน 70%">
                  <div class="domain-bar-fill" style="width:${pct !== null ? pct : 0}%;background:${barColor};"></div>
                  <div class="domain-pass-line"></div>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;gap:6px;">
                  ${statusChip}
                  <button class="btn btn-secondary btn-sm" data-drill-domain="${esc(d.id)}" type="button">ฝึกเจาะ →</button>
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </section>

      <div class="section-head">
        <h2 class="section-title">เลือกโหมดการฝึกฝน</h2>
      </div>

      <section class="mode-grid">
        <div class="mode-card">
          <div>
            <div class="mode-icon teal">📚</div>
            <h3>ฝึกทำตามชุด (Study by Set)</h3>
            <p>สุ่มข้อหรือเลือกทำเป็นชุด พร้อมกำหนดจำนวนข้อเองได้ ตรวจเฉลยและอ่านคำอธิบายละเอียดได้ทันทีทีละข้อ</p>
            <div class="mode-pills">
              <span class="chip chip-primary">กำหนดจำนวนข้อได้</span>
              <span class="chip">สุ่มข้อ / ตามชุด</span>
              <span class="chip">เฉลยทันที</span>
            </div>
          </div>
          <button class="btn btn-primary" data-go="study-setup" type="button">เริ่มโหมดฝึกทำ →</button>
        </div>

        <div class="mode-card">
          <div>
            <div class="mode-icon blue">⏱️</div>
            <h3>จำลองสอบจริง (Realistic Exam)</h3>
            <p>สุ่ม 60 ข้อ จับเวลา 90 นาทีเหมือนสนามสอบจริง หรือทำรวดเดียว ${total} ข้อ มีปุ่ม Flag และแถบ Navigator</p>
            <div class="mode-pills">
              <span class="chip chip-primary">60 ข้อ / 90 นาที</span>
              <span class="chip">เกณฑ์ผ่าน 70%</span>
              <span class="chip">Flag &amp; Review</span>
            </div>
          </div>
          <button class="btn btn-primary" data-go="exam-setup" type="button">เริ่มจำลองสอบ →</button>
        </div>

        <div class="mode-card">
          <div>
            <div class="mode-icon amber">⭐</div>
            <h3>โหมดทบทวน (Review Mode)</h3>
            <p>รวม "โพยข้อผิด" ที่เก็บให้อัตโนมัติและ "ข้อที่ติดดาว ★" ฝึกทำซ้ำแล้วเคลียร์ออกได้ทันทีเมื่อตอบถูก</p>
            <div class="mode-pills">
              <span class="chip chip-danger">โพยข้อผิด ${mistakeCount} ข้อ</span>
              <span class="chip chip-warning">ติดดาว ${starredCount} ข้อ</span>
            </div>
          </div>
          <button class="btn btn-secondary" data-go="review-hub" type="button">เปิดโหมดทบทวน →</button>
        </div>
      </section>

      <div class="section-head" style="margin-top:28px;">
        <h2 class="section-title">ประวัติการจำลองสอบ</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-secondary btn-sm" id="btn-export-data" type="button">⬇️ สำรองข้อมูล</button>
          <label class="btn btn-secondary btn-sm" style="cursor:pointer;">
            ⬆️ กู้คืนข้อมูล
            <input type="file" id="input-import-data" accept="application/json" style="display:none;" />
          </label>
          <button class="btn btn-outline btn-sm" id="btn-reset-data" type="button" style="color:var(--danger);border-color:var(--danger-border);">ล้างประวัติทั้งหมด</button>
        </div>
      </div>

      <section class="card">
        ${state.examHistory.length > 0 ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>วันที่สอบ</th>
                  <th>รูปแบบ</th>
                  <th>คะแนน</th>
                  <th>เปอร์เซ็นต์</th>
                  <th>ผลลัพธ์</th>
                  <th>เวลาที่ใช้</th>
                </tr>
              </thead>
              <tbody>${historyRows}</tbody>
            </table>
          </div>
        ` : `
          <div style="text-align:center;padding:24px 12px;color:var(--text-secondary);font-size:14px;">
            ยังไม่มีประวัติการจำลองสอบ ลองเริ่มทำ <strong>จำลองสอบจริง (60 ข้อ / 90 นาที)</strong> เพื่อวัดระดับความพร้อมกันเลย!
          </div>
        `}
      </section>
    `;

    root.querySelectorAll('[data-go]').forEach((b) => {
      b.onclick = () => navigate(b.dataset.go);
    });

    root.querySelectorAll('[data-drill-domain]').forEach((b) => {
      b.onclick = () => {
        const dom = b.dataset.drillDomain;
        studyConfig.source = 'domain';
        studyConfig.domainFilter = dom;
        const p = QUESTIONS.filter((q) => q.domain === dom);
        studyConfig.count = Math.min(20, p.length);
        studyConfig.order = 'random';
        navigate('study-setup');
      };
    });

    document.getElementById('btn-edit-exam-date').onclick = () => {
      openModal(`
        <h3 style="margin:0 0 8px;font-size:18px;">ตั้งวันสอบ CIS-DF</h3>
        <p style="margin:0 0 14px;font-size:13.5px;color:var(--text-secondary);">ค่าเริ่มต้นคือ 13 มกราคม คุณสามารถปรับเปลี่ยนได้ตามตารางสอบจริง</p>
        <div class="field-group" style="margin-bottom:18px;">
          <label class="field-label" for="modal-date-input">วันที่สอบ</label>
          <input class="input" type="date" id="modal-date-input" value="${esc(state.examDate)}" />
        </div>
        <div style="display:flex;justify-content:space-between;gap:10px;">
          <button class="btn btn-secondary btn-sm" id="modal-date-default" type="button">รีเซ็ตเป็น 13 ม.ค.</button>
          <div style="display:flex;gap:8px;">
            <button class="btn btn-secondary" id="modal-cancel" type="button">ยกเลิก</button>
            <button class="btn btn-primary" id="modal-save-date" type="button">บันทึก</button>
          </div>
        </div>
      `);
      document.getElementById('modal-cancel').onclick = closeModal;
      document.getElementById('modal-date-default').onclick = () => {
        document.getElementById('modal-date-input').value = getDefaultExamDate();
      };
      document.getElementById('modal-save-date').onclick = () => {
        const val = document.getElementById('modal-date-input').value;
        if (val) {
          state.examDate = val;
          saveState();
          closeModal();
          render();
          toast('อัปเดตวันสอบเรียบร้อยแล้ว');
        }
      };
    };

    document.getElementById('btn-export-data').onclick = () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `cis-df-progress-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast('ดาวน์โหลดไฟล์สำรองข้อมูลแล้ว');
    };

    document.getElementById('input-import-data').onchange = (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const imported = JSON.parse(String(reader.result));
          state = {
            ...state,
            answered: imported.answered || {},
            mistakes: imported.mistakes || {},
            starred: Array.isArray(imported.starred) ? imported.starred : [],
            examHistory: Array.isArray(imported.examHistory) ? imported.examHistory : [],
            examDate: imported.examDate || state.examDate
          };
          saveState();
          render();
          toast('กู้คืนข้อมูลความคืบหน้าสำเร็จ!');
        } catch {
          toast('ไฟล์สำรองไม่ถูกต้อง');
        }
      };
      reader.readAsText(file);
    };

    document.getElementById('btn-reset-data').onclick = () => {
      openModal(`
        <h3 style="margin:0 0 8px;font-size:18px;color:var(--danger);">ยืนยันล้างประวัติทั้งหมด?</h3>
        <p style="margin:0 0 18px;font-size:14px;color:var(--text-secondary);">
          ความคืบหน้า (${doneCount} ข้อ), โพยข้อผิด (${mistakeCount} ข้อ), ข้อที่ติดดาว (${starredCount} ข้อ) และประวัติการสอบทั้งหมดจะถูกลบออก
        </p>
        <div style="display:flex;justify-content:flex-end;gap:10px;">
          <button class="btn btn-secondary" id="modal-cancel" type="button">ยกเลิก</button>
          <button class="btn btn-danger" id="modal-confirm-reset" type="button">ลบข้อมูลทั้งหมด</button>
        </div>
      `);
      document.getElementById('modal-cancel').onclick = closeModal;
      document.getElementById('modal-confirm-reset').onclick = () => {
        state.answered = {};
        state.mistakes = {};
        state.starred = [];
        state.examHistory = [];
        saveState();
        closeModal();
        render();
        toast('ล้างประวัติทั้งหมดเรียบร้อยแล้ว');
      };
    };
  }

  // ============================================================================
  // VIEW 2: STUDY BY SET SETUP
  // ============================================================================
  function getStudyPool() {
    if (studyConfig.source === 'all') return QUESTIONS.slice();
    if (studyConfig.source === 'unanswered') {
      return QUESTIONS.filter((q) => !state.answered[q.id]);
    }
    if (studyConfig.source === 'domain') {
      return QUESTIONS.filter((q) => q.domain === studyConfig.domainFilter);
    }
    if (studyConfig.source === 'set') {
      const start = studyConfig.setIndex * 25;
      return QUESTIONS.slice(start, start + 25);
    }
    if (studyConfig.source === 'type') {
      return QUESTIONS.filter((q) => q.type === studyConfig.typeFilter);
    }
    return QUESTIONS.slice();
  }

  function renderStudySetup(root) {
    const unansweredCount = QUESTIONS.filter((q) => !state.answered[q.id]).length;
    const pool = getStudyPool();
    const maxCount = Math.max(1, pool.length);
    const effectiveCount = Math.min(studyConfig.count, pool.length);

    const totalSets = Math.ceil(QUESTIONS.length / 25);
    const setsHtml = Array.from({ length: totalSets }, (_, i) => {
      const s = i * 25 + 1;
      const e = Math.min((i + 1) * 25, QUESTIONS.length);
      const slice = QUESTIONS.slice(s - 1, e);
      const done = slice.filter((q) => state.answered[q.id]).length;
      return `
        <button type="button" class="set-btn ${studyConfig.setIndex === i ? 'selected' : ''}" data-set="${i}">
          <div class="set-btn-top"><span>ชุดที่ ${i + 1}</span><span>${done}/${slice.length}</span></div>
          <div class="set-btn-sub">ข้อที่ ${s} – ${e}</div>
        </button>
      `;
    }).join('');

    root.innerHTML = `
      <div class="setup-layout">
        <div class="card">
          <h1 class="card-title" style="font-size:21px;">📚 โหมดฝึกทำตามชุด (Study by Set)</h1>
          <p class="card-subtitle">เลือกสุ่มข้อหรือทำทีละชุด พร้อมกำหนดจำนวนข้อเองได้ ตรวจคำตอบและอ่านคำอธิบายทันที</p>

          <div class="field-group" style="margin-top:18px;">
            <label class="field-label">1. เลือกกลุ่มข้อสอบ</label>
            <div class="preset-grid" style="grid-template-columns:repeat(auto-fit,minmax(150px,1fr));margin-top:4px;">
              <button type="button" class="preset-card ${studyConfig.source === 'domain' ? 'selected' : ''}" data-src="domain">
                <div class="preset-title">🎯 แยกตาม Exam Domain</div>
                <div class="preset-meta">เจาะ 5 หมวด (Govern / CSDM / ...)</div>
              </button>
              <button type="button" class="preset-card ${studyConfig.source === 'all' ? 'selected' : ''}" data-src="all">
                <div class="preset-title">🎲 สุ่มจากทั้งหมด</div>
                <div class="preset-meta">คลังครบ ${QUESTIONS.length} ข้อ</div>
              </button>
              <button type="button" class="preset-card ${studyConfig.source === 'unanswered' ? 'selected' : ''}" data-src="unanswered">
                <div class="preset-title">✨ เฉพาะข้อที่ยังไม่ทำ</div>
                <div class="preset-meta">เหลือ ${unansweredCount} ข้อ</div>
              </button>
              <button type="button" class="preset-card ${studyConfig.source === 'set' ? 'selected' : ''}" data-src="set">
                <div class="preset-title">📦 ทำตามชุด (Set 1–${totalSets})</div>
                <div class="preset-meta">ชุดละ 25 ข้อ เรียงเป็นระบบ</div>
              </button>
              <button type="button" class="preset-card ${studyConfig.source === 'type' ? 'selected' : ''}" data-src="type">
                <div class="preset-title">🧩 แยกตามประเภท</div>
                <div class="preset-meta">Single / Multiple / Drag&amp;Drop</div>
              </button>
            </div>
          </div>

          ${studyConfig.source === 'domain' ? `
            <div class="field-group" style="margin-top:16px;">
              <label class="field-label">เลือก Exam Domain ที่ต้องการเจาะลึก</label>
              <div class="preset-grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr));margin-top:4px;">
                ${EXAM_DOMAINS.map((d) => {
                  const st = getDomainStats(d.id);
                  const badge = d.priority === 'high' ? '🔴 โฟกัสหลัก' : (d.priority === 'med' ? '🟡 ดันเพิ่ม' : '✅ รักษาฟอร์ม');
                  return `
                    <button type="button" class="preset-card ${studyConfig.domainFilter === d.id ? 'selected' : ''}" data-df="${esc(d.id)}">
                      <div class="preset-title">${esc(d.label)} <span style="font-size:12px;color:var(--primary);">(${d.weight}%)</span></div>
                      <div class="preset-meta">${st.total} ข้อ • ทำแล้ว ${st.done}/${st.total} ${st.masteryPct !== null ? `• แม่น ${st.masteryPct}%` : ''}</div>
                      <div style="font-size:11.5px;margin-top:4px;color:var(--text-muted);">${badge} (รอบก่อน ${d.prevScore}%)</div>
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
          ` : ''}

          ${studyConfig.source === 'set' ? `
            <div class="field-group" style="margin-top:16px;">
              <label class="field-label">เลือกชุดข้อสอบ</label>
              <div class="set-grid">${setsHtml}</div>
            </div>
          ` : ''}

          ${studyConfig.source === 'type' ? `
            <div class="field-group" style="margin-top:16px;">
              <label class="field-label">เลือกประเภทคำถาม</label>
              <div class="preset-grid" style="margin-top:4px;">
                <button type="button" class="preset-card ${studyConfig.typeFilter === 'single' ? 'selected' : ''}" data-tf="single">
                  <div class="preset-title">Single Choice</div>
                  <div class="preset-meta">${QUESTIONS.filter((q) => q.type === 'single').length} ข้อ (เลือก 1)</div>
                </button>
                <button type="button" class="preset-card ${studyConfig.typeFilter === 'multiple' ? 'selected' : ''}" data-tf="multiple">
                  <div class="preset-title">Multiple Choice</div>
                  <div class="preset-meta">${QUESTIONS.filter((q) => q.type === 'multiple').length} ข้อ (เลือก 2)</div>
                </button>
                <button type="button" class="preset-card ${studyConfig.typeFilter === 'dragdrop' ? 'selected' : ''}" data-tf="dragdrop">
                  <div class="preset-title">Drag &amp; Drop</div>
                  <div class="preset-meta">${QUESTIONS.filter((q) => q.type === 'dragdrop').length} ข้อ (จับคู่)</div>
                </button>
              </div>
            </div>
          ` : ''}

          <div class="form-grid" style="margin-top:18px;">
            <div class="field-group">
              <label class="field-label" for="study-count-input">2. จำนวนข้อที่ต้องการทำ (สูงสุด ${pool.length} ข้อ)</label>
              <input class="input" type="number" id="study-count-input" min="1" max="${maxCount}" value="${pool.length ? effectiveCount : 0}" />
              <div class="quick-nums">
                ${[10, 20, 30, 50, 100, pool.length]
                  .filter((v, idx, a) => v > 0 && v <= pool.length && a.indexOf(v) === idx)
                  .map((n) => `<button type="button" class="qnum-btn ${effectiveCount === n ? 'active' : ''}" data-qnum="${n}">${n === pool.length ? `ทั้งหมด (${n})` : n}</button>`)
                  .join('')}
              </div>
            </div>

            <div class="field-group">
              <label class="field-label" for="study-order-select">3. ลำดับข้อสอบ</label>
              <select class="select" id="study-order-select">
                <option value="random" ${studyConfig.order === 'random' ? 'selected' : ''}>สุ่มลำดับข้อ (Random)</option>
                <option value="sequential" ${studyConfig.order === 'sequential' ? 'selected' : ''}>เรียงตามเลขข้อ (1 → ${QUESTIONS.length})</option>
              </select>

              <div class="toggle-row" style="margin-top:6px;">
                <span style="font-size:13px;font-weight:600;">สุ่มลำดับตัวเลือก (A/B/C/D)</span>
                <label class="switch">
                  <input type="checkbox" id="study-shuffle-opts" ${studyConfig.shuffleOptions ? 'checked' : ''} />
                  <span class="slider"></span>
                </label>
              </div>
            </div>
          </div>

          <div style="margin-top:22px;display:flex;justify-content:flex-end;gap:10px;align-items:center;">
            ${pool.length === 0 ? `<span style="color:var(--success);font-weight:600;font-size:13.5px;">🎉 คุณทำครบทุกข้อในกลุ่มนี้แล้ว!</span>` : ''}
            <button class="btn btn-primary btn-lg" id="btn-start-study" type="button" ${pool.length === 0 ? 'disabled' : ''}>
              เริ่มฝึกทำ ${pool.length ? effectiveCount : 0} ข้อ →
            </button>
          </div>
        </div>
      </div>
    `;

    root.querySelectorAll('[data-src]').forEach((b) => {
      b.onclick = () => {
        studyConfig.source = b.dataset.src;
        const p = getStudyPool();
        if (studyConfig.source === 'set') {
          studyConfig.count = p.length;
          studyConfig.order = 'sequential';
        } else {
          studyConfig.count = Math.min(Math.max(studyConfig.count, 10), Math.max(1, p.length));
        }
        renderStudySetup(root);
      };
    });

    root.querySelectorAll('[data-set]').forEach((b) => {
      b.onclick = () => {
        studyConfig.setIndex = Number(b.dataset.set);
        studyConfig.count = getStudyPool().length;
        renderStudySetup(root);
      };
    });

    root.querySelectorAll('[data-df]').forEach((b) => {
      b.onclick = () => {
        studyConfig.domainFilter = b.dataset.df;
        studyConfig.count = Math.min(20, getStudyPool().length);
        renderStudySetup(root);
      };
    });

    root.querySelectorAll('[data-tf]').forEach((b) => {
      b.onclick = () => {
        studyConfig.typeFilter = b.dataset.tf;
        studyConfig.count = Math.min(20, getStudyPool().length);
        renderStudySetup(root);
      };
    });

    root.querySelectorAll('[data-qnum]').forEach((b) => {
      b.onclick = () => {
        studyConfig.count = Number(b.dataset.qnum);
        renderStudySetup(root);
      };
    });

    const countInput = document.getElementById('study-count-input');
    countInput.onchange = () => {
      const v = Math.max(1, Math.min(pool.length, Number(countInput.value) || 1));
      studyConfig.count = v;
      renderStudySetup(root);
    };

    document.getElementById('study-order-select').onchange = (e) => {
      studyConfig.order = e.target.value;
    };
    document.getElementById('study-shuffle-opts').onchange = (e) => {
      studyConfig.shuffleOptions = e.target.checked;
    };

    document.getElementById('btn-start-study').onclick = () => {
      const selectedPool = getStudyPool();
      const ordered = studyConfig.order === 'random' ? shuffle(selectedPool) : selectedPool;
      const picked = ordered.slice(0, Math.min(studyConfig.count, ordered.length));
      startSession({
        mode: 'study',
        label: studyConfig.source === 'set'
          ? `ฝึกทำชุดที่ ${studyConfig.setIndex + 1}`
          : studyConfig.source === 'domain'
            ? `เจาะ Domain: ${studyConfig.domainFilter} (${picked.length} ข้อ)`
            : `ฝึกทำ ${picked.length} ข้อ`,
        questions: picked,
        shuffleOptions: studyConfig.shuffleOptions
      });
    };
  }

  // ============================================================================
  // VIEW 3: REALISTIC EXAM SETUP
  // ============================================================================
  function renderExamSetup(root) {
    root.innerHTML = `
      <div class="setup-layout">
        <div class="card">
          <h1 class="card-title" style="font-size:21px;">⏱️ โหมดจำลองสอบจริง (Realistic Exam Mode)</h1>
          <p class="card-subtitle">ไม่แสดงเฉลยระหว่างทำ มีตัวจับเวลานับถอยหลัง ปักธงกลับมาทวนได้ สรุปคะแนนเกณฑ์ผ่าน 70% เมื่อส่งข้อสอบ</p>

          <div class="preset-grid" style="grid-template-columns:repeat(auto-fit,minmax(170px,1fr));margin-top:18px;">
            <button type="button" class="preset-card ${examConfig.preset === 'seventy' ? 'selected' : ''}" data-preset="seventy">
              <div class="preset-title">🔥 จัดเต็ม 70 ข้อ</div>
              <div class="preset-meta">สุ่ม 70 ข้อ • จับเวลา 105 นาที • สลับช้อยส์</div>
            </button>
            <button type="button" class="preset-card ${examConfig.preset === 'realistic' ? 'selected' : ''}" data-preset="realistic">
              <div class="preset-title">🎯 สนามสอบจริง 60 ข้อ</div>
              <div class="preset-meta">สุ่ม 60 ข้อ • จับเวลา 90 นาที • เกณฑ์ผ่าน 70%</div>
            </button>
            <button type="button" class="preset-card ${examConfig.preset === 'mini' ? 'selected' : ''}" data-preset="mini">
              <div class="preset-title">⚡ มินิเทสต์</div>
              <div class="preset-meta">สุ่ม 30 ข้อ • จับเวลา 45 นาที</div>
            </button>
            <button type="button" class="preset-card ${examConfig.preset === 'full' ? 'selected' : ''}" data-preset="full">
              <div class="preset-title">🏆 มาราธอนครบทุกข้อ</div>
              <div class="preset-meta">ครบ ${QUESTIONS.length} ข้อ • จับเวลา ${Math.round(QUESTIONS.length * 1.5)} นาที</div>
            </button>
          </div>

          <div class="form-grid" style="margin-top:18px;">
            <div class="field-group">
              <label class="field-label" for="exam-count-input">จำนวนข้อสอบ (1 – ${QUESTIONS.length} ข้อ)</label>
              <input class="input" type="number" id="exam-count-input" min="1" max="${QUESTIONS.length}" value="${examConfig.count}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="exam-time-input">เวลาทำข้อสอบ (นาที)</label>
              <input class="input" type="number" id="exam-time-input" min="1" max="480" value="${examConfig.minutes}" />
            </div>
          </div>

          <div class="field-group" style="margin-top:14px;">
            <label class="field-label" for="exam-order-select">การจัดลำดับข้อสอบ</label>
            <select class="select" id="exam-order-select">
              <option value="random" ${examConfig.order === 'random' ? 'selected' : ''}>สุ่มข้อสอบ (Random — เหมือนสนามสอบจริง)</option>
              <option value="sequential" ${examConfig.order === 'sequential' ? 'selected' : ''}>เรียงตามเลขข้อ (1 → ${examConfig.count})</option>
            </select>
          </div>

          ${examConfig.order === 'random' && examConfig.count < QUESTIONS.length ? `
            <div class="toggle-row" style="margin-top:12px;">
              <div>
                <div style="font-size:13.5px;font-weight:700;">🎯 สุ่มตามสัดส่วนสนามสอบจริง (CIS-DF Blueprint)</div>
                <div style="font-size:12px;color:var(--text-secondary);">Govern 35% • Insight 20% • Ingest 19% • Configuration 15% • CSDM 11%</div>
              </div>
              <label class="switch">
                <input type="checkbox" id="exam-use-blueprint" ${examConfig.useBlueprint ? 'checked' : ''} />
                <span class="slider"></span>
              </label>
            </div>
          ` : ''}

          <div class="toggle-row" style="margin-top:10px;">
            <div>
              <div style="font-size:13.5px;font-weight:700;">🔀 สลับลำดับตัวเลือกแบบสุ่ม (Random Choices A/B/C/D)</div>
              <div style="font-size:12px;color:var(--text-secondary);">สุ่มสลับช้อยส์พร้อมเรียงตัวอักษร A–E ใหม่ (และสลับแถว Drag &amp; Drop) กันจำตำแหน่งคำตอบ</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="exam-shuffle-opts" ${examConfig.shuffleOptions ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
          </div>

          <div style="margin-top:18px;padding:14px 16px;border-radius:12px;background:var(--bg-subtle);font-size:13.5px;color:var(--text-secondary);">
            <strong>กติกาจำลองสอบ:</strong>
            <ul style="margin:6px 0 0;padding-left:18px;">
              <li>ไม่แสดงเฉลยระหว่างทำข้อสอบ และนับถอยหลังเวลา <strong>${examConfig.minutes} นาที</strong></li>
              <li>สามารถกด <strong>Flag for Review 🚩</strong> และกระโดดข้ามไปมาผ่านแถบ Navigator ได้ตลอดเวลา</li>
              <li>เกณฑ์สอบผ่าน <strong>${PASS_THRESHOLD}%</strong> (ต้องได้อย่างน้อย <strong>${Math.ceil(examConfig.count * PASS_THRESHOLD / 100)}</strong> / ${examConfig.count} ข้อ)</li>
              <li>ข้อที่ตอบผิดจะถูกบันทึกเข้า <strong>โพยข้อผิด</strong> อัตโนมัติหลังส่งข้อสอบ</li>
            </ul>
          </div>

          <div style="margin-top:22px;display:flex;justify-content:flex-end;">
            <button class="btn btn-primary btn-lg" id="btn-start-exam" type="button">
              เริ่มจำลองสอบ (${examConfig.count} ข้อ • ${examConfig.minutes} นาที) →
            </button>
          </div>
        </div>
      </div>
    `;

    root.querySelectorAll('[data-preset]').forEach((b) => {
      b.onclick = () => {
        const p = b.dataset.preset;
        examConfig.preset = p;
        if (p === 'seventy') { examConfig.count = 70; examConfig.minutes = 105; examConfig.order = 'random'; }
        else if (p === 'realistic') { examConfig.count = 60; examConfig.minutes = 90; examConfig.order = 'random'; }
        else if (p === 'mini') { examConfig.count = 30; examConfig.minutes = 45; examConfig.order = 'random'; }
        else if (p === 'full') { examConfig.count = QUESTIONS.length; examConfig.minutes = Math.round(QUESTIONS.length * 1.5); examConfig.order = 'random'; }
        renderExamSetup(root);
      };
    });

    document.getElementById('exam-count-input').onchange = (e) => {
      examConfig.preset = 'custom';
      examConfig.count = Math.max(1, Math.min(QUESTIONS.length, Number(e.target.value) || 60));
      examConfig.minutes = Math.max(5, Math.round(examConfig.count * 1.5));
      renderExamSetup(root);
    };

    document.getElementById('exam-time-input').onchange = (e) => {
      examConfig.preset = 'custom';
      examConfig.minutes = Math.max(1, Math.min(480, Number(e.target.value) || 90));
      renderExamSetup(root);
    };

    document.getElementById('exam-order-select').onchange = (e) => {
      examConfig.order = e.target.value;
      renderExamSetup(root);
    };

    const bpToggle = document.getElementById('exam-use-blueprint');
    if (bpToggle) {
      bpToggle.onchange = (e) => {
        examConfig.useBlueprint = e.target.checked;
      };
    }

    const shufToggle = document.getElementById('exam-shuffle-opts');
    if (shufToggle) {
      shufToggle.onchange = (e) => {
        examConfig.shuffleOptions = e.target.checked;
      };
    }

    document.getElementById('btn-start-exam').onclick = () => {
      let picked;
      if (examConfig.order === 'random' && examConfig.useBlueprint && examConfig.count < QUESTIONS.length) {
        picked = pickBlueprintQuestions(examConfig.count);
      } else {
        const pool = examConfig.order === 'random' ? shuffle(QUESTIONS) : QUESTIONS.slice();
        picked = pool.slice(0, examConfig.count);
      }
      const bpTag = (examConfig.order === 'random' && examConfig.useBlueprint && examConfig.count < QUESTIONS.length) ? ' (Blueprint)' : '';
      const label = examConfig.count === 70
        ? `จำลองสอบ 70 ข้อ${bpTag}`
        : examConfig.count === 60 && examConfig.minutes === 90
          ? `สนามสอบจริง 60 ข้อ${bpTag}`
          : examConfig.count === QUESTIONS.length
            ? `ครบทุกข้อ (${QUESTIONS.length} ข้อ)`
            : `จำลองสอบ ${examConfig.count} ข้อ${bpTag}`;
      startSession({
        mode: 'exam',
        label,
        questions: picked,
        durationSec: examConfig.minutes * 60,
        shuffleOptions: examConfig.shuffleOptions
      });
    };
  }

  // ============================================================================
  // VIEW 4: REVIEW MODE HUB (Mistake Bank + Starred + Searchable Full Bank)
  // ============================================================================
  function renderReviewHub(root) {
    const mistakeIds = Object.keys(state.mistakes).map(Number).sort((a, b) => a - b);
    const starredIds = [...state.starred].sort((a, b) => a - b);

    let listQs = [];
    if (reviewHubState.tab === 'mistakes') {
      listQs = mistakeIds.map((id) => QUESTION_MAP.get(id)).filter(Boolean);
    } else if (reviewHubState.tab === 'starred') {
      listQs = starredIds.map((id) => QUESTION_MAP.get(id)).filter(Boolean);
    } else {
      listQs = QUESTIONS.slice();
    }

    if (reviewHubState.domainFilter !== 'all') {
      listQs = listQs.filter((q) => q.domain === reviewHubState.domainFilter);
    }
    if (reviewHubState.typeFilter !== 'all') {
      listQs = listQs.filter((q) => q.type === reviewHubState.typeFilter);
    }
    if (reviewHubState.search.trim()) {
      const kw = reviewHubState.search.trim().toLowerCase();
      listQs = listQs.filter((q) => {
        const hay = [
          `#${q.id}`,
          q.prompt,
          q.explanation,
          ...(q.options || []).map((o) => o.text),
          ...(q.items || []),
          ...(q.targets || []).map((t) => t.label)
        ].join(' ').toLowerCase();
        return hay.includes(kw);
      });
    }

    const renderAnswerSummary = (q) => {
      if (q.type === 'dragdrop') {
        return `<ul style="margin:6px 0 0;padding-left:18px;font-size:13.5px;">
          ${q.targets.map((t) => `<li><strong>${esc(t.correct)}</strong> → ${esc(t.label)}</li>`).join('')}
        </ul>`;
      }
      return `<ul style="margin:6px 0 0;padding-left:18px;font-size:13.5px;">
        ${q.answer.map((a) => {
          const opt = q.options.find((o) => o.key === a);
          return `<li><strong>${esc(a)}.</strong> ${esc(opt ? opt.text : '')}</li>`;
        }).join('')}
      </ul>`;
    };

    const cardsHtml = listQs.map((q) => {
      const expanded = reviewHubState.expandedIds.has(q.id);
      const starred = isStarred(q.id);
      const mist = state.mistakes[q.id];
      return `
        <div class="review-item-card ${mist ? 'is-wrong' : ''}">
          <div class="review-item-head">
            <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
              <span class="q-num-pill">ข้อ #${q.id}</span>
              ${q.domain ? `<span class="chip chip-domain">${esc(q.domain)}</span>` : ''}
              <span class="chip">${esc(typeShort(q.type))}</span>
              ${mist ? `<span class="chip chip-danger">เคยตอบผิด ${mist.count} ครั้ง</span>` : ''}
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <button type="button" class="action-chip ${starred ? 'active-star' : ''}" data-toggle-star="${q.id}">
                ${starred ? '★ ติดดาวแล้ว' : '☆ ติดดาว'}
              </button>
              ${mist ? `<button type="button" class="action-chip" data-clear-mistake="${q.id}" title="เคลียร์ออกจากโพยข้อผิด">✓ เคลียร์ข้อผิด</button>` : ''}
              <button type="button" class="action-chip" data-practice-one="${q.id}">ฝึกทำข้อนี้</button>
              <button type="button" class="action-chip" data-toggle-expand="${q.id}">${expanded ? 'ซ่อนเฉลย ▲' : 'ดูเฉลย ▼'}</button>
            </div>
          </div>
          <div style="font-size:14.5px;line-height:1.55;white-space:pre-line;">${esc(q.prompt)}</div>
          ${expanded ? `
            ${renderExhibit(q.exhibit)}
            <div style="margin-top:12px;padding:12px 14px;border-radius:10px;background:var(--success-bg);border:1px solid var(--success-border);">
              <div style="font-weight:800;font-size:13px;color:var(--success);">คำตอบที่ถูกต้อง:</div>
              ${renderAnswerSummary(q)}
            </div>
            <div style="margin-top:10px;padding:12px 14px;border-radius:10px;background:var(--bg-subtle);font-size:13.5px;line-height:1.6;white-space:pre-line;">
              <strong>คำอธิบาย:</strong>\n${esc(q.explanation)}
            </div>
          ` : ''}
        </div>
      `;
    }).join('');

    root.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:14px;flex-wrap:wrap;margin-bottom:16px;">
        <div>
          <h1 class="card-title" style="font-size:22px;margin-bottom:4px;">⭐ โหมดทบทวน (Review Mode)</h1>
          <p class="card-subtitle">ฝึกทบทวนโพยข้อผิด ข้อที่ติดดาว หรือค้นหาคำศัพท์ในคลังข้อสอบทั้ง ${QUESTIONS.length} ข้อ</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${reviewHubState.tab === 'mistakes' && listQs.length > 0 ? `
            <button class="btn btn-primary" id="btn-practice-list" type="button">🔥 ฝึกทำโพยข้อผิด (${listQs.length} ข้อ)</button>
          ` : ''}
          ${reviewHubState.tab === 'starred' && listQs.length > 0 ? `
            <button class="btn btn-primary" id="btn-practice-list" type="button">★ ฝึกทำข้อติดดาว (${listQs.length} ข้อ)</button>
          ` : ''}
          ${reviewHubState.tab === 'bank' && listQs.length > 0 ? `
            <button class="btn btn-primary" id="btn-practice-list" type="button">📚 ฝึกทำรายการที่กรอง (${listQs.length} ข้อ)</button>
          ` : ''}
        </div>
      </div>

      <div class="review-tabs">
        <button type="button" class="tab-btn ${reviewHubState.tab === 'mistakes' ? 'active' : ''}" data-rtab="mistakes">
          ❌ โพยข้อผิด <span class="chip ${reviewHubState.tab === 'mistakes' ? '' : 'chip-danger'}">${mistakeIds.length}</span>
        </button>
        <button type="button" class="tab-btn ${reviewHubState.tab === 'starred' ? 'active' : ''}" data-rtab="starred">
          ★ ข้อที่ติดดาว <span class="chip ${reviewHubState.tab === 'starred' ? '' : 'chip-warning'}">${starredIds.length}</span>
        </button>
        <button type="button" class="tab-btn ${reviewHubState.tab === 'bank' ? 'active' : ''}" data-rtab="bank">
          🔍 คลังข้อสอบทั้งหมด <span class="chip">${QUESTIONS.length}</span>
        </button>
      </div>

      <div class="card" style="padding:14px 16px;margin-bottom:16px;">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
          <input class="input" id="review-search" type="search" placeholder="ค้นหาคีย์เวิร์ด เช่น IRE, CSDM, CMDB 360, Reconciliation, #144..." value="${esc(reviewHubState.search)}" style="flex:1;min-width:200px;" />
          <select class="select" id="review-domain-filter" style="width:auto;min-width:175px;">
            <option value="all" ${reviewHubState.domainFilter === 'all' ? 'selected' : ''}>ทุก Exam Domain (5 หมวด)</option>
            ${EXAM_DOMAINS.map((d) => `<option value="${esc(d.id)}" ${reviewHubState.domainFilter === d.id ? 'selected' : ''}>${esc(d.label)} (${d.weight}%)</option>`).join('')}
          </select>
          <select class="select" id="review-type-filter" style="width:auto;min-width:165px;">
            <option value="all" ${reviewHubState.typeFilter === 'all' ? 'selected' : ''}>ทุกประเภทคำถาม</option>
            <option value="single" ${reviewHubState.typeFilter === 'single' ? 'selected' : ''}>Single Choice</option>
            <option value="multiple" ${reviewHubState.typeFilter === 'multiple' ? 'selected' : ''}>Multiple Choice (2)</option>
            <option value="dragdrop" ${reviewHubState.typeFilter === 'dragdrop' ? 'selected' : ''}>Drag &amp; Drop</option>
          </select>
        </div>
      </div>

      ${listQs.length > 0 ? cardsHtml : `
        <div class="empty-state">
          <div class="empty-ico">${reviewHubState.tab === 'mistakes' ? '🎉' : reviewHubState.tab === 'starred' ? '⭐' : '🔍'}</div>
          <h3 class="empty-title">
            ${reviewHubState.tab === 'mistakes' ? 'ไม่มีข้อสอบค้างในโพยข้อผิด!' : reviewHubState.tab === 'starred' ? 'ยังไม่มีข้อที่ติดดาว' : 'ไม่พบข้อสอบที่ตรงกับคำค้นหา'}
          </h3>
          <p class="empty-desc">
            ${reviewHubState.tab === 'mistakes'
              ? 'เมื่อคุณตอบผิดในโหมดฝึกทำหรือจำลองสอบ ระบบจะรวบรวมมาไว้ที่นี่ให้อัตโนมัติ'
              : reviewHubState.tab === 'starred'
                ? 'กดปุ่ม ★ ติดดาวที่ข้อไหนก็ได้ระหว่างทำข้อสอบ เพื่อเก็บไว้อ่านทบทวนก่อนสอบ'
                : 'ลองเปลี่ยนคำค้นหาหรือเลือกดูทุกประเภทคำถาม'}
          </p>
          <button class="btn btn-primary" data-go="study-setup" type="button">ไปหน้าฝึกทำข้อสอบ →</button>
        </div>
      `}
    `;

    root.querySelectorAll('[data-rtab]').forEach((b) => {
      b.onclick = () => {
        reviewHubState.tab = b.dataset.rtab;
        renderReviewHub(root);
      };
    });

    const searchInput = document.getElementById('review-search');
    searchInput.oninput = (e) => {
      reviewHubState.search = e.target.value;
      const pos = e.target.selectionStart;
      renderReviewHub(root);
      const nextInput = document.getElementById('review-search');
      if (nextInput) {
        nextInput.focus();
        nextInput.setSelectionRange(pos, pos);
      }
    };

    document.getElementById('review-domain-filter').onchange = (e) => {
      reviewHubState.domainFilter = e.target.value;
      renderReviewHub(root);
    };

    document.getElementById('review-type-filter').onchange = (e) => {
      reviewHubState.typeFilter = e.target.value;
      renderReviewHub(root);
    };

    const btnPracticeList = document.getElementById('btn-practice-list');
    if (btnPracticeList) {
      btnPracticeList.onclick = () => {
        startSession({
          mode: 'review',
          reviewSource: reviewHubState.tab,
          label: reviewHubState.tab === 'mistakes' ? 'ทบทวนโพยข้อผิด' : reviewHubState.tab === 'starred' ? 'ทบทวนข้อติดดาว ★' : 'ฝึกทำจากคลังข้อสอบ',
          questions: listQs.slice(),
          shuffleOptions: false
        });
      };
    }

    root.querySelectorAll('[data-toggle-star]').forEach((b) => {
      b.onclick = () => {
        toggleStar(Number(b.dataset.toggleStar));
        renderReviewHub(root);
      };
    });

    root.querySelectorAll('[data-clear-mistake]').forEach((b) => {
      b.onclick = () => {
        removeMistake(Number(b.dataset.clearMistake));
        renderReviewHub(root);
      };
    });

    root.querySelectorAll('[data-toggle-expand]').forEach((b) => {
      b.onclick = () => {
        const id = Number(b.dataset.toggleExpand);
        if (reviewHubState.expandedIds.has(id)) reviewHubState.expandedIds.delete(id);
        else reviewHubState.expandedIds.add(id);
        renderReviewHub(root);
      };
    });

    root.querySelectorAll('[data-practice-one]').forEach((b) => {
      b.onclick = () => {
        const q = QUESTION_MAP.get(Number(b.dataset.practiceOne));
        if (q) {
          startSession({
            mode: 'review',
            reviewSource: reviewHubState.tab,
            label: `ทบทวนข้อ #${q.id}`,
            questions: [q],
            shuffleOptions: false
          });
        }
      };
    });

    root.querySelectorAll('[data-go]').forEach((b) => {
      b.onclick = () => navigate(b.dataset.go);
    });
  }

  // ============================================================================
  // VIEW 5: ACTIVE SESSION (Study / Exam / Review)
  // ============================================================================
  function startSession(opts) {
    stopTimer();
    const preparedQs = opts.questions.map((q) => {
      if (q.type === 'dragdrop') {
        return {
          ...q,
          _pool: shuffle(q.items),
          targets: opts.shuffleOptions ? shuffle(q.targets) : q.targets
        };
      }
      if (opts.shuffleOptions) {
        const shuffled = shuffle(q.options);
        const oldToNew = {};
        const remappedOptions = shuffled.map((o, i) => {
          const newKey = String.fromCharCode(65 + i); // A, B, C, D, E...
          oldToNew[o.key] = newKey;
          return { key: newKey, text: o.text };
        });
        const remappedAnswer = q.answer.map((a) => oldToNew[a]).sort();
        return {
          ...q,
          options: remappedOptions,
          answer: remappedAnswer,
          _displayOptions: remappedOptions,
          _shuffledChoices: true
        };
      }
      return { ...q, _displayOptions: q.options, _shuffledChoices: false };
    });

    session = {
      mode: opts.mode, // 'study' | 'exam' | 'review'
      reviewSource: opts.reviewSource || null,
      label: opts.label || 'ฝึกทำข้อสอบ',
      questions: preparedQs,
      index: 0,
      answers: {},       // { [idx]: string | string[] | { [tid]: item } }
      checked: {},       // { [idx]: boolean } (for study/review)
      flags: new Set(),  // Set<idx>
      navFilter: 'all',  // 'all' | 'unanswered' | 'flagged'
      activeDragPick: null, // For tap-to-assign on Drag & Drop
      startedAt: Date.now(),
      durationSec: opts.durationSec || 0,
      remainingSec: opts.durationSec || 0,
      paused: false,
      submitted: false
    };

    currentView = 'session';
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });

    if (session.mode === 'exam' && session.durationSec > 0) {
      startTimer();
    }
  }

  function startTimer() {
    stopTimer();
    timerInterval = setInterval(() => {
      if (!session || session.mode !== 'exam' || session.paused || session.submitted) return;
      session.remainingSec--;
      const timerEl = document.getElementById('exam-timer-val');
      const pillEl = document.getElementById('exam-timer-pill');
      if (timerEl) timerEl.textContent = formatTime(session.remainingSec);
      if (pillEl) {
        pillEl.classList.toggle('warn', session.remainingSec <= 600 && session.remainingSec > 180);
        pillEl.classList.toggle('critical', session.remainingSec <= 180);
      }
      if (session.remainingSec <= 0) {
        stopTimer();
        toast('หมดเวลาสอบแล้ว! ระบบกำลังส่งข้อสอบอัตโนมัติ...');
        submitExam();
      }
    }, 1000);
  }

  function stopTimer() {
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
  }

  function buildNavigatorHtml(isDrawer) {
    const s = session;
    const total = s.questions.length;
    let answeredCnt = 0;
    for (let i = 0; i < total; i++) {
      if (isQuestionAnswered(s.questions[i], s.answers[i])) answeredCnt++;
    }
    const flaggedCnt = s.flags.size;
    const unansweredCnt = total - answeredCnt;

    const cells = [];
    for (let i = 0; i < total; i++) {
      const q = s.questions[i];
      const hasAns = isQuestionAnswered(q, s.answers[i]);
      const isFlag = s.flags.has(i);
      const isChecked = Boolean(s.checked[i]);
      if (s.navFilter === 'unanswered' && hasAns) continue;
      if (s.navFilter === 'flagged' && !isFlag) continue;

      const classes = ['nav-cell'];
      if (i === s.index) classes.push('current');
      if (isChecked) {
        classes.push(evaluateAnswer(q, s.answers[i]) ? 'res-correct' : 'res-wrong');
      } else {
        if (hasAns) classes.push('answered');
        if (isFlag) classes.push('flagged');
      }
      cells.push(`<button type="button" class="${classes.join(' ')}" data-jump="${i}" title="ข้อที่ ${i + 1} (#${q.id})">${i + 1}</button>`);
    }

    return `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
        <strong style="font-size:14.5px;">Navigator (${answeredCnt}/${total})</strong>
        ${isDrawer ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-close-drawer">ปิด</button>` : ''}
      </div>

      <div class="nav-legend">
        ${s.mode === 'exam' ? `
          <span class="legend-item"><span class="legend-dot dot-answered"></span>ทำแล้ว (${answeredCnt})</span>
          <span class="legend-item"><span class="legend-dot dot-unanswered"></span>ยังไม่ทำ (${unansweredCnt})</span>
          <span class="legend-item"><span class="legend-dot dot-flagged"></span>ปักธง (${flaggedCnt})</span>
        ` : `
          <span class="legend-item"><span class="legend-dot dot-correct"></span>ถูก</span>
          <span class="legend-item"><span class="legend-dot dot-wrong"></span>ผิด</span>
          <span class="legend-item"><span class="legend-dot dot-flagged"></span>ปักธง (${flaggedCnt})</span>
        `}
      </div>

      <div class="nav-filters">
        <button type="button" class="filter-pill ${s.navFilter === 'all' ? 'active' : ''}" data-nfilter="all">ทั้งหมด (${total})</button>
        <button type="button" class="filter-pill ${s.navFilter === 'unanswered' ? 'active' : ''}" data-nfilter="unanswered">ยังไม่ทำ (${unansweredCnt})</button>
        <button type="button" class="filter-pill ${s.navFilter === 'flagged' ? 'active' : ''}" data-nfilter="flagged">ปักธง (${flaggedCnt})</button>
      </div>

      <div class="nav-grid" style="${isDrawer ? 'max-height:50vh;' : ''}">
        ${cells.length > 0 ? cells.join('') : `<div style="grid-column:1/-1;text-align:center;padding:18px;font-size:13px;color:var(--text-muted);">ไม่มีข้อในตัวกรองนี้</div>`}
      </div>

      ${s.mode === 'exam' ? `
        <button type="button" class="btn btn-primary" style="width:100%;margin-top:14px;" data-trigger-submit="1">
          ส่งข้อสอบ (${answeredCnt}/${total})
        </button>
      ` : ''}
    `;
  }

  function renderSession(root) {
    if (!session) return navigate('dashboard');
    const s = session;
    const idx = s.index;
    const q = s.questions[idx];
    const ans = s.answers[idx];
    const isChecked = Boolean(s.checked[idx]);
    const isExam = s.mode === 'exam';
    const isFlagged = s.flags.has(idx);
    const starred = isStarred(q.id);
    const inMistakes = isInMistakes(q.id);

    // Build Interactive Answer Area
    let answerAreaHtml = '';
    if (q.type === 'single' || q.type === 'multiple') {
      const isMulti = q.type === 'multiple';
      const selectedArr = isMulti ? (Array.isArray(ans) ? ans : []) : (ans ? [ans] : []);
      const reqCount = q.chooseCount || 2;
      const dispOpts = q._displayOptions || q.options;

      if (isMulti) {
        const complete = selectedArr.length === reqCount;
        answerAreaHtml += `
          <div class="multi-hint ${complete ? 'complete' : ''}">
            <span>${complete ? '✓' : '☑️'}</span>
            <span>เลือกตอบ ${reqCount} ข้อ — เลือกแล้ว ${selectedArr.length} / ${reqCount} ข้อ ${complete ? '(ครบแล้ว)' : ''}</span>
          </div>
        `;
      }

      answerAreaHtml += `<div class="options-list">`;
      dispOpts.forEach((opt) => {
        const isSel = selectedArr.includes(opt.key);
        const isAns = q.answer.includes(opt.key);
        const classes = ['option-btn'];
        if (isMulti) classes.push('multi');
        let statusTag = '';
        if (isChecked) {
          if (isSel && isAns) {
            classes.push('correct');
            statusTag = `<span class="opt-status" style="color:var(--success);">✓ ถูกต้อง</span>`;
          } else if (isSel && !isAns) {
            classes.push('wrong');
            statusTag = `<span class="opt-status" style="color:var(--danger);">✕ ผิด</span>`;
          } else if (!isSel && isAns) {
            classes.push('missed');
            statusTag = `<span class="opt-status" style="color:var(--success);">← คำตอบที่ถูก</span>`;
          }
        } else if (isSel) {
          classes.push('selected');
        }

        answerAreaHtml += `
          <button type="button" class="${classes.join(' ')}" data-opt="${esc(opt.key)}" ${isChecked ? 'disabled' : ''}>
            <span class="opt-badge">${esc(opt.key)}</span>
            <span class="opt-text">${esc(opt.text)}</span>
            ${statusTag}
          </button>
        `;
      });
      answerAreaHtml += `</div>`;
    } else if (q.type === 'dragdrop') {
      const map = (ans && typeof ans === 'object') ? ans : {};
      const placedItems = new Set(Object.values(map));
      const filledCount = q.targets.filter((t) => Boolean(map[t.id])).length;
      const pool = q._pool || q.items;

      answerAreaHtml += `
        <div class="dd-instructions">
          <span>💡 <strong>ลากวาง (Drag &amp; Drop)</strong> หรือ <strong>แตะเลือกตัวเลือกด้านบน → แตะช่องคำตอบด้านล่าง</strong></span>
          <span class="chip ${filledCount === q.targets.length ? 'chip-success' : 'chip-primary'}">จับคู่แล้ว ${filledCount} / ${q.targets.length}</span>
        </div>

        <div class="dd-pool-title">ตัวเลือกสำหรับจับคู่ ${pool.length > q.targets.length ? '(มีตัวเลือกหลอกบางข้อไม่ถูกใช้)' : ''}</div>
        <div class="dd-pool" id="dd-pool">
          ${pool.map((item) => {
            const used = placedItems.has(item);
            const picked = s.activeDragPick === item;
            return `
              <button type="button"
                class="dd-chip ${used ? 'used' : ''} ${picked ? 'active-pick' : ''}"
                draggable="${!isChecked && !used ? 'true' : 'false'}"
                data-dd-item="${esc(item)}"
                ${isChecked || used ? 'disabled' : ''}>
                <span aria-hidden="true">⋮⋮</span>
                <span>${esc(item)}</span>
              </button>
            `;
          }).join('')}
        </div>

        <div class="dd-pool-title">พื้นที่วางคำตอบ (Answer Area)</div>
        <div class="dd-targets">
          ${q.targets.map((t) => {
            const val = map[t.id] || '';
            let rowCls = 'dd-row';
            let correctHint = '';
            if (isChecked) {
              if (val === t.correct) rowCls += ' correct';
              else {
                rowCls += ' wrong';
                correctHint = `<div class="dd-correct-hint">✓ เฉลยที่ถูกต้อง: ${esc(t.correct)}</div>`;
              }
            }
            const ready = !isChecked && Boolean(s.activeDragPick);
            return `
              <div class="${rowCls}" data-dd-row="${esc(t.id)}">
                <div class="dd-slot ${val ? 'filled' : ''} ${ready ? 'ready-target' : ''}" data-dd-slot="${esc(t.id)}" tabindex="0" role="button">
                  ${val
                    ? `<span>${esc(val)}</span>${!isChecked ? `<button type="button" class="dd-clear-x" data-dd-clear="${esc(t.id)}" title="นำออก">×</button>` : ''}`
                    : `<span class="dd-slot-placeholder">${ready ? 'กดเพื่อวางที่นี่ ↓' : 'ลากมาวาง หรือแตะเพื่อจับคู่'}</span>`
                  }
                </div>
                <div class="dd-target-label">${esc(t.label)}</div>
                ${correctHint}
              </div>
            `;
          }).join('')}
        </div>
      `;
    }

    // Feedback & Explanation box (Study / Review mode after checking)
    let feedbackHtml = '';
    if (isChecked && !isExam) {
      const ok = evaluateAnswer(q, ans);
      const ansDisplay = q.type === 'dragdrop'
        ? q.targets.map((t) => `${t.correct}`).join(' / ')
        : q.answer.join(', ');

      feedbackHtml = `
        <div class="feedback-box ${ok ? 'correct' : 'wrong'}">
          <div class="feedback-head">
            <span class="feedback-verdict">${ok ? '🎉 ตอบถูกต้อง!' : '❌ ยังไม่ถูกต้อง'}</span>
            ${q.type !== 'dragdrop' ? `<span class="chip ${ok ? 'chip-success' : 'chip-danger'}">เฉลย: ${esc(ansDisplay)}${q._shuffledChoices ? ' (สลับช้อยส์แล้ว)' : ''}</span>` : ''}
          </div>
          <div class="explanation-text"><strong>คำอธิบาย:</strong>\n${esc(q.explanation)}</div>

          ${ok && inMistakes ? `
            <div class="mistake-clear-banner">
              <span>✨ ข้อนี้เคยอยู่ใน <strong>โพยข้อผิด</strong> และตอนนี้คุณตอบถูกแล้ว!</span>
              <button type="button" class="btn btn-success btn-sm" id="btn-clear-mistake-now">✓ เคลียร์ออกจากโพยข้อผิด</button>
            </div>
          ` : ''}

          ${!ok ? `
            <div style="margin-top:12px;font-size:12.5px;color:var(--danger);font-weight:600;">
              📌 บันทึกข้อ #${q.id} ลงใน "โพยข้อผิด" อัตโนมัติแล้วเพื่อไว้ทบทวนภายหลัง
            </div>
          ` : ''}
        </div>
      `;
    }

    const timerClass = s.remainingSec <= 180 ? 'critical' : (s.remainingSec <= 600 ? 'warn' : '');

    root.innerHTML = `
      <div class="session-bar">
        <div class="session-bar-left">
          <button type="button" class="btn btn-secondary btn-sm" id="btn-exit-session">← ออก</button>
          <span class="chip chip-primary">${esc(s.label)}</span>
          <strong style="font-size:14px;">ข้อ ${idx + 1} / ${s.questions.length}</strong>
        </div>
        <div class="session-bar-right">
          ${isExam ? `
            <div class="timer-pill ${timerClass}" id="exam-timer-pill">
              <span>⏱️</span>
              <span id="exam-timer-val">${formatTime(s.remainingSec)}</span>
              <button type="button" id="btn-pause-timer" style="border:none;background:none;padding:0 2px;font-size:13px;" title="พัก/จับเวลาต่อ">${s.paused ? '▶️' : '⏸️'}</button>
            </div>
          ` : ''}
          <button type="button" class="btn btn-secondary btn-sm mobile-only" id="btn-open-drawer">
            🔢 เลขข้อ (${idx + 1}/${s.questions.length})
          </button>
          ${isExam ? `<button type="button" class="btn btn-primary btn-sm" data-trigger-submit="1">ส่งข้อสอบ</button>` : ''}
        </div>
      </div>

      <div class="session-layout">
        <article class="question-card">
          <div class="q-header">
            <div class="q-meta-left">
              <span class="q-num-pill">ข้อที่ ${idx + 1} <span style="opacity:0.75;font-weight:600;">(คลัง #${q.id})</span></span>
              ${q.domain ? `<span class="chip chip-domain">${esc(q.domain)}</span>` : ''}
              <span class="chip">${esc(typeLabel(q.type, q.chooseCount))}</span>
              ${inMistakes ? `<span class="chip chip-danger">อยู่ในโพยข้อผิด</span>` : ''}
            </div>
            <div class="q-actions-right">
              <button type="button" class="action-chip ${isFlagged ? 'active-flag' : ''}" id="btn-flag-q">
                🚩 ${isFlagged ? 'ปักธงแล้ว' : 'Flag for Review'}
              </button>
              <button type="button" class="action-chip ${starred ? 'active-star' : ''}" id="btn-star-q">
                ${starred ? '★ ติดดาว' : '☆ ติดดาว'}
              </button>
            </div>
          </div>

          <div class="q-prompt">${esc(q.prompt)}</div>
          ${renderExhibit(q.exhibit)}
          ${answerAreaHtml}
          ${feedbackHtml}

          <div class="q-footer">
            <div class="q-footer-group">
              <button type="button" class="btn btn-secondary" id="btn-prev-q" ${idx === 0 ? 'disabled' : ''}>← ข้อก่อนหน้า</button>
            </div>
            <div class="q-footer-group">
              ${!isExam && !isChecked ? `
                <button type="button" class="btn btn-primary" id="btn-check-answer">ตรวจคำตอบ ✓</button>
              ` : ''}
              ${!isExam && isChecked && idx === s.questions.length - 1 ? `
                <button type="button" class="btn btn-success" id="btn-finish-study">สรุปผลการฝึกทำ ✓</button>
              ` : ''}
              ${idx < s.questions.length - 1 ? `
                <button type="button" class="btn ${isExam || isChecked ? 'btn-primary' : 'btn-outline'}" id="btn-next-q">ข้อถัดไป →</button>
              ` : (isExam ? `<button type="button" class="btn btn-primary" data-trigger-submit="1">ส่งข้อสอบทั้งหมด ✓</button>` : '')}
            </div>
          </div>
        </article>

        <aside class="navigator-card" id="desktop-navigator">
          ${buildNavigatorHtml(false)}
        </aside>
      </div>
    `;

    bindSessionEvents(root);
  }

  function bindSessionEvents(root) {
    const s = session;
    const idx = s.index;
    const q = s.questions[idx];
    const isChecked = Boolean(s.checked[idx]);

    document.getElementById('btn-exit-session').onclick = () => {
      const target = s.mode === 'review' ? 'review-hub' : 'dashboard';
      navigate(target);
    };

    const btnPause = document.getElementById('btn-pause-timer');
    if (btnPause) {
      btnPause.onclick = () => {
        s.paused = !s.paused;
        toast(s.paused ? 'หยุดเวลาชั่วคราว' : 'เริ่มจับเวลาต่อแล้ว');
        renderSession(root);
      };
    }

    document.getElementById('btn-flag-q').onclick = () => {
      if (s.flags.has(idx)) s.flags.delete(idx);
      else s.flags.add(idx);
      renderSession(root);
    };

    document.getElementById('btn-star-q').onclick = () => {
      toggleStar(q.id);
      renderSession(root);
    };

    document.getElementById('btn-prev-q').onclick = () => {
      if (s.index > 0) {
        s.index--;
        s.activeDragPick = null;
        renderSession(root);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    };

    const btnNext = document.getElementById('btn-next-q');
    if (btnNext) {
      btnNext.onclick = () => {
        if (s.index < s.questions.length - 1) {
          s.index++;
          s.activeDragPick = null;
          renderSession(root);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
      };
    }

    // Single / Multiple Choice selection
    if (!isChecked && (q.type === 'single' || q.type === 'multiple')) {
      root.querySelectorAll('[data-opt]').forEach((btn) => {
        btn.onclick = () => {
          const key = btn.dataset.opt;
          if (q.type === 'single') {
            s.answers[idx] = key;
          } else {
            const cur = Array.isArray(s.answers[idx]) ? [...s.answers[idx]] : [];
            const req = q.chooseCount || 2;
            const pos = cur.indexOf(key);
            if (pos >= 0) {
              cur.splice(pos, 1);
            } else {
              if (cur.length >= req) {
                toast(`ข้อนี้เลือกได้ ${req} ข้อเท่านั้น (กดยกเลิกข้อเดิมก่อนเพื่อเปลี่ยน)`);
                return;
              }
              cur.push(key);
            }
            s.answers[idx] = cur;
          }
          renderSession(root);
        };
      });
    }

    // Drag & Drop / Tap-to-Assign
    if (!isChecked && q.type === 'dragdrop') {
      const assignToSlot = (targetId, itemText) => {
        const cur = (s.answers[idx] && typeof s.answers[idx] === 'object') ? { ...s.answers[idx] } : {};
        // Remove itemText if it was placed in another slot
        Object.keys(cur).forEach((k) => {
          if (cur[k] === itemText) delete cur[k];
        });
        cur[targetId] = itemText;
        s.answers[idx] = cur;
        s.activeDragPick = null;
        renderSession(root);
      };

      root.querySelectorAll('[data-dd-item]').forEach((chip) => {
        const item = chip.dataset.ddItem;
        chip.onclick = () => {
          s.activeDragPick = s.activeDragPick === item ? null : item;
          renderSession(root);
        };
        chip.ondragstart = (e) => {
          e.dataTransfer.setData('text/plain', item);
          e.dataTransfer.effectAllowed = 'move';
          s.activeDragPick = item;
        };
      });

      root.querySelectorAll('[data-dd-row]').forEach((row) => {
        const tid = row.dataset.ddRow;
        row.ondragover = (e) => {
          e.preventDefault();
          row.classList.add('drag-over');
        };
        row.ondragleave = () => row.classList.remove('drag-over');
        row.ondrop = (e) => {
          e.preventDefault();
          row.classList.remove('drag-over');
          const droppedItem = e.dataTransfer.getData('text/plain') || s.activeDragPick;
          if (droppedItem) assignToSlot(tid, droppedItem);
        };
      });

      root.querySelectorAll('[data-dd-slot]').forEach((slot) => {
        const tid = slot.dataset.ddSlot;
        slot.onclick = (e) => {
          if (e.target.closest('[data-dd-clear]')) return;
          if (s.activeDragPick) {
            assignToSlot(tid, s.activeDragPick);
          } else {
            const cur = s.answers[idx] || {};
            if (cur[tid]) {
              const next = { ...cur };
              delete next[tid];
              s.answers[idx] = next;
              renderSession(root);
            } else {
              toast('กรุณาแตะเลือกคำตอบจากกรอบด้านบนก่อน แล้วจึงแตะช่องนี้');
            }
          }
        };
      });

      root.querySelectorAll('[data-dd-clear]').forEach((xbtn) => {
        xbtn.onclick = (e) => {
          e.stopPropagation();
          const tid = xbtn.dataset.ddClear;
          const next = { ...(s.answers[idx] || {}) };
          delete next[tid];
          s.answers[idx] = next;
          renderSession(root);
        };
      });
    }

    // Check Answer (Study / Review Mode)
    const btnCheck = document.getElementById('btn-check-answer');
    if (btnCheck) {
      btnCheck.onclick = () => {
        const curAns = s.answers[idx];
        if (q.type === 'single' && !isQuestionComplete(q, curAns)) {
          toast('กรุณาเลือกคำตอบ 1 ข้อก่อนกดตรวจ');
          return;
        }
        if (q.type === 'multiple' && !isQuestionComplete(q, curAns)) {
          const picked = Array.isArray(curAns) ? curAns.length : 0;
          toast(`ข้อนี้ต้องเลือกให้ครบ ${q.chooseCount || 2} ข้อ (ตอนนี้เลือกแล้ว ${picked} ข้อ)`);
          return;
        }
        if (q.type === 'dragdrop' && !isQuestionComplete(q, curAns)) {
          toast('กรุณาจับคู่คำตอบให้ครบทุกช่องก่อนกดตรวจ');
          return;
        }
        const ok = evaluateAnswer(q, curAns);
        s.checked[idx] = true;
        recordOutcome(q.id, ok);
        renderSession(root);
      };
    }

    const btnClearMistakeNow = document.getElementById('btn-clear-mistake-now');
    if (btnClearMistakeNow) {
      btnClearMistakeNow.onclick = () => {
        removeMistake(q.id);
        renderSession(root);
      };
    }

    const btnFinishStudy = document.getElementById('btn-finish-study');
    if (btnFinishStudy) {
      btnFinishStudy.onclick = () => {
        const total = s.questions.length;
        let correct = 0;
        let checkedCnt = 0;
        s.questions.forEach((item, i) => {
          if (s.checked[i]) {
            checkedCnt++;
            if (evaluateAnswer(item, s.answers[i])) correct++;
          }
        });
        const pct = checkedCnt > 0 ? Math.round((correct / checkedCnt) * 100) : 0;
        openModal(`
          <h3 style="margin:0 0 8px;font-size:20px;">🎉 จบเซสชันการฝึกทำ!</h3>
          <p style="margin:0 0 14px;font-size:14px;color:var(--text-secondary);">${esc(s.label)}</p>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:18px;">
            <div class="kpi-card"><span class="kpi-label">ตอบถูก</span><span class="kpi-val" style="color:var(--success)">${correct}/${total}</span></div>
            <div class="kpi-card"><span class="kpi-label">ความแม่นยำ</span><span class="kpi-val">${pct}%</span></div>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;">
            <button class="btn btn-secondary" id="m-go-review" type="button">ไปหน้าทบทวน</button>
            <button class="btn btn-primary" id="m-go-home" type="button">กลับแดชบอร์ด</button>
          </div>
        `);
        document.getElementById('m-go-review').onclick = () => { closeModal(); navigate('review-hub'); };
        document.getElementById('m-go-home').onclick = () => { closeModal(); navigate('dashboard'); };
      };
    }

    // Bind Navigator Controls (Desktop)
    bindNavigatorControls(document.getElementById('desktop-navigator'), root);

    // Mobile Drawer Button
    const btnOpenDrawer = document.getElementById('btn-open-drawer');
    if (btnOpenDrawer) {
      btnOpenDrawer.onclick = () => {
        const back = document.getElementById('nav-drawer-backdrop');
        const sheet = document.getElementById('nav-drawer-sheet');
        sheet.innerHTML = buildNavigatorHtml(true);
        back.classList.remove('hidden');
        bindNavigatorControls(sheet, root);
        const closeBtn = document.getElementById('btn-close-drawer');
        if (closeBtn) closeBtn.onclick = closeNavDrawer;
      };
    }

    // Submit Exam triggers
    root.querySelectorAll('[data-trigger-submit]').forEach((b) => {
      b.onclick = () => promptSubmitExam();
    });
  }

  function bindNavigatorControls(container, root) {
    if (!container || !session) return;
    container.querySelectorAll('[data-jump]').forEach((b) => {
      b.onclick = () => {
        session.index = Number(b.dataset.jump);
        session.activeDragPick = null;
        closeNavDrawer();
        renderSession(root);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      };
    });
    container.querySelectorAll('[data-nfilter]').forEach((b) => {
      b.onclick = () => {
        session.navFilter = b.dataset.nfilter;
        const isDrawer = container.id === 'nav-drawer-sheet';
        container.innerHTML = buildNavigatorHtml(isDrawer);
        bindNavigatorControls(container, root);
        if (isDrawer) {
          const closeBtn = document.getElementById('btn-close-drawer');
          if (closeBtn) closeBtn.onclick = closeNavDrawer;
        }
      };
    });
    container.querySelectorAll('[data-trigger-submit]').forEach((b) => {
      b.onclick = () => {
        closeNavDrawer();
        promptSubmitExam();
      };
    });
  }

  function promptSubmitExam() {
    if (!session) return;
    const total = session.questions.length;
    let completeCnt = 0;
    let incompleteMulti = 0;
    session.questions.forEach((q, i) => {
      const a = session.answers[i];
      if (isQuestionComplete(q, a)) completeCnt++;
      else if (isQuestionAnswered(q, a)) incompleteMulti++;
    });
    const unanswered = total - completeCnt;
    const flagged = session.flags.size;

    openModal(`
      <h3 style="margin:0 0 8px;font-size:19px;">ยืนยันส่งข้อสอบ?</h3>
      <div style="display:flex;flex-direction:column;gap:8px;margin:14px 0 18px;font-size:14px;">
        <div>✅ ตอบครบสมบูรณ์: <strong>${completeCnt} / ${total} ข้อ</strong></div>
        ${unanswered > 0 ? `<div style="color:var(--danger);">⚠️ ยังไม่ตอบ / ตอบไม่ครบ: <strong>${unanswered} ข้อ</strong> ${incompleteMulti > 0 ? `(มี ${incompleteMulti} ข้อที่ยังเลือก/จับคู่ไม่ครบ)` : ''}</div>` : ''}
        ${flagged > 0 ? `<div style="color:var(--warning);">🚩 ปักธงรอทบทวนไว้: <strong>${flagged} ข้อ</strong></div>` : ''}
      </div>
      <div style="display:flex;justify-content:flex-end;gap:10px;">
        <button class="btn btn-secondary" id="modal-cancel" type="button">กลับไปทบทวน</button>
        <button class="btn btn-primary" id="modal-confirm-submit" type="button">ส่งข้อสอบและตรวจคะแนน</button>
      </div>
    `);
    document.getElementById('modal-cancel').onclick = closeModal;
    document.getElementById('modal-confirm-submit').onclick = () => {
      closeModal();
      submitExam();
    };
  }

  function submitExam() {
    if (!session || session.submitted) return;
    session.submitted = true;
    stopTimer();

    const elapsedSec = Math.max(1, Math.min(session.durationSec || 99999, Math.round((Date.now() - session.startedAt) / 1000)));
    const items = session.questions.map((q, i) => {
      const ans = session.answers[i];
      const ok = evaluateAnswer(q, ans);
      recordOutcome(q.id, ok);
      return {
        order: i + 1,
        question: q,
        userAnswer: ans,
        isCorrect: ok,
        isFlagged: session.flags.has(i)
      };
    });

    const total = items.length;
    const correct = items.filter((it) => it.isCorrect).length;
    const pct = Math.round((correct / total) * 1000) / 10;
    const passed = pct >= PASS_THRESHOLD;

    const record = {
      id: Date.now(),
      date: new Date().toISOString(),
      label: session.label,
      total,
      correct,
      pct,
      passed,
      durationSec: elapsedSec
    };
    state.examHistory.unshift(record);
    if (state.examHistory.length > 50) state.examHistory.length = 50;
    saveState();

    lastExamResult = { record, items };
    resultReviewFilter = 'all';
    session = null;
    currentView = 'exam-result';
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  // ============================================================================
  // VIEW 6: EXAM RESULT & FULL REVIEW
  // ============================================================================
  function renderExamResult(root) {
    if (!lastExamResult) return navigate('dashboard');
    const { record, items } = lastExamResult;
    const wrongCount = record.total - record.correct;
    const flaggedCount = items.filter((it) => it.isFlagged).length;

    // Breakdown by question type & by 5 Exam Domains
    const byType = { single: { c: 0, t: 0 }, multiple: { c: 0, t: 0 }, dragdrop: { c: 0, t: 0 } };
    const byDomain = {};
    REPORT_DOMAIN_ORDER.forEach((d) => { byDomain[d] = { c: 0, t: 0 }; });
    items.forEach((it) => {
      const b = byType[it.question.type];
      b.t++;
      if (it.isCorrect) b.c++;
      const d = it.question.domain || 'Govern';
      if (!byDomain[d]) byDomain[d] = { c: 0, t: 0 };
      byDomain[d].t++;
      if (it.isCorrect) byDomain[d].c++;
    });

    const testedDomains = REPORT_DOMAIN_ORDER.filter((d) => byDomain[d].t > 0).map((d) => ({
      id: d,
      c: byDomain[d].c,
      t: byDomain[d].t,
      pct: Math.round((byDomain[d].c / byDomain[d].t) * 100)
    }));
    const weakestDomain = testedDomains.slice().sort((a, b) => a.pct - b.pct)[0] || null;

    const ringColor = record.passed ? 'var(--success)' : 'var(--danger)';
    const filtered = items.filter((it) => {
      if (resultReviewFilter === 'wrong') return !it.isCorrect;
      if (resultReviewFilter === 'correct') return it.isCorrect;
      if (resultReviewFilter === 'flagged') return it.isFlagged;
      return true;
    });

    const reviewCards = filtered.map((it) => {
      const q = it.question;
      const starred = isStarred(q.id);

      let detailHtml = '';
      if (q.type === 'dragdrop') {
        const userMap = (it.userAnswer && typeof it.userAnswer === 'object') ? it.userAnswer : {};
        detailHtml = `
          <div class="table-wrap" style="margin-top:10px;">
            <table class="exhibit-table" style="border:1px solid var(--border);border-radius:10px;overflow:hidden;">
              <thead><tr><th>หัวข้อ / คำอธิบาย</th><th>คำตอบของคุณ</th><th>เฉลยที่ถูกต้อง</th></tr></thead>
              <tbody>
                ${q.targets.map((t) => {
                  const u = userMap[t.id] || '(ไม่ได้ตอบ)';
                  const match = u === t.correct;
                  return `<tr>
                    <td>${esc(t.label)}</td>
                    <td style="font-weight:700;color:${match ? 'var(--success)' : 'var(--danger)'}">${match ? '✓ ' : '✕ '}${esc(u)}</td>
                    <td style="font-weight:700;color:var(--success)">${esc(t.correct)}</td>
                  </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        `;
      } else {
        const userArr = q.type === 'multiple'
          ? (Array.isArray(it.userAnswer) ? it.userAnswer : [])
          : (it.userAnswer ? [it.userAnswer] : []);
        detailHtml = `
          <div style="display:flex;flex-direction:column;gap:6px;margin-top:10px;">
            ${q.options.map((o) => {
              const isSel = userArr.includes(o.key);
              const isAns = q.answer.includes(o.key);
              let bg = 'var(--bg-subtle)';
              let border = 'var(--border)';
              let badge = '';
              if (isAns && isSel) { bg = 'var(--success-bg)'; border = 'var(--success-border)'; badge = '✓ ถูกต้อง (ที่คุณเลือก)'; }
              else if (isAns && !isSel) { bg = 'var(--success-bg)'; border = 'var(--success-border)'; badge = '✓ เฉลยที่ถูกต้อง'; }
              else if (!isAns && isSel) { bg = 'var(--danger-bg)'; border = 'var(--danger-border)'; badge = '✕ คำตอบที่คุณเลือก'; }
              return `
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;padding:9px 12px;border-radius:10px;background:${bg};border:1px solid ${border};font-size:13.5px;">
                  <span><strong>${esc(o.key)}.</strong> ${esc(o.text)}</span>
                  ${badge ? `<span style="font-size:12px;font-weight:700;white-space:nowrap;color:${isAns ? 'var(--success)' : 'var(--danger)'}">${badge}</span>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        `;
      }

      return `
        <div class="review-item-card ${it.isCorrect ? 'is-correct' : 'is-wrong'}">
          <div class="review-item-head">
            <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
              <span class="q-num-pill">ข้อ ${it.order} (คลัง #${q.id})</span>
              <span class="chip ${it.isCorrect ? 'chip-success' : 'chip-danger'}">${it.isCorrect ? '✓ ตอบถูก' : '✕ ตอบผิด'}</span>
              ${q.domain ? `<span class="chip chip-domain">${esc(q.domain)}</span>` : ''}
              <span class="chip">${esc(typeShort(q.type))}</span>
              ${it.isFlagged ? `<span class="chip chip-warning">🚩 ปักธง</span>` : ''}
            </div>
            <button type="button" class="action-chip ${starred ? 'active-star' : ''}" data-res-star="${q.id}">
              ${starred ? '★ ติดดาวแล้ว' : '☆ ติดดาว'}
            </button>
          </div>
          <div style="font-size:15px;line-height:1.55;white-space:pre-line;">${esc(q.prompt)}</div>
          ${renderExhibit(q.exhibit)}
          ${detailHtml}
          <div style="margin-top:12px;padding:12px 14px;border-radius:10px;background:var(--bg-subtle);font-size:13.5px;line-height:1.6;white-space:pre-line;">
            <strong>คำอธิบาย:</strong>\n${esc(q.explanation)}
          </div>
        </div>
      `;
    }).join('');

    root.innerHTML = `
      <section class="result-hero">
        <div class="score-ring" style="background:conic-gradient(${ringColor} ${record.pct}%, var(--bg-subtle) 0);">
          <div class="score-ring-inner">
            <span class="score-pct" style="color:${ringColor}">${record.pct}%</span>
            <span class="score-lbl">${record.correct} / ${record.total} ข้อ</span>
          </div>
        </div>

        <div>
          <span class="pass-badge ${record.passed ? 'pass' : 'fail'}">
            ${record.passed ? '🏆 สอบผ่าน (PASS — เกณฑ์ 70%)' : '📘 ยังไม่ผ่านเกณฑ์ (FAIL — ต้องการ 70%)'}
          </span>
          <h1 style="margin:4px 0 8px;font-size:22px;">สรุปผลการจำลองสอบ — ${esc(record.label)}</h1>
          <div style="display:flex;flex-wrap:wrap;gap:14px;font-size:13.5px;color:var(--text-secondary);margin-bottom:14px;">
            <span>✅ ตอบถูก: <strong>${record.correct}</strong></span>
            <span>❌ ตอบผิด: <strong>${wrongCount}</strong></span>
            <span>⏱️ เวลาที่ใช้: <strong>${formatTime(record.durationSec)}</strong></span>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px;">
            ${byType.single.t ? `<span class="chip">Single: ${byType.single.c}/${byType.single.t}</span>` : ''}
            ${byType.multiple.t ? `<span class="chip">Multiple (2): ${byType.multiple.c}/${byType.multiple.t}</span>` : ''}
            ${byType.dragdrop.t ? `<span class="chip">Drag &amp; Drop: ${byType.dragdrop.c}/${byType.dragdrop.t}</span>` : ''}
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button class="btn btn-primary" data-go="exam-setup" type="button">จำลองสอบรอบใหม่</button>
            ${wrongCount > 0 ? `<button class="btn btn-secondary" id="btn-retry-wrong-only" type="button">🔥 ฝึกทวนข้อที่ผิดรอบนี้ (${wrongCount} ข้อ)</button>` : ''}
            ${weakestDomain && weakestDomain.pct < 80 ? `<button class="btn btn-secondary" id="btn-drill-weakest" type="button">🎯 เจาะ ${esc(weakestDomain.id)} (${weakestDomain.pct}%)</button>` : ''}
            <button class="btn btn-outline" data-go="dashboard" type="button">กลับแดชบอร์ด</button>
          </div>
        </div>
      </section>

      <section class="domain-report-card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:12px;">
          <h2 class="section-title" style="margin:0;">📊 ใบคะแนนแยกตาม 5 Test Domains (เทียบเกณฑ์ 70% &amp; รอบก่อน)</h2>
          <span style="font-size:12px;color:var(--text-muted);">เส้นประบนแถบ = เกณฑ์ผ่าน 70%</span>
        </div>
        ${REPORT_DOMAIN_ORDER.map((domId) => {
          const stat = byDomain[domId];
          const meta = getDomainMeta(domId);
          const pct = stat.t > 0 ? Math.round((stat.c / stat.t) * 100) : null;
          const barCol = pct === null ? 'var(--border-strong)' : (pct >= 70 ? 'var(--success)' : (pct >= 50 ? 'var(--warning)' : 'var(--danger)'));
          const diff = (pct !== null && meta.prevScore !== null) ? pct - meta.prevScore : null;
          const diffText = diff === null ? '' : (diff > 0 ? `<span style="color:var(--success);font-weight:700;">(+${diff}%)</span>` : (diff < 0 ? `<span style="color:var(--danger);font-weight:700;">(${diff}%)</span>` : `<span style="color:var(--text-muted);">(เท่าเดิม)</span>`));
          return `
            <div class="domain-report-row">
              <div>
                <div style="font-weight:800;font-size:14px;">${esc(domId)}</div>
                <div style="font-size:11.5px;color:var(--text-muted);">น้ำหนัก ${meta.weight}% • รอบก่อน ${meta.prevScore}%</div>
              </div>
              <div class="domain-bar-wrap" style="height:10px;">
                <div class="domain-bar-fill" style="width:${pct !== null ? pct : 0}%;background:${barCol};"></div>
                <div class="domain-pass-line"></div>
              </div>
              <div style="text-align:right;font-size:13.5px;white-space:nowrap;">
                ${pct !== null ? `<strong style="color:${barCol};font-size:15px;">${pct}%</strong> <span style="color:var(--text-muted);">(${stat.c}/${stat.t})</span> ${diffText}` : '<span style="color:var(--text-muted);">ไม่มีในรอบนี้</span>'}
              </div>
            </div>
          `;
        }).join('')}
      </section>

      <div class="section-head">
        <h2 class="section-title">ตรวจคำตอบอย่างละเอียด (${filtered.length} ข้อ)</h2>
      </div>

      <div class="review-tabs">
        <button type="button" class="tab-btn ${resultReviewFilter === 'all' ? 'active' : ''}" data-rf="all">ทั้งหมด (${items.length})</button>
        <button type="button" class="tab-btn ${resultReviewFilter === 'wrong' ? 'active' : ''}" data-rf="wrong">ตอบผิด (${wrongCount})</button>
        <button type="button" class="tab-btn ${resultReviewFilter === 'correct' ? 'active' : ''}" data-rf="correct">ตอบถูก (${record.correct})</button>
        <button type="button" class="tab-btn ${resultReviewFilter === 'flagged' ? 'active' : ''}" data-rf="flagged">ปักธง (${flaggedCount})</button>
      </div>

      ${reviewCards || `<div class="empty-state"><div class="empty-ico">✨</div><h3 class="empty-title">ไม่มีข้อสอบในตัวกรองนี้</h3></div>`}
    `;

    root.querySelectorAll('[data-rf]').forEach((b) => {
      b.onclick = () => {
        resultReviewFilter = b.dataset.rf;
        renderExamResult(root);
      };
    });

    root.querySelectorAll('[data-res-star]').forEach((b) => {
      b.onclick = () => {
        toggleStar(Number(b.dataset.resStar));
        renderExamResult(root);
      };
    });

    const btnRetryWrong = document.getElementById('btn-retry-wrong-only');
    if (btnRetryWrong) {
      btnRetryWrong.onclick = () => {
        const wrongQs = items.filter((it) => !it.isCorrect).map((it) => it.question);
        startSession({
          mode: 'review',
          reviewSource: 'mistakes',
          label: `ทบทวนข้อผิดจากรอบสอบ (${wrongQs.length} ข้อ)`,
          questions: wrongQs,
          shuffleOptions: false
        });
      };
    }

    const btnDrillWeakest = document.getElementById('btn-drill-weakest');
    if (btnDrillWeakest && weakestDomain) {
      btnDrillWeakest.onclick = () => {
        studyConfig.source = 'domain';
        studyConfig.domainFilter = weakestDomain.id;
        const p = QUESTIONS.filter((q) => q.domain === weakestDomain.id);
        studyConfig.count = Math.min(20, p.length);
        studyConfig.order = 'random';
        navigate('study-setup');
      };
    }

    root.querySelectorAll('[data-go]').forEach((b) => {
      b.onclick = () => navigate(b.dataset.go);
    });
  }

  // ============================================================================
  // PASSWORD ACCESS GATE (Pure-JS SHA-256 — works on file://, HTTP & HTTPS)
  // ============================================================================
  const AUTH_STORAGE_KEY = 'cisdf_auth_unlocked_v1';
  const AUTH_CUSTOM_HASH_KEY = 'cisdf_custom_pass_hash_v1';
  // Default password hash (SHA-256 of "0000")
  const DEFAULT_PASS_HASH = '9af15b336e6a9619928537df30b2e6a2376569fcf9d7e773eccede65606529a0';

  function sha256(ascii) {
    function rightRotate(v, amt) { return (v >>> amt) | (v << (32 - amt)); }
    const mathPow = Math.pow;
    const maxWord = mathPow(2, 32);
    let result = '';
    const words = [];
    const bytes = new TextEncoder().encode(String(ascii));
    const bitLen = bytes.length * 8;
    const hash = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const k = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];

    const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
    padded.set(bytes);
    padded[bytes.length] = 0x80;
    const view = new DataView(padded.buffer);
    view.setUint32(padded.length - 8, Math.floor(bitLen / maxWord), false);
    view.setUint32(padded.length - 4, bitLen >>> 0, false);

    for (let i = 0; i < padded.length; i += 4) {
      words.push(view.getUint32(i, false));
    }
    const w = new Array(64);
    for (let j = 0; j < words.length; j += 16) {
      for (let i = 0; i < 16; i++) w[i] = words[j + i];
      for (let i = 16; i < 64; i++) {
        const s0 = rightRotate(w[i - 15], 7) ^ rightRotate(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rightRotate(w[i - 2], 17) ^ rightRotate(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = hash;
      for (let i = 0; i < 64; i++) {
        const S1 = rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + k[i] + w[i]) >>> 0;
        const S0 = rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      hash[0] = (hash[0] + a) >>> 0;
      hash[1] = (hash[1] + b) >>> 0;
      hash[2] = (hash[2] + c) >>> 0;
      hash[3] = (hash[3] + d) >>> 0;
      hash[4] = (hash[4] + e) >>> 0;
      hash[5] = (hash[5] + f) >>> 0;
      hash[6] = (hash[6] + g) >>> 0;
      hash[7] = (hash[7] + h) >>> 0;
    }
    for (let i = 0; i < hash.length; i++) {
      result += hash[i].toString(16).padStart(8, '0');
    }
    return result;
  }

  function getActivePassHash() {
    try {
      return localStorage.getItem(AUTH_CUSTOM_HASH_KEY) || DEFAULT_PASS_HASH;
    } catch {
      return DEFAULT_PASS_HASH;
    }
  }

  function isUnlocked() {
    const active = getActivePassHash();
    try {
      if (sessionStorage.getItem(AUTH_STORAGE_KEY) === active) return true;
      if (localStorage.getItem(AUTH_STORAGE_KEY) === active) return true;
    } catch {}
    return false;
  }

  function unlockApp(remember) {
    const active = getActivePassHash();
    try {
      sessionStorage.setItem(AUTH_STORAGE_KEY, active);
      if (remember) localStorage.setItem(AUTH_STORAGE_KEY, active);
      else localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {}
    const gate = document.getElementById('auth-gate');
    const appEl = document.getElementById('app');
    if (gate) gate.classList.add('hidden');
    if (appEl) appEl.classList.remove('hidden');
    render();
  }

  function lockApp() {
    stopTimer();
    try {
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
      localStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {}
    closeModal();
    const gate = document.getElementById('auth-gate');
    const appEl = document.getElementById('app');
    if (appEl) appEl.classList.add('hidden');
    if (gate) gate.classList.remove('hidden');
    const inp = document.getElementById('auth-input');
    const err = document.getElementById('auth-error');
    if (inp) { inp.value = ''; inp.focus(); }
    if (err) err.classList.add('hidden');
  }

  function openSecurityModal() {
    openModal(`
      <h3 style="margin:0 0 8px;font-size:18px;">🔒 ความปลอดภัยและรหัสผ่าน</h3>
      <p style="margin:0 0 16px;font-size:13.5px;color:var(--text-secondary);">
        คุณสามารถล็อกหน้าจอทันที หรือเปลี่ยนรหัสผ่านสำหรับเครื่องนี้ได้
      </p>
      <div style="display:flex;flex-direction:column;gap:10px;margin-bottom:16px;">
        <button type="button" class="btn btn-primary" id="sec-lock-now">🔒 ล็อกหน้าจอทันที</button>
      </div>
      <div style="border-top:1px solid var(--border);padding-top:14px;">
        <div style="font-weight:700;font-size:13.5px;margin-bottom:10px;">🔑 เปลี่ยนรหัสผ่าน (เฉพาะเบราว์เซอร์เครื่องนี้)</div>
        <div class="field-group" style="margin-bottom:10px;">
          <input type="password" id="sec-old-pass" class="input" placeholder="รหัสผ่านปัจจุบัน" />
        </div>
        <div class="field-group" style="margin-bottom:10px;">
          <input type="password" id="sec-new-pass" class="input" placeholder="รหัสผ่านใหม่ (อย่างน้อย 4 ตัวอักษร)" />
        </div>
        <div id="sec-err" class="auth-error hidden" style="margin-bottom:10px;"></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" class="btn btn-secondary btn-sm" id="sec-cancel">ปิด</button>
          <button type="button" class="btn btn-success btn-sm" id="sec-save-pass">บันทึกรหัสผ่านใหม่</button>
        </div>
      </div>
    `);

    document.getElementById('sec-cancel').onclick = closeModal;
    document.getElementById('sec-lock-now').onclick = lockApp;
    document.getElementById('sec-save-pass').onclick = () => {
      const oldP = document.getElementById('sec-old-pass').value;
      const newP = document.getElementById('sec-new-pass').value;
      const errEl = document.getElementById('sec-err');
      if (sha256(oldP) !== getActivePassHash()) {
        errEl.textContent = 'รหัสผ่านปัจจุบันไม่ถูกต้อง';
        errEl.classList.remove('hidden');
        return;
      }
      if (!newP || newP.length < 4) {
        errEl.textContent = 'รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร';
        errEl.classList.remove('hidden');
        return;
      }
      const newHash = sha256(newP);
      try {
        localStorage.setItem(AUTH_CUSTOM_HASH_KEY, newHash);
        sessionStorage.setItem(AUTH_STORAGE_KEY, newHash);
        if (localStorage.getItem(AUTH_STORAGE_KEY)) {
          localStorage.setItem(AUTH_STORAGE_KEY, newHash);
        }
      } catch {}
      closeModal();
      toast('เปลี่ยนรหัสผ่านเรียบร้อยแล้ว ✓');
    };
  }

  function setupAuthGate() {
    const form = document.getElementById('auth-form');
    const inp = document.getElementById('auth-input');
    const eye = document.getElementById('auth-eye');
    const err = document.getElementById('auth-error');
    const card = document.getElementById('auth-card');
    const rememberChk = document.getElementById('auth-remember-chk');
    const authThemeBtn = document.getElementById('auth-theme-btn');

    if (authThemeBtn) {
      authThemeBtn.onclick = () => {
        applyTheme(state.theme === 'dark' ? 'light' : 'dark');
      };
    }

    if (eye && inp) {
      eye.onclick = () => {
        const isPass = inp.type === 'password';
        inp.type = isPass ? 'text' : 'password';
        eye.textContent = isPass ? '🙈' : '👁️';
      };
    }

    if (form) {
      form.onsubmit = (e) => {
        e.preventDefault();
        const val = inp ? inp.value : '';
        if (sha256(val) === getActivePassHash()) {
          if (err) err.classList.add('hidden');
          unlockApp(rememberChk ? rememberChk.checked : true);
          toast('ปลดล็อกสำเร็จ ยินดีต้อนรับครับ!');
        } else {
          if (err) err.classList.remove('hidden');
          if (card) {
            card.classList.remove('shake');
            void card.offsetWidth;
            card.classList.add('shake');
          }
          if (inp) { inp.value = ''; inp.focus(); }
        }
      };
    }

    if (isUnlocked()) {
      const gate = document.getElementById('auth-gate');
      const appEl = document.getElementById('app');
      if (gate) gate.classList.add('hidden');
      if (appEl) appEl.classList.remove('hidden');
      render();
    } else if (inp) {
      setTimeout(() => inp.focus(), 60);
    }
  }

  // ============================================================================
  // INITIALIZATION & GLOBAL LISTENERS
  // ============================================================================
  function init() {
    const brandSub = document.getElementById('brand-sub');
    if (brandSub) brandSub.textContent = `CMDB & CSDM • ${QUESTIONS.length} ข้อ`;
    applyTheme(state.theme || 'light');

    document.getElementById('btn-theme').onclick = () => {
      applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    };

    const btnLock = document.getElementById('btn-lock');
    if (btnLock) btnLock.onclick = openSecurityModal;

    document.getElementById('btn-home').onclick = () => navigate('dashboard');

    document.querySelectorAll('.nav-pill, .mtab').forEach((btn) => {
      btn.onclick = () => navigate(btn.dataset.view);
    });

    document.getElementById('modal-backdrop').onclick = (e) => {
      if (e.target.id === 'modal-backdrop') closeModal();
    };
    document.getElementById('nav-drawer-backdrop').onclick = (e) => {
      if (e.target.id === 'nav-drawer-backdrop') closeNavDrawer();
    };

    // Keyboard shortcuts during active session (desktop convenience)
    document.addEventListener('keydown', (e) => {
      if (currentView !== 'session' || !session) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) return;
      if (e.key === 'ArrowRight') {
        const nextBtn = document.getElementById('btn-next-q');
        if (nextBtn && !nextBtn.disabled) nextBtn.click();
      } else if (e.key === 'ArrowLeft') {
        const prevBtn = document.getElementById('btn-prev-q');
        if (prevBtn && !prevBtn.disabled) prevBtn.click();
      } else if (e.key.toLowerCase() === 'f') {
        const flagBtn = document.getElementById('btn-flag-q');
        if (flagBtn) flagBtn.click();
      }
    });

    setupAuthGate();
  }

  init();
})();
