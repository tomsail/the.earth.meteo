import { HOUR_MS, clampTimeMs, resolveDatasetForTime, snapToHourMs } from './cmemsRaster.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatUtcDate(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function formatUtcDateTime(ms) {
  const d = new Date(ms);
  return `${formatUtcDate(ms)} · ${pad2(d.getUTCHours())}:00Z`;
}

function utcDayStartMs(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function isEditableTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.getAttribute && el.getAttribute('role') === 'slider') return true;
  return Boolean(el.isContentEditable);
}

export class TimeControl {
  constructor({ onChange }) {
    this.onChange = onChange;
    this.caps = null;
    this.currentMs = null;
    this.viewYear = 2026;
    this.viewMonth = 0;
    this.isOpen = false;
    this._holdTimer = null;
    this._holdInterval = null;
    this._flashTimers = new WeakMap();

    this.barEl = document.getElementById('time-bar');
    this.prevBtn = document.getElementById('time-prev');
    this.nextBtn = document.getElementById('time-next');
    this.triggerBtn = document.getElementById('time-trigger');
    this.labelEl = document.getElementById('time-label');
    this.tierEl = document.getElementById('time-tier');
    this.latestBtn = document.getElementById('time-latest');

    this.popoverEl = document.getElementById('time-popover');
    this.calPrevBtn = document.getElementById('cal-prev-month');
    this.calNextBtn = document.getElementById('cal-next-month');
    this.calMonthSel = document.getElementById('cal-month');
    this.calYearSel = document.getElementById('cal-year');
    this.calGridEl = document.getElementById('cal-grid');
    this.hourSlider = document.getElementById('cal-hour-slider');
    this.hourValueEl = document.getElementById('cal-hour-value');
    this.calRangeEl = document.getElementById('cal-range');
    this.calLatestBtn = document.getElementById('cal-latest-btn');

    this._bindEvents();
    this._setEnabled(false);
  }

  configure(caps, initialMs) {
    this.caps = caps;
    this.currentMs = clampTimeMs(initialMs, caps);

    const d = new Date(this.currentMs);
    this.viewYear = d.getUTCFullYear();
    this.viewMonth = d.getUTCMonth();

    this._populateSelectors();
    if (this.calRangeEl) {
      this.calRangeEl.textContent = `${formatUtcDate(caps.minMs)} → ${formatUtcDate(caps.maxMs)} UTC`;
    }

    this._setEnabled(true);
    this._renderBar();
    if (this.isOpen) this._renderCalendar();
  }

  setTimeMs(ms, { emit = false, isRapid = false } = {}) {
    if (!this.caps) return;
    const clamped = clampTimeMs(ms, this.caps);
    const changed = clamped !== this.currentMs;
    this.currentMs = clamped;

    const d = new Date(clamped);
    this.viewYear = d.getUTCFullYear();
    this.viewMonth = d.getUTCMonth();

    this._renderBar();
    if (this.isOpen) this._renderCalendar();

    if (emit && changed && this.onChange) {
      this.onChange(clamped, { isRapid });
    }
  }

  stepHours(deltaHours, { isRapid = false } = {}) {
    if (!this.caps || this.currentMs == null) return;
    this.setTimeMs(this.currentMs + deltaHours * HOUR_MS, { emit: true, isRapid });
  }

  setLoading(loading) {
    if (!this.barEl) return;
    this.barEl.dataset.loading = loading ? 'true' : 'false';
  }

  openPopover() {
    if (!this.caps || !this.popoverEl) return;
    const d = new Date(this.currentMs);
    this.viewYear = d.getUTCFullYear();
    this.viewMonth = d.getUTCMonth();
    this.isOpen = true;
    this.popoverEl.hidden = false;
    this.triggerBtn.setAttribute('aria-expanded', 'true');
    this._renderCalendar();
  }

  closePopover({ restoreFocus = false } = {}) {
    if (!this.isOpen || !this.popoverEl) return;
    this.isOpen = false;
    this.popoverEl.hidden = true;
    this.triggerBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus) this.triggerBtn.focus();
  }

  _setEnabled(enabled) {
    if (this.prevBtn) this.prevBtn.disabled = !enabled;
    if (this.nextBtn) this.nextBtn.disabled = !enabled;
    if (this.triggerBtn) this.triggerBtn.disabled = !enabled;
    if (this.latestBtn) this.latestBtn.disabled = !enabled;
  }

  _populateSelectors() {
    if (!this.caps || !this.calMonthSel || !this.calYearSel) return;

    this.calMonthSel.textContent = '';
    MONTHS.forEach((name, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = name;
      this.calMonthSel.appendChild(opt);
    });

    const minYear = new Date(this.caps.minMs).getUTCFullYear();
    const maxYear = new Date(this.caps.maxMs).getUTCFullYear();
    this.calYearSel.textContent = '';
    for (let y = maxYear; y >= minYear; y--) {
      const opt = document.createElement('option');
      opt.value = String(y);
      opt.textContent = String(y);
      this.calYearSel.appendChild(opt);
    }
  }

  _getNowMs() {
    if (!this.caps) return snapToHourMs(Date.now());
    return clampTimeMs(snapToHourMs(Date.now()), this.caps);
  }

  _renderBar() {
    if (!this.caps || this.currentMs == null) return;
    const isForecast = Number.isFinite(this.caps.windMaxMs) && this.currentMs > this.caps.windMaxMs;
    const dataset = resolveDatasetForTime(this.currentMs, this.caps);
    const tierId = isForecast ? 'fc' : dataset.id;
    const tierLabel = isForecast ? 'FC' : dataset.id === 'nrt' ? 'NRT' : 'MY';
    const nowMs = this._getNowMs();
    const isNow = this.currentMs === nowMs;

    if (this.labelEl) this.labelEl.textContent = formatUtcDateTime(this.currentMs);
    if (this.tierEl) {
      this.tierEl.textContent = tierLabel;
      this.tierEl.dataset.tier = tierId;
      this.tierEl.hidden = false;
    }
    if (this.prevBtn) this.prevBtn.disabled = this.currentMs <= this.caps.minMs;
    if (this.nextBtn) this.nextBtn.disabled = this.currentMs >= this.caps.maxMs;
    // Keep Now button always mounted so #time-bar never shifts horizontally
    if (this.latestBtn) {
      this.latestBtn.hidden = false;
      this.latestBtn.disabled = isNow;
    }
    if (this.calLatestBtn) {
      this.calLatestBtn.disabled = isNow;
    }
  }

  _renderCalendar() {
    if (!this.caps || this.currentMs == null || !this.calGridEl) return;

    const minDay = utcDayStartMs(this.caps.minMs);
    const maxDay = utcDayStartMs(this.caps.maxMs);
    const latestDay = utcDayStartMs(this._getNowMs());
    const selectedDay = utcDayStartMs(this.currentMs);
    const minD = new Date(this.caps.minMs);
    const maxD = new Date(this.caps.maxMs);

    const minYm = minD.getUTCFullYear() * 12 + minD.getUTCMonth();
    const maxYm = maxD.getUTCFullYear() * 12 + maxD.getUTCMonth();
    const curYm = this.viewYear * 12 + this.viewMonth;

    this.calMonthSel.value = String(this.viewMonth);
    this.calYearSel.value = String(this.viewYear);
    this.calPrevBtn.disabled = curYm <= minYm;
    this.calNextBtn.disabled = curYm >= maxYm;

    // Disable out-of-range months for the currently selected year
    for (const opt of Array.from(this.calMonthSel.options)) {
      const m = Number(opt.value);
      const ym = this.viewYear * 12 + m;
      opt.disabled = ym < minYm || ym > maxYm;
    }

    const firstOfMonth = new Date(Date.UTC(this.viewYear, this.viewMonth, 1));
    // Monday-first weekday index (0=Mon .. 6=Sun)
    const startOffset = (firstOfMonth.getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(this.viewYear, this.viewMonth + 1, 0)).getUTCDate();

    this.calGridEl.textContent = '';
    const frag = document.createDocumentFragment();

    for (let i = 0; i < startOffset; i++) {
      const spacer = document.createElement('span');
      spacer.className = 'cal-spacer';
      spacer.setAttribute('aria-hidden', 'true');
      frag.appendChild(spacer);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dayMs = Date.UTC(this.viewYear, this.viewMonth, day);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cal-day';
      btn.textContent = String(day);
      btn.dataset.dayMs = String(dayMs);

      const disabled = dayMs < minDay || dayMs > maxDay;
      btn.disabled = disabled;
      if (!disabled) {
        if (dayMs === selectedDay) {
          btn.classList.add('is-selected');
          btn.setAttribute('aria-current', 'date');
        }
        if (dayMs === latestDay) btn.classList.add('is-latest');
      }
      frag.appendChild(btn);
    }

    this.calGridEl.appendChild(frag);
    this._syncHourSlider();
  }

  _syncHourSlider() {
    if (!this.caps || this.currentMs == null || !this.hourSlider) return;
    const selDay = utcDayStartMs(this.currentMs);
    const minDay = utcDayStartMs(this.caps.minMs);
    const maxDay = utcDayStartMs(this.caps.maxMs);

    const minH = selDay === minDay ? new Date(this.caps.minMs).getUTCHours() : 0;
    const maxH = selDay === maxDay ? new Date(this.caps.maxMs).getUTCHours() : 23;
    const curH = new Date(this.currentMs).getUTCHours();

    this.hourSlider.min = String(minH);
    this.hourSlider.max = String(maxH);
    this.hourSlider.value = String(curH);
    this.hourSlider.disabled = minH >= maxH;
    if (this.hourValueEl) this.hourValueEl.textContent = `${pad2(curH)}:00Z`;
  }

  _shiftViewMonth(delta) {
    if (!this.caps) return;
    const minD = new Date(this.caps.minMs);
    const maxD = new Date(this.caps.maxMs);
    const minYm = minD.getUTCFullYear() * 12 + minD.getUTCMonth();
    const maxYm = maxD.getUTCFullYear() * 12 + maxD.getUTCMonth();
    const nextYm = Math.min(maxYm, Math.max(minYm, this.viewYear * 12 + this.viewMonth + delta));
    this.viewYear = Math.floor(nextYm / 12);
    this.viewMonth = nextYm % 12;
    this._renderCalendar();
  }

  _flashButton(btn) {
    if (!btn) return;
    btn.classList.add('is-active');
    const prev = this._flashTimers.get(btn);
    if (prev) clearTimeout(prev);
    this._flashTimers.set(
      btn,
      setTimeout(() => btn.classList.remove('is-active'), 140),
    );
  }

  _stopHold() {
    if (this._holdTimer) {
      clearTimeout(this._holdTimer);
      this._holdTimer = null;
    }
    if (this._holdInterval) {
      clearInterval(this._holdInterval);
      this._holdInterval = null;
    }
  }

  _bindStepButton(btn, deltaHours) {
    if (!btn) return;

    btn.addEventListener('pointerdown', e => {
      if (btn.disabled) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      this._stopHold();
      this._flashButton(btn);
      this.stepHours(deltaHours, { isRapid: false });

      this._holdTimer = setTimeout(() => {
        this._holdInterval = setInterval(() => {
          if (btn.disabled) {
            this._stopHold();
            return;
          }
          this._flashButton(btn);
          this.stepHours(deltaHours, { isRapid: true });
        }, 140);
      }, 380);
    });

    const endHold = () => this._stopHold();
    btn.addEventListener('pointerup', endHold);
    btn.addEventListener('pointercancel', endHold);
    btn.addEventListener('pointerleave', endHold);

    // Keyboard activation when arrow button itself has focus
    btn.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this._flashButton(btn);
        this.stepHours(deltaHours, { isRapid: e.repeat });
      }
    });
  }

  _bindEvents() {
    this._bindStepButton(this.prevBtn, -1);
    this._bindStepButton(this.nextBtn, +1);

    if (this.triggerBtn) {
      this.triggerBtn.addEventListener('click', () => {
        if (this.isOpen) this.closePopover();
        else this.openPopover();
      });
    }

    const jumpNow = () => {
      if (!this.caps) return;
      this.setTimeMs(this._getNowMs(), { emit: true });
    };
    if (this.latestBtn) this.latestBtn.addEventListener('click', jumpNow);
    if (this.calLatestBtn) this.calLatestBtn.addEventListener('click', jumpNow);

    if (this.calPrevBtn) {
      this.calPrevBtn.addEventListener('click', () => this._shiftViewMonth(-1));
    }
    if (this.calNextBtn) {
      this.calNextBtn.addEventListener('click', () => this._shiftViewMonth(1));
    }
    if (this.calMonthSel) {
      this.calMonthSel.addEventListener('change', () => {
        this.viewMonth = Number(this.calMonthSel.value);
        this._renderCalendar();
      });
    }
    if (this.calYearSel) {
      this.calYearSel.addEventListener('change', () => {
        this.viewYear = Number(this.calYearSel.value);
        const minD = new Date(this.caps.minMs);
        const maxD = new Date(this.caps.maxMs);
        const minYm = minD.getUTCFullYear() * 12 + minD.getUTCMonth();
        const maxYm = maxD.getUTCFullYear() * 12 + maxD.getUTCMonth();
        const curYm = Math.min(maxYm, Math.max(minYm, this.viewYear * 12 + this.viewMonth));
        this.viewYear = Math.floor(curYm / 12);
        this.viewMonth = curYm % 12;
        this._renderCalendar();
      });
    }

    if (this.calGridEl) {
      this.calGridEl.addEventListener('click', e => {
        const btn = e.target.closest('button.cal-day');
        if (!btn || btn.disabled || !this.caps) return;
        const dayMs = Number(btn.dataset.dayMs);
        const curHour = new Date(this.currentMs).getUTCHours();
        this.setTimeMs(dayMs + curHour * HOUR_MS, { emit: true });
      });
    }

    if (this.hourSlider) {
      this.hourSlider.addEventListener('input', () => {
        if (!this.caps || this.currentMs == null) return;
        const hour = Number(this.hourSlider.value);
        const dayMs = utcDayStartMs(this.currentMs);
        this.setTimeMs(dayMs + hour * HOUR_MS, { emit: true, isRapid: true });
      });
    }

    // Close calendar popover when clicking/tapping outside the bar & popover
    document.addEventListener('pointerdown', e => {
      if (!this.isOpen) return;
      if (this.popoverEl?.contains(e.target) || this.barEl?.contains(e.target)) return;
      this.closePopover();
    });

    // Global keyboard shortcuts: Left/Right = ±1h (Shift = ±1d), End = latest, Esc = close calendar
    window.addEventListener('keydown', e => {
      if (!this.caps) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const aboutDialog = document.getElementById('about');
      if (aboutDialog && aboutDialog.open) return;

      if (e.key === 'Escape' && this.isOpen) {
        e.preventDefault();
        this.closePopover({ restoreFocus: true });
        return;
      }

      if (isEditableTarget(document.activeElement)) return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this._flashButton(this.prevBtn);
        this.stepHours(e.shiftKey ? -24 : -1, { isRapid: e.repeat });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this._flashButton(this.nextBtn);
        this.stepHours(e.shiftKey ? 24 : 1, { isRapid: e.repeat });
      } else if (e.key === 'End') {
        e.preventDefault();
        this.setTimeMs(this._getNowMs(), { emit: true });
      }
    });
  }
}
