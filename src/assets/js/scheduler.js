/* Cross + Compass — consultation scheduler.
 *
 * Three steps in either order: "Your information" and "Choose a time" (all open
 * times for the coming weeks on one board), then "Confirm".
 * Talks to GET /api/availability and POST /api/book.
 */
(() => {
  const root = document.querySelector('[data-scheduler]');
  if (!root) return;

  // "/api" (same site), a full URL (API hosted elsewhere), or "demo" (in-browser demo calendar).
  const API = (root.dataset.api || '/api').replace(/\/$/, '');
  const DEMO = API === 'demo';
  const DURATION = Number(root.dataset.duration) || 60;
  const OFFICE = {
    phone: '(231) 373-5245',
    tel: 'tel:2313735245',
    email: 'steve@crosscompasslaw.com',
    address: '2206 Mitchell Park Drive, Unit #10, Petoskey, MI 49770',
  };
  const FALLBACK_TZ = 'America/Detroit';
  const STORAGE_KEY = 'cc-scheduler-v1';
  const LABELS = { details: 'Your information', time: 'Choose a time', review: 'Confirm' };
  const DETAILS_FIRST = ['details', 'time', 'review'];
  const TIME_FIRST = ['time', 'details', 'review'];
  const TOPIC_PARAM = {
    'estate-planning': 'Estate Planning',
    probate: 'Probate & Estate Administration',
    'real-estate': 'Real Estate',
  };
  const MEETING_ICON = { office: 'office', phone: 'phone', video: 'video' };

  const form = root.querySelector('[data-form]');
  const stepperEl = root.querySelector('[data-stepper]');
  const boardEl = root.querySelector('[data-board]');
  const live = root.querySelector('[data-live]');
  const steps = {};
  root.querySelectorAll('[data-step]').forEach((el) => { steps[el.dataset.step] = el; });
  const field = (name) => form.elements[name];

  const state = {
    order: DETAILS_FIRST,
    current: 'details',
    completed: new Set(),
    data: null,
    loading: false,
    loadError: null,
    selected: null,
    tzMode: 'firm',
    visitorTz: (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || null; } catch { return null; } })(),
    submitting: false,
    turnstileToken: null,
    turnstileRendered: false,
  };

  // ---------------------------------------------------------------- helpers
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (id, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${id}"/></svg>`;
  const reduceMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const firmTz = () => state.data?.timeZone || FALLBACK_TZ;
  const displayTz = () => (state.tzMode === 'local' && state.visitorTz ? state.visitorTz : firmTz());

  const fmtCache = new Map();
  function fmt(timeZone, opts) {
    const key = timeZone + JSON.stringify(opts);
    if (!fmtCache.has(key)) fmtCache.set(key, new Intl.DateTimeFormat('en-US', { timeZone, ...opts }));
    return fmtCache.get(key);
  }
  const timeOf = (iso, tz = displayTz()) => fmt(tz, { hour: 'numeric', minute: '2-digit' }).format(new Date(iso));
  const longDay = (iso, tz = displayTz()) => fmt(tz, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(iso));
  const shortDay = (iso, tz = displayTz()) => fmt(tz, { weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(iso));
  const dateOnly = (key, opts) => fmt('UTC', opts).format(new Date(`${key}T12:00:00Z`));
  function tzPart(tz, style, iso = new Date().toISOString()) {
    try { return fmt(tz, { timeZoneName: style }).formatToParts(new Date(iso)).find((p) => p.type === 'timeZoneName')?.value || ''; } catch { return ''; }
  }
  const tzLong = (tz) => tzPart(tz, 'longGeneric') || tzPart(tz, 'long') || tz;
  const tzShort = (tz, iso) => tzPart(tz, 'short', iso);
  function minuteOfDay(iso, tz) {
    const parts = fmt(tz, { hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(iso));
    const h = Number(parts.find((p) => p.type === 'hour').value) % 24;
    const m = Number(parts.find((p) => p.type === 'minute').value);
    return h * 60 + m;
  }
  function dateKeyIn(tz, date = new Date()) {
    const p = Object.fromEntries(fmt(tz, { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  }
  function when(slot, tz = displayTz()) {
    const a = timeOf(slot.start, tz);
    const b = timeOf(slot.end, tz);
    const samePeriod = a.slice(-2) === b.slice(-2);
    const range = samePeriod ? `${a.replace(/\s?[AP]M$/, '')} – ${b}` : `${a} – ${b}`;
    return { day: longDay(slot.start, tz), time: `${range} ${tzShort(tz, slot.start)}`.trim() };
  }
  const announce = (msg) => {
    live.textContent = '';
    window.setTimeout(() => { live.textContent = msg; }, 60);
  };
  const allSlots = () => (state.data?.days || []).flatMap((d) => d.slots);
  const findSlot = (start) => allSlots().find((s) => s.start === start) || null;

  let demoReady = null;
  function apiFetch(path, init) {
    if (!DEMO) return fetch(`${API}${path}`, init);
    demoReady ||= new Promise((resolve, reject) => {
      if (window.ccDemoApi) return resolve();
      window.addEventListener('cc-demo-ready', () => resolve(), { once: true });
      window.setTimeout(() => (window.ccDemoApi ? resolve() : reject(new Error('demo unavailable'))), 10000);
    });
    return demoReady.then(() => window.ccDemoApi(path, init));
  }

  // ------------------------------------------------------------ form values
  const meetingType = () => form.querySelector('input[name="meetingType"]:checked')?.value || 'office';
  function values() {
    return {
      firstName: field('firstName').value.trim(),
      lastName: field('lastName').value.trim(),
      email: field('email').value.trim(),
      phone: field('phone').value.trim(),
      topic: field('topic').value,
      message: field('message').value.trim(),
      meetingType: meetingType(),
    };
  }
  function meetingInfo(type = meetingType(), phone = values().phone) {
    const types = state.data?.meetingTypes || [];
    const label = types.find((m) => m.id === type)?.label
      || form.querySelector(`input[name="meetingType"][value="${type}"] + label strong`)?.textContent
      || 'Consultation';
    const where = type === 'office' ? OFFICE.address
      : type === 'phone' ? (phone ? `We will call you at ${phone}.` : 'We will call the number you provide.')
        : 'A Google Meet link will be included in your calendar invitation.';
    return { label, where, icon: MEETING_ICON[type] || 'calendar', location: type === 'office' ? `Cross + Compass, PLC, ${OFFICE.address}` : type === 'phone' ? `Phone call${phone ? `: ${phone}` : ''}` : 'Video call' };
  }

  // ------------------------------------------------------------- validation
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const PHONE_RE = /^[0-9+().\-\s/x#*]{7,40}$/i;
  function fieldError(name) {
    const v = values();
    switch (name) {
      case 'firstName': return v.firstName ? '' : 'Please enter your first name.';
      case 'lastName': return v.lastName ? '' : 'Please enter your last name.';
      case 'email': return !v.email ? 'Please enter your email address.' : EMAIL_RE.test(v.email) ? '' : 'Please enter a valid email address, like name@example.com.';
      case 'phone':
        if (v.phone && !PHONE_RE.test(v.phone)) return 'Please enter a valid phone number.';
        return !v.phone && v.meetingType === 'phone' ? 'Please enter the number we should call.' : '';
      case 'message': return v.message ? '' : 'Please tell us briefly about your situation.';
      default: return '';
    }
  }
  const CHECKED = ['firstName', 'lastName', 'email', 'phone', 'message'];
  function setFieldError(name, msg) {
    const wrap = root.querySelector(`[data-field="${name}"]`);
    if (!wrap) return;
    wrap.classList.toggle('has-error', Boolean(msg));
    field(name).setAttribute('aria-invalid', msg ? 'true' : 'false');
    if (msg) wrap.querySelector('.field__error span').textContent = msg;
  }
  function validateDetails(show) {
    const errors = Object.fromEntries(CHECKED.map((n) => [n, fieldError(n)]).filter(([, m]) => m));
    if (show) {
      CHECKED.forEach((n) => setFieldError(n, errors[n]));
      const first = CHECKED.find((n) => errors[n]);
      if (first) {
        field(first).focus();
        announce(`Please check ${Object.keys(errors).length === 1 ? 'the highlighted field' : 'the highlighted fields'}.`);
      }
    }
    return Object.keys(errors).length === 0;
  }
  function syncPhoneRequirement() {
    const required = meetingType() === 'phone';
    root.querySelector('[data-phone-opt]').hidden = required;
    root.querySelector('[data-phone-req]').hidden = !required;
    field('phone').required = required;
    if (root.querySelector('[data-field="phone"]').classList.contains('has-error')) setFieldError('phone', fieldError('phone'));
  }

  // ------------------------------------------------------------ persistence
  function persist() {
    try {
      if (state.current === 'done') return;
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        v: values(),
        order: state.order === TIME_FIRST ? 'time' : 'details',
        completed: [...state.completed],
        selected: state.selected,
        tzMode: state.tzMode,
      }));
    } catch { /* storage unavailable */ }
  }
  function restore() {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null'); } catch { saved = null; }
    if (saved?.v) {
      for (const k of ['firstName', 'lastName', 'email', 'phone', 'topic', 'message']) if (saved.v[k]) field(k).value = saved.v[k];
      const radio = form.querySelector(`input[name="meetingType"][value="${CSS.escape(saved.v.meetingType || '')}"]`);
      if (radio) radio.checked = true;
      state.order = saved.order === 'time' ? TIME_FIRST : DETAILS_FIRST;
      if (saved.selected?.start) state.selected = saved.selected;
      if (saved.tzMode === 'local') state.tzMode = 'local';
      if ((saved.completed || []).includes('details') && validateDetails(false)) state.completed.add('details');
      if ((saved.completed || []).includes('time') && state.selected) state.completed.add('time');
    }
    const topic = TOPIC_PARAM[new URLSearchParams(location.search).get('topic')];
    if (topic && !field('topic').value) field('topic').value = topic;
  }
  const clearSaved = () => { try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ } };

  // ------------------------------------------------------------ navigation
  function renderStepper() {
    const done = state.current === 'done';
    stepperEl.innerHTML = state.order.map((name, i) => {
      const current = state.current === name;
      const complete = done || (state.completed.has(name) && !current);
      const cls = ['stepper__item', current && 'is-current', complete && 'is-done'].filter(Boolean).join(' ');
      const inner = `<span class="stepper__num"><span>${i + 1}</span>${icon('check')}</span><span class="stepper__label">${LABELS[name]}</span>`;
      const body = complete && !done
        ? `<button type="button" class="stepper__btn" data-goto="${name}"><span class="sr-only">Edit </span>${inner}<span class="sr-only"> (completed)</span></button>`
        : `<span class="stepper__btn"${current ? ' aria-current="step"' : ''}>${inner}</span>`;
      return `<li class="${cls}">${body}</li>`;
    }).join('');
  }
  function updateButtons() {
    const timeFirst = state.order === TIME_FIRST;
    steps.details.querySelector('[data-action="back"]').hidden = !timeFirst;
    steps.details.querySelectorAll('[data-hide-when-time-first]').forEach((b) => { b.hidden = timeFirst || state.completed.has('time'); });
    steps.time.querySelector('[data-action="back"]').hidden = timeFirst;
  }
  const headerOffset = () => (document.querySelector('.site-header')?.offsetHeight || 80) + 16;
  function scrollToScheduler() {
    const top = root.getBoundingClientRect().top + window.scrollY - headerOffset();
    if (root.getBoundingClientRect().top < headerOffset() - 4) window.scrollTo({ top, behavior: reduceMotion() ? 'auto' : 'smooth' });
  }
  function go(name, { focus = true } = {}) {
    if (name === 'review' && (!state.selected || !validateDetails(false))) name = !state.selected ? 'time' : 'details';
    state.current = name;
    for (const [key, el] of Object.entries(steps)) el.hidden = key !== name;
    renderStepper();
    updateButtons();
    if (name === 'time') renderBoard();
    if (name === 'review') { renderReview(); setupTurnstile(); }
    scrollToScheduler();
    if (focus) steps[name].querySelector('.step__title')?.focus({ preventScroll: true });
    const index = state.order.indexOf(name);
    if (index >= 0) announce(`Step ${index + 1} of 3: ${LABELS[name]}`);
    persist();
  }
  const nextStep = () => state.order.find((s) => s !== 'review' && !state.completed.has(s)) || 'review';
  function next() {
    if (state.current === 'details') {
      if (!validateDetails(true)) return;
      state.completed.add('details');
    } else if (state.current === 'time') {
      if (!state.selected) {
        alertIn('[data-time-alert]', 'info', 'Choose a time to continue.', 'Select any open time on the board above.');
        return;
      }
      state.completed.add('time');
    }
    go(nextStep());
  }
  function back() {
    const i = state.order.indexOf(state.current);
    if (i > 0) go(state.order[i - 1]);
  }
  function timeFirst() {
    if (!state.completed.has('details')) state.order = TIME_FIRST;
    go('time');
  }

  // ---------------------------------------------------------------- alerts
  function alertIn(selector, kind, title, text, actions = '') {
    const el = root.querySelector(selector);
    if (!el) return;
    const ico = kind === 'error' ? 'alert' : kind === 'warn' ? 'alert' : 'info';
    el.innerHTML = `<div class="alert alert--${kind === 'warn' ? 'warn' : kind}" role="${kind === 'error' ? 'alert' : 'status'}">${icon(ico)}<div><strong>${esc(title)}</strong><p>${text}</p>${actions ? `<div class="alert__actions">${actions}</div>` : ''}</div></div>`;
  }
  const clearAlert = (selector) => { const el = root.querySelector(selector); if (el) el.innerHTML = ''; };

  function mailtoHref() {
    const v = values();
    const m = meetingInfo();
    const preferred = state.selected ? (() => { const w = when(state.selected, firmTz()); return `${w.day}, ${w.time}`; })() : '—';
    const body = [
      `Name: ${v.firstName} ${v.lastName}`.trim(),
      `Email: ${v.email || '—'}`,
      `Phone: ${v.phone || '—'}`,
      `How can we help?: ${v.topic || '—'}`,
      `Preferred time: ${preferred}`,
      `Meeting: ${m.label}`,
      '',
      'Tell us briefly about your situation:',
      v.message || '',
    ].join('\n');
    const subject = `Consultation request${v.firstName || v.lastName ? ` — ${v.firstName} ${v.lastName}`.trimEnd() : ''}`;
    return `mailto:${OFFICE.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }
  const contactActions = (retry) => `${retry ? `<button type="button" class="btn btn--sm" data-retry>${icon('refresh')}Try again</button>` : ''}<a class="btn btn--ghost btn--sm" href="${OFFICE.tel}">${icon('phone')}${OFFICE.phone}</a><a class="btn btn--ghost btn--sm" href="#" data-mailto>${icon('mail')}Email your details</a>`;

  // ---------------------------------------------------------- availability
  async function load({ silent = false } = {}) {
    state.loading = true;
    state.loadError = null;
    if (!silent) { renderNextAvailable(); if (state.current === 'time') renderBoard(); }
    try {
      const res = await apiFetch('/availability', { headers: { accept: 'application/json' }, cache: 'no-store' });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body || !Array.isArray(body.days)) throw Object.assign(new Error(body?.error || `HTTP ${res.status}`), { status: res.status });
      state.data = body;
      if (state.selected && !findSlot(state.selected.start)) {
        const lost = state.selected;
        state.selected = null;
        state.completed.delete('time');
        if (state.current !== 'details') {
          const w = when(lost);
          alertIn('[data-time-alert]', 'warn', 'Your earlier selection is no longer open.', `${esc(w.day)} at ${esc(w.time)} was taken. Please choose another time.`);
        }
      }
    } catch (err) {
      state.loadError = err;
    } finally {
      state.loading = false;
      root.querySelector('[data-demo-flag]').hidden = !state.data?.demo;
      renderNextAvailable();
      renderSelection();
      if (state.current === 'review' && !state.selected) go('time', { focus: false });
      else if (state.current === 'time') renderBoard();
      else if (state.current === 'review') renderReview();
      renderStepper();
      updateButtons();
    }
  }

  function renderNextAvailable() {
    const el = root.querySelector('[data-next-available]');
    if (state.loading && !state.data) { el.textContent = 'Checking the calendar…'; return; }
    if (state.loadError && !state.data) { el.textContent = 'Please call or email us'; return; }
    const first = allSlots()[0];
    el.textContent = first ? `${shortDay(first.start)} · ${timeOf(first.start)}` : 'No open times right now';
  }

  function rowLabel(minutes) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    const h12 = h % 12 || 12;
    return m ? `${h12}:${String(m).padStart(2, '0')}` : `${h12} ${h < 12 ? 'AM' : 'PM'}`;
  }
  function timesColumn(rows) {
    return rows.map((r) => (r.gap ? '<span class="gap"></span>' : `<span>${rowLabel(r.m)}</span>`)).join('');
  }

  function renderTools(slots) {
    const tools = root.querySelector('[data-avail-tools]');
    let html = '';
    if (slots.length) {
      html += `<button type="button" class="btn btn--ghost btn--sm" data-pick-next>${icon('clock')}Next available: ${esc(shortDay(slots[0].start))}, ${esc(timeOf(slots[0].start))}</button>`;
    }
    const local = state.visitorTz;
    const firm = firmTz();
    const sample = slots[0]?.start || new Date().toISOString();
    const differs = local && local !== firm && tzShort(local, sample) !== tzShort(firm, sample)
      && timeOf(sample, local) !== timeOf(sample, firm);
    if (differs) {
      html += `<div class="segmented" role="group" aria-label="Show times in">
        <button type="button" data-tz="firm" aria-pressed="${state.tzMode !== 'local'}">${esc(tzLong(firm))} (Petoskey)</button>
        <button type="button" data-tz="local" aria-pressed="${state.tzMode === 'local'}">My time (${esc(tzLong(local))})</button>
      </div>`;
    } else if (state.tzMode === 'local') {
      state.tzMode = 'firm';
    }
    tools.innerHTML = html;
    tools.hidden = !html;
  }

  function renderBoard() {
    const legend = root.querySelector('[data-legend]');
    const summary = root.querySelector('[data-avail-summary]');
    const tools = root.querySelector('[data-avail-tools]');
    if (!state.data) {
      legend.hidden = true;
      tools.hidden = true;
      if (state.loadError) {
        boardEl.innerHTML = '';
        alertIn('[data-time-alert]', 'error', state.loadError.status === 503 ? 'Online scheduling isn’t available right now.' : 'We couldn’t load the calendar just now.', 'You may also email or call us to make an appointment.', contactActions(true));
      } else {
        boardEl.innerHTML = `<div class="loading" role="status"><svg class="compass-spin" viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="46.5" fill="none" stroke="currentColor" stroke-width="3"/><g class="needle" fill="currentColor"><path d="M50 14Q53 32 50 50Q47 32 50 14Z"/><path d="M50 50Q53 68 50 86Q47 68 50 50Z" opacity=".35"/></g></svg><p>Checking the calendar for open times…</p></div>`;
      }
      return;
    }
    if (root.querySelector('[data-time-alert] .alert--error')) clearAlert('[data-time-alert]');

    const tz = displayTz();
    const slots = allSlots();
    renderTools(slots);
    if (!slots.length) {
      boardEl.innerHTML = '';
      legend.hidden = true;
      alertIn('[data-time-alert]', 'info', 'No online times are open in the next few weeks.', 'You may also email or call us to make an appointment.', contactActions(false));
      return;
    }

    // Rows = every start time that is open on at least one day, in the display time zone.
    const minutes = [...new Set(slots.map((s) => minuteOfDay(s.start, tz)))].sort((a, b) => a - b);
    let step = Infinity;
    for (let i = 1; i < minutes.length; i++) step = Math.min(step, minutes[i] - minutes[i - 1]);
    if (!Number.isFinite(step)) step = 30;
    const rows = [];
    minutes.forEach((m, i) => {
      if (i && m - minutes[i - 1] > step) rows.push({ gap: true });
      rows.push({ m });
    });

    const weeks = [];
    for (let i = 0; i < state.data.days.length; i += 7) {
      const week = state.data.days.slice(i, i + 7).filter((d) => d.status !== 'off');
      if (week.length) weeks.push(week);
    }
    const cols = Math.max(...weeks.map((w) => w.length));
    const today = dateKeyIn(firmTz());
    const notes = { full: 'Fully booked', closed: 'Office closed', past: 'Unavailable' };

    let html = `<div class="board" style="--weeks:${weeks.length}"><div class="board__times" aria-hidden="true">${timesColumn(rows)}</div>`;
    for (const week of weeks) {
      const a = week[0].date;
      const b = week[week.length - 1].date;
      const am = dateOnly(a, { month: 'short' });
      const bm = dateOnly(b, { month: 'short' });
      const title = am === bm
        ? `${am} ${dateOnly(a, { day: 'numeric' })} – ${dateOnly(b, { day: 'numeric' })}`
        : `${am} ${dateOnly(a, { day: 'numeric' })} – ${bm} ${dateOnly(b, { day: 'numeric' })}`;
      const open = week.some((d) => d.slots.length);
      html += `<section class="week${open ? '' : ' week--none'}" aria-label="Week of ${esc(dateOnly(a, { month: 'long', day: 'numeric' }))}"><h4 class="week__title">${esc(title)}</h4>${open ? '' : '<p class="week__none">No open times this week.</p>'}<div class="times" aria-hidden="true">${timesColumn(rows)}</div><div class="week__days" style="--cols:${cols}">`;
      for (const day of week) {
        const unavailable = day.status !== 'open';
        const dayName = dateOnly(day.date, { weekday: 'long', month: 'long', day: 'numeric' });
        const byMinute = new Map(day.slots.map((s) => [minuteOfDay(s.start, tz), s]));
        html += `<div class="day${unavailable ? ' is-unavailable' : ''}${day.date === today ? ' is-today' : ''}" role="group" aria-label="${esc(dayName)}${unavailable ? ` — ${notes[day.status] || 'Unavailable'}` : ''}">`;
        html += `<div class="day__head" aria-hidden="true"><span class="day__dow">${esc(dateOnly(day.date, { weekday: 'short' }))}</span><span class="day__num">${esc(dateOnly(day.date, { day: 'numeric' }))}</span></div><div class="slots">`;
        for (const r of rows) {
          if (r.gap) { html += '<span class="gap" aria-hidden="true"></span>'; continue; }
          const slot = byMinute.get(r.m);
          if (!slot) { html += '<span class="empty" aria-hidden="true"></span>'; continue; }
          const label = timeOf(slot.start, tz);
          html += `<button type="button" class="slot" data-start="${esc(slot.start)}" data-end="${esc(slot.end)}" aria-pressed="false" tabindex="-1" aria-label="${esc(`${longDay(slot.start, tz)}, ${label} ${tzShort(tz, slot.start)}`)}">${esc(label.replace(/\s?[AP]M$/, ''))}</button>`;
        }
        html += '</div>';
        if (unavailable) html += `<div class="day__note" aria-hidden="true"><span>${esc(notes[day.status] || 'Unavailable')}</span></div>`;
        html += '</div>';
      }
      html += '</div></section>';
    }
    html += '</div>';
    boardEl.innerHTML = html;
    legend.hidden = false;
    summary.textContent = `${slots.length} open ${slots.length === 1 ? 'time' : 'times'} over the next ${weeks.length} weeks, all in one view. Times are shown in ${tzLong(tz)}; each consultation is ${DURATION} minutes.`;
    applySelection();
  }

  function applySelection() {
    const buttons = [...boardEl.querySelectorAll('.slot')];
    boardEl.querySelectorAll('.day.is-selected').forEach((d) => d.classList.remove('is-selected'));
    let focusTarget = buttons[0] || null;
    for (const b of buttons) {
      const on = Boolean(state.selected && b.dataset.start === state.selected.start);
      b.setAttribute('aria-pressed', String(on));
      if (on) { focusTarget = b; b.closest('.day').classList.add('is-selected'); }
    }
    buttons.forEach((b) => { b.tabIndex = b === focusTarget ? 0 : -1; });
  }

  function renderSelection() {
    const box = root.querySelector('[data-selection]');
    const out = root.querySelector('[data-selection-value]');
    if (state.selected) {
      const w = when(state.selected);
      out.textContent = `${w.day} · ${w.time}`;
      box.classList.add('has-value');
    } else {
      out.textContent = 'No time selected yet';
      box.classList.remove('has-value');
    }
    steps.time.querySelector('[data-needs-slot]').setAttribute('aria-disabled', state.selected ? 'false' : 'true');
  }

  function select(slot, { say = true } = {}) {
    state.selected = { start: slot.start, end: slot.end };
    applySelection();
    renderSelection();
    clearAlert('[data-time-alert]');
    if (say) {
      const w = when(state.selected);
      announce(`Selected ${w.day}, ${w.time}. Choose Continue when you’re ready.`);
    }
    persist();
  }

  // Arrow-key movement around the board (one Tab stop for the whole board).
  boardEl.addEventListener('keydown', (e) => {
    const btn = e.target.closest('.slot');
    if (!btn || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    const days = [...boardEl.querySelectorAll('.day')];
    const day = btn.closest('.day');
    const slotsIn = (d) => [...d.querySelectorAll('.slot')];
    const rowOf = (b) => [...b.parentElement.children].indexOf(b);
    let target = null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const list = slotsIn(day);
      target = list[list.indexOf(btn) + (e.key === 'ArrowDown' ? 1 : -1)] || null;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      for (let i = days.indexOf(day) + dir; i >= 0 && i < days.length; i += dir) {
        const list = slotsIn(days[i]);
        if (list.length) {
          const r = rowOf(btn);
          target = list.reduce((best, b) => (Math.abs(rowOf(b) - r) < Math.abs(rowOf(best) - r) ? b : best));
          break;
        }
      }
    } else {
      const all = boardEl.querySelectorAll('.slot');
      target = e.key === 'Home' ? all[0] : all[all.length - 1];
    }
    if (target) {
      boardEl.querySelectorAll('.slot').forEach((b) => { b.tabIndex = -1; });
      target.tabIndex = 0;
      target.focus();
    }
  });

  boardEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.slot');
    if (btn) select({ start: btn.dataset.start, end: btn.dataset.end });
  });
  boardEl.addEventListener('dblclick', (e) => {
    if (e.target.closest('.slot')) next();
  });

  // ------------------------------------------------------------------ review
  function renderReview() {
    const el = root.querySelector('[data-review]');
    if (!state.selected) return;
    const v = values();
    const tz = displayTz();
    const w = when(state.selected, tz);
    const firm = tz !== firmTz() ? when(state.selected, firmTz()) : null;
    const m = meetingInfo(v.meetingType, v.phone);
    el.innerHTML = `
      <div class="review__card review__card--appt">
        <div class="review__eyebrow"><span>Your consultation</span><button type="button" class="edit-btn" data-goto="time">Change time</button></div>
        <p class="review__date">${esc(w.day)}</p>
        <p class="review__time">${esc(w.time)}${firm ? `<br><small>${esc(firm.time)} in Petoskey</small>` : ''}</p>
        <div class="review__meta">
          <div>${icon('clock')}<span>${DURATION} minutes</span></div>
          <div>${icon(m.icon)}<span><strong>${esc(m.label)}</strong><br>${esc(m.where)}</span></div>
        </div>
      </div>
      <div class="review__card">
        <div class="review__eyebrow"><span>Your information</span><button type="button" class="edit-btn" data-goto="details">Edit</button></div>
        <dl>
          <dt>Name</dt><dd>${esc(`${v.firstName} ${v.lastName}`)}</dd>
          <dt>Email</dt><dd>${esc(v.email)}</dd>
          <dt>Phone</dt><dd>${esc(v.phone || '—')}</dd>
          <dt>How can we help?</dt><dd>${esc(v.topic || '—')}</dd>
          <dt>Your situation</dt><dd class="message">${esc(v.message)}</dd>
        </dl>
      </div>`;
    root.querySelector('[data-review-when]').textContent = `${w.day} · ${w.time}`;
  }

  function setupTurnstile() {
    const key = state.data?.turnstileSiteKey;
    const box = root.querySelector('[data-turnstile]');
    if (!key) { box.hidden = true; return; }
    box.hidden = false;
    if (state.turnstileRendered) return;
    const draw = () => {
      window.turnstile.render(box, {
        sitekey: key,
        theme: 'light',
        callback: (token) => { state.turnstileToken = token; },
        'expired-callback': () => { state.turnstileToken = null; },
      });
      state.turnstileRendered = true;
    };
    if (window.turnstile) draw();
    else {
      const s = document.createElement('script');
      s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
      s.async = true;
      s.onload = draw;
      document.head.appendChild(s);
    }
  }

  function setBusy(busy) {
    const btn = steps.review.querySelector('[data-confirm]');
    btn.disabled = busy;
    btn.innerHTML = busy ? '<span class="spinner" aria-hidden="true"></span><span>Booking…</span>' : `${icon('check')}<span>Confirm consultation</span>`;
  }

  async function submit() {
    if (state.submitting) return;
    if (!validateDetails(false)) { go('details'); validateDetails(true); return; }
    if (!state.selected) { go('time'); return; }
    if (state.data?.turnstileSiteKey && !state.turnstileToken) {
      alertIn('[data-review-alert]', 'info', 'One more step.', 'Please complete the quick verification check below, then confirm.');
      return;
    }
    clearAlert('[data-review-alert]');
    state.submitting = true;
    setBusy(true);
    const payload = { ...values(), start: state.selected.start, website: form.elements.website.value, turnstileToken: state.turnstileToken };
    try {
      const res = await apiFetch('/book', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body.ok) { showDone(body.booking); return; }
      if (res.status === 409) {
        const lost = when(state.selected);
        state.selected = null;
        state.completed.delete('time');
        renderSelection();
        go('time');
        alertIn('[data-time-alert]', 'warn', 'That time was just taken.', `${esc(lost.day)} at ${esc(lost.time)} was booked a moment ago. Please choose another time. Everything else you entered is saved.`);
        load({ silent: true });
        return;
      }
      if (res.status === 400 && body.error === 'invalid' && body.fields) {
        if (body.fields.start) { state.selected = null; state.completed.delete('time'); go('time'); load({ silent: true }); return; }
        go('details');
        validateDetails(true);
        return;
      }
      if (body.error === 'verification_failed') {
        state.turnstileToken = null;
        if (window.turnstile) window.turnstile.reset(root.querySelector('[data-turnstile]'));
        alertIn('[data-review-alert]', 'error', 'The verification check didn’t go through.', 'Please complete it again, then confirm.');
        return;
      }
      if (res.status === 429) {
        alertIn('[data-review-alert]', 'error', 'Too many attempts.', `Please wait a few minutes and try again, or call ${OFFICE.phone}.`, contactActions(false));
        return;
      }
      throw new Error(body.error || `HTTP ${res.status}`);
    } catch {
      alertIn('[data-review-alert]', 'error', 'We couldn’t complete your booking.', 'Please try again in a moment. You may also email or call us to make an appointment.', contactActions(false));
    } finally {
      state.submitting = false;
      setBusy(false);
    }
  }

  // -------------------------------------------------------------------- done
  const icsStamp = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const icsText = (s) => String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
  let lastBooking = null;

  function showDone(b) {
    lastBooking = b;
    state.current = 'done';
    clearSaved();
    const tz = displayTz();
    const w = when(b, tz);
    const firm = tz !== firmTz() ? when(b, firmTz()) : null;
    const v = values();
    const m = meetingInfo(b.meetingType, v.phone);
    const gcal = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent('Consultation with Cross + Compass, PLC')}&dates=${icsStamp(b.start)}/${icsStamp(b.end)}&location=${encodeURIComponent(m.location)}&details=${encodeURIComponent(`Questions or changes: ${OFFICE.phone} · ${OFFICE.email}`)}`;
    const invite = b.demo
      ? 'Preview mode: this booking was not added to a real calendar and no invitation was sent.'
      : b.invitationSent
        ? `A calendar invitation is on its way to <strong>${esc(b.email)}</strong>. Accept it to add the consultation to your calendar.`
        : `We’ll follow up by email at <strong>${esc(b.email)}</strong>.`;
    steps.done.innerHTML = `
      <div class="done">
        <div class="done__icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.3 4.3L19 7.2"/></svg></div>
        <h3 class="step__title" id="step-done-title" tabindex="-1">You’re scheduled.</h3>
        <p class="done__when">${esc(w.day)}<br>${esc(w.time)}</p>
        ${firm ? `<p class="done__alt">${esc(firm.time)} in Petoskey</p>` : ''}
        <div class="done__card">
          <div>${icon(m.icon)}<span><strong>${esc(m.label)}</strong> — ${esc(m.where)}</span></div>
          <div>${icon('mail')}<span>${invite}</span></div>
          ${b.videoLink ? `<div>${icon('video')}<span>Video link: <a class="text-link" href="${esc(b.videoLink)}" target="_blank" rel="noopener">${esc(b.videoLink)}</a></span></div>` : ''}
        </div>
        <div class="done__links">
          ${b.invitationSent ? '' : `<a class="btn btn--ghost btn--sm" href="${gcal}" target="_blank" rel="noopener">${icon('calendar')}Add to Google Calendar</a>`}
          <button type="button" class="btn btn--ghost btn--sm" data-ics>${icon('download')}Download calendar file (.ics)</button>
        </div>
        <p class="done__contact">Need to change something? Call <a class="text-link" href="${OFFICE.tel}">${OFFICE.phone}</a> or email <a class="text-link" href="mailto:${OFFICE.email}">${OFFICE.email}</a>.</p>
      </div>`;
    for (const [key, el] of Object.entries(steps)) el.hidden = key !== 'done';
    renderStepper();
    scrollToScheduler();
    steps.done.querySelector('.step__title').focus({ preventScroll: true });
    announce(`You’re scheduled for ${w.day}, ${w.time}.`);
  }

  function downloadIcs() {
    const b = lastBooking;
    if (!b) return;
    const m = meetingInfo(b.meetingType, values().phone);
    const lines = [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Cross + Compass PLC//Scheduler//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:${(b.id || Date.now()).toString().replace(/[^\w-]/g, '')}@crosscompasslaw.com`,
      `DTSTAMP:${icsStamp(new Date().toISOString())}`,
      `DTSTART:${icsStamp(b.start)}`,
      `DTEND:${icsStamp(b.end)}`,
      `SUMMARY:${icsText('Consultation with Cross + Compass, PLC')}`,
      `LOCATION:${icsText(m.location)}`,
      `DESCRIPTION:${icsText(`${m.label}. Questions or changes: ${OFFICE.phone} · ${OFFICE.email}`)}`,
      'END:VEVENT', 'END:VCALENDAR', '',
    ];
    const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'cross-compass-consultation.ics' });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ------------------------------------------------------------------ events
  root.addEventListener('click', (e) => {
    const t = e.target;
    const goto = t.closest('[data-goto]');
    if (goto) { go(goto.dataset.goto); return; }
    const action = t.closest('[data-action]')?.dataset.action;
    if (action === 'next') return next();
    if (action === 'back') return back();
    if (action === 'time-first') return timeFirst();
    if (t.closest('[data-retry]')) { clearAlert('[data-time-alert]'); load(); return; }
    if (t.closest('[data-mailto]')) { e.preventDefault(); window.location.href = mailtoHref(); return; }
    if (t.closest('[data-ics]')) return downloadIcs();
    if (t.closest('[data-pick-next]')) {
      const first = allSlots()[0];
      if (first) {
        select(first);
        const btn = boardEl.querySelector(`.slot[data-start="${CSS.escape(first.start)}"]`);
        btn?.focus({ preventScroll: true });
        btn?.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
      }
      return;
    }
    const tzBtn = t.closest('[data-tz]');
    if (tzBtn) {
      state.tzMode = tzBtn.dataset.tz === 'local' ? 'local' : 'firm';
      renderBoard();
      renderSelection();
      renderNextAvailable();
      persist();
      root.querySelector(`[data-tz="${state.tzMode}"]`)?.focus();
    }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (state.current === 'review') submit();
    else if (state.current === 'details') next();
  });

  form.addEventListener('input', (e) => {
    const name = e.target.name;
    if (CHECKED.includes(name) && root.querySelector(`[data-field="${name}"]`)?.classList.contains('has-error')) {
      setFieldError(name, fieldError(name));
    }
    if (name === 'meetingType') syncPhoneRequirement();
    if (state.current === 'details' && state.completed.has('details') && !validateDetails(false)) state.completed.delete('details');
    persist();
  });
  form.addEventListener('focusout', (e) => {
    const name = e.target.name;
    if (CHECKED.includes(name) && e.target.value.trim()) setFieldError(name, fieldError(name));
  });
  form.addEventListener('change', (e) => { if (e.target.name === 'meetingType') syncPhoneRequirement(); persist(); });

  // -------------------------------------------------------------------- init
  restore();
  syncPhoneRequirement();
  if (location.hash === '#availability') state.order = state.completed.has('details') ? DETAILS_FIRST : TIME_FIRST;
  const first = location.hash === '#availability' ? 'time' : state.order[0] === 'time' && !state.completed.has('time') ? 'time' : nextStep();
  state.current = first;
  for (const [key, el] of Object.entries(steps)) el.hidden = key !== first;
  renderStepper();
  updateButtons();
  renderSelection();
  if (first === 'review') renderReview();
  if (/^#(availability|schedule)$/.test(location.hash)) {
    requestAnimationFrame(() => {
      const top = root.getBoundingClientRect().top + window.scrollY - headerOffset();
      window.scrollTo({ top, behavior: 'auto' });
    });
  }
  load();
})();
