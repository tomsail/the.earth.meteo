import * as THREE from 'three';
import { EARTH_RADIUS } from '../components/camera.js';
import {
  fetchPointTimeseriesForLayer,
  getActiveTimeseriesPlan,
  planSignature,
} from './timeseriesService.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86400 * 1000;

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatCoord(lat, lon) {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`;
}

function formatUtcShort(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}Z`;
}

function formatAxisTick(ms, spanMs) {
  const d = new Date(ms);
  if (spanMs > 400 * DAY_MS) return String(d.getUTCFullYear());
  if (spanMs > 45 * DAY_MS) return `${MONTHS[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}`;
  if (spanMs > 5 * DAY_MS) return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} ${pad2(d.getUTCHours())}Z`;
}

function findNearestTimeIndex(timesMs, targetMs) {
  if (!timesMs || !timesMs.length) return -1;
  let lo = 0;
  let hi = timesMs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (timesMs[mid] < targetMs) lo = mid;
    else hi = mid;
  }
  return Math.abs(timesMs[lo] - targetMs) <= Math.abs(timesMs[hi] - targetMs) ? lo : hi;
}

function niceStep(range, targetTicks = 4) {
  const raw = Math.max(range, 1e-4) / targetTicks;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / pow;
  const mult = norm <= 1.2 ? 1 : norm <= 2.5 ? 2 : norm <= 5.5 ? 5 : 10;
  return mult * pow;
}

function computeVisibleWindow(timesMs, activeTimeMs, rangeMode) {
  const tMin = timesMs[0];
  const tMax = timesMs[timesMs.length - 1];
  if (rangeMode === 'full' || !Number.isFinite(activeTimeMs)) {
    return { startMs: tMin, endMs: tMax };
  }
  const anchor = Math.min(tMax, Math.max(tMin, activeTimeMs));
  let halfSpan;
  if (rangeMode === '1y') halfSpan = 182.5 * DAY_MS;
  else if (rangeMode === '30d') halfSpan = 15 * DAY_MS;
  else halfSpan = 7 * DAY_MS; // ±7d

  let startMs = anchor - halfSpan;
  let endMs = anchor + halfSpan;
  if (endMs > tMax) {
    startMs -= endMs - tMax;
    endMs = tMax;
  }
  if (startMs < tMin) {
    endMs += tMin - startMs;
    startMs = tMin;
  }
  return { startMs: Math.max(tMin, startMs), endMs: Math.min(tMax, endMs) };
}

function renderSeriesCanvas(canvas, series, { activeTimeMs, rangeMode, hoverMs }) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 320;
  const cssH = canvas.clientHeight || 110;
  const w = Math.round(cssW * dpr);
  const h = Math.round(cssH * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const padL = 6;
  const padR = 34;
  const padT = 8;
  const padB = 18;
  const plotW = Math.max(10, cssW - padL - padR);
  const plotH = Math.max(10, cssH - padT - padB);

  const { timesMs, values, valuesLow, valuesHigh, layer } = series;
  if (!timesMs.length) return null;

  const { startMs, endMs } = computeVisibleWindow(timesMs, activeTimeMs, rangeMode);
  const spanMs = Math.max(1, endMs - startMs);
  const iStart = Math.max(0, findNearestTimeIndex(timesMs, startMs) - 1);
  const iEnd = Math.min(timesMs.length - 1, findNearestTimeIndex(timesMs, endMs) + 1);

  let minV = Infinity;
  let maxV = -Infinity;
  let sumV = 0;
  let validCount = 0;
  for (let i = iStart; i <= iEnd; i++) {
    const v = values[i];
    if (Number.isFinite(v)) {
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
      sumV += v;
      validCount++;
    }
    if (valuesLow && Number.isFinite(valuesLow[i]) && valuesLow[i] < minV) minV = valuesLow[i];
    if (valuesHigh && Number.isFinite(valuesHigh[i]) && valuesHigh[i] > maxV) maxV = valuesHigh[i];
  }

  if (validCount === 0) {
    ctx.fillStyle = '#8b9aa6';
    ctx.font = '11px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('No ocean data at this point (land / masked)', padL + plotW / 2, padT + plotH / 2 + 4);
    return { validCount: 0, startMs, endMs, padL, plotW };
  }

  const rawSpan = Math.max(maxV - minV, 0.2);
  const yStep = niceStep(rawSpan * 1.15, 3);
  const floorZero = layer.id === 'wave_hm0' || layer.id === 'wind_speed';
  const yMinRaw = Math.floor((minV - rawSpan * 0.08) / yStep) * yStep;
  const yMin = floorZero ? Math.max(0, yMinRaw) : yMinRaw;
  const yMax = Math.ceil((maxV + rawSpan * 0.08) / yStep) * yStep;
  const ySpan = Math.max(1e-4, yMax - yMin);

  const xOf = t => padL + ((t - startMs) / spanMs) * plotW;
  const yOf = v => padT + plotH - ((v - yMin) / ySpan) * plotH;

  // Horizontal grid + right-aligned Y ticks (MyOcean Pro aesthetic)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#8b9aa6';
  ctx.font = '9.5px "SFMono-Regular", Consolas, monospace';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  for (let yv = yMin; yv <= yMax + yStep * 0.01; yv += yStep) {
    const py = Math.round(yOf(yv)) + 0.5;
    if (py < padT - 2 || py > padT + plotH + 2) continue;
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(padL + plotW, py);
    ctx.stroke();
    const lbl = yStep < 1 ? yv.toFixed(1) : String(Math.round(yv));
    ctx.fillText(lbl, padL + plotW + 5, py);
  }

  // Bottom time ticks
  const nXTicks = 4;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#8b9aa6';
  for (let k = 0; k <= nXTicks; k++) {
    const t = startMs + (spanMs * k) / nXTicks;
    const px = xOf(t);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.beginPath();
    ctx.moveTo(Math.round(px) + 0.5, padT);
    ctx.lineTo(Math.round(px) + 0.5, padT + plotH);
    ctx.stroke();

    if (k === 0) ctx.textAlign = 'left';
    else if (k === nXTicks) ctx.textAlign = 'right';
    else ctx.textAlign = 'center';
    ctx.fillText(formatAxisTick(t, spanMs), px, padT + plotH + 4);
  }

  // Optional p10–p90 ensemble spread ribbon (WeatherNext 3 wind forecast)
  if (valuesLow && valuesHigh) {
    ctx.fillStyle = 'rgba(122, 196, 255, 0.17)';
    ctx.beginPath();
    let hasBand = false;
    for (let i = iStart; i <= iEnd; i++) {
      const hi = valuesHigh[i];
      if (!Number.isFinite(hi)) continue;
      const x = xOf(timesMs[i]);
      const y = yOf(hi);
      if (!hasBand) {
        ctx.moveTo(x, y);
        hasBand = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    if (hasBand) {
      for (let i = iEnd; i >= iStart; i--) {
        const lo = valuesLow[i];
        if (!Number.isFinite(lo)) continue;
        ctx.lineTo(xOf(timesMs[i]), yOf(lo));
      }
      ctx.closePath();
      ctx.fill();

      // Subtle dashed p90 upper envelope guide
      ctx.strokeStyle = 'rgba(122, 196, 255, 0.34)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      let upDown = false;
      for (let i = iStart; i <= iEnd; i++) {
        const hi = valuesHigh[i];
        if (!Number.isFinite(hi)) {
          upDown = false;
          continue;
        }
        const x = xOf(timesMs[i]);
        const y = yOf(hi);
        if (!upDown) {
          ctx.moveTo(x, y);
          upDown = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
  }

  // Waveform plot: min-max pixel-bucket envelope preserves every storm peak at 100k+ points
  const nPts = iEnd - iStart + 1;
  const cols = Math.max(1, Math.floor(plotW));

  if (nPts > cols * 2) {
    const bMin = new Float32Array(cols).fill(Infinity);
    const bMax = new Float32Array(cols).fill(-Infinity);
    const bAvg = new Float32Array(cols);
    const bCnt = new Uint32Array(cols);

    for (let i = iStart; i <= iEnd; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      const col = Math.min(cols - 1, Math.max(0, Math.floor(((timesMs[i] - startMs) / spanMs) * cols)));
      if (v < bMin[col]) bMin[col] = v;
      if (v > bMax[col]) bMax[col] = v;
      bAvg[col] += v;
      bCnt[col]++;
    }

    // Subtle area fill under max envelope
    ctx.fillStyle = layer.fillColor;
    ctx.beginPath();
    let started = false;
    let lastX = padL;
    const baseY = padT + plotH;
    for (let c = 0; c < cols; c++) {
      if (!bCnt[c]) continue;
      const x = padL + c + 0.5;
      const y = yOf(bMax[c]);
      if (!started) {
        ctx.moveTo(x, baseY);
        ctx.lineTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
      lastX = x;
    }
    if (started) {
      ctx.lineTo(lastX, baseY);
      ctx.closePath();
      ctx.fill();
    }

    // Crisp vertical min-max envelope bars
    ctx.strokeStyle = layer.color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    let prevX = -1;
    let prevMidY = 0;
    for (let c = 0; c < cols; c++) {
      if (!bCnt[c]) {
        prevX = -1;
        continue;
      }
      const x = padL + c + 0.5;
      const yTop = yOf(bMax[c]);
      const yBot = yOf(bMin[c]);
      const yMid = yOf(bAvg[c] / bCnt[c]);
      if (prevX >= 0) {
        ctx.moveTo(prevX, prevMidY);
        ctx.lineTo(x, yTop);
      }
      ctx.moveTo(x, yTop);
      ctx.lineTo(x, Math.max(yBot, yTop + 0.8));
      prevX = x;
      prevMidY = yMid;
    }
    ctx.stroke();
  } else {
    // Direct line trace when zoomed in
    ctx.fillStyle = layer.fillColor;
    ctx.beginPath();
    let started = false;
    let lastX = padL;
    const baseY = padT + plotH;
    for (let i = iStart; i <= iEnd; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) continue;
      const x = xOf(timesMs[i]);
      const y = yOf(v);
      if (!started) {
        ctx.moveTo(x, baseY);
        ctx.lineTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
      lastX = x;
    }
    if (started) {
      ctx.lineTo(lastX, baseY);
      ctx.closePath();
      ctx.fill();
    }

    ctx.strokeStyle = layer.color;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    let penDown = false;
    for (let i = iStart; i <= iEnd; i++) {
      const v = values[i];
      if (!Number.isFinite(v)) {
        penDown = false;
        continue;
      }
      const x = xOf(timesMs[i]);
      const y = yOf(v);
      if (!penDown) {
        ctx.moveTo(x, y);
        penDown = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  // Active globe timestamp cursor line
  if (Number.isFinite(activeTimeMs) && activeTimeMs >= startMs && activeTimeMs <= endMs) {
    const cx = Math.round(xOf(activeTimeMs)) + 0.5;
    ctx.strokeStyle = '#9ac7e8';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(cx, padT);
    ctx.lineTo(cx, padT + plotH);
    ctx.stroke();

    const ai = findNearestTimeIndex(timesMs, activeTimeMs);
    if (ai >= 0 && Number.isFinite(values[ai])) {
      ctx.fillStyle = '#f2f5f7';
      ctx.beginPath();
      ctx.arc(cx, yOf(values[ai]), 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Interactive hover crosshair
  if (Number.isFinite(hoverMs) && hoverMs >= startMs && hoverMs <= endMs) {
    const hx = Math.round(xOf(hoverMs)) + 0.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.48)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(hx, padT);
    ctx.lineTo(hx, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    const hi = findNearestTimeIndex(timesMs, hoverMs);
    if (hi >= 0 && Number.isFinite(values[hi])) {
      ctx.fillStyle = layer.color;
      ctx.beginPath();
      ctx.arc(hx, yOf(values[hi]), 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Baseline axis rule
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, padT + plotH + 0.5);
  ctx.lineTo(padL + plotW, padT + plotH + 0.5);
  ctx.stroke();

  return {
    validCount,
    min: minV,
    max: maxV,
    mean: sumV / validCount,
    startMs,
    endMs,
    padL,
    plotW,
  };
}

export class PointInspector {
  constructor({ camera, domElement, earth, params, onSeekTime }) {
    this.camera = camera;
    this.domElement = domElement;
    this.earth = earth;
    this.params = params;
    this.onSeekTime = onSeekTime;

    this.raycaster = new THREE.Raycaster();
    this.ndc = new THREE.Vector2();
    this._worldPos = new THREE.Vector3();
    this._worldNormal = new THREE.Vector3();
    this._toCam = new THREE.Vector3();
    this._projected = new THREE.Vector3();

    this.selected = null; // { localDir: THREE.Vector3, lat, lon }
    this.collapsed = false;
    this.rangeMode = '7d';
    this._userSelectedRange = false;
    this.hoverMs = null;
    this.loadedSeries = []; // array of { layer, store, status, series?, error?, panelEls?, layout? }
    this._activePlanSig = '';
    this._fetchSeq = 0;
    this._abortController = null;
    this._userPositioned = false;

    this.svgEl = document.getElementById('ts-leader-svg');
    this.lineEl = document.getElementById('ts-leader-line');
    this.pinGroupEl = document.getElementById('ts-pin-group');
    this.anchorDotEl = document.getElementById('ts-anchor-dot');
    this.pinBadgeBtn = document.getElementById('ts-pin-badge');

    this.popupEl = document.getElementById('ts-popup');
    this.headerEl = document.getElementById('ts-header');
    this.coordsEl = document.getElementById('ts-coords');
    this.collapseBtn = document.getElementById('ts-collapse');
    this.closeBtn = document.getElementById('ts-close');
    this.bodyEl = document.getElementById('ts-body');
    this.sourceEl = document.getElementById('ts-source');
    this.rangeBtns = Array.from(document.querySelectorAll('#ts-ranges button'));

    this._activePointers = new Set();
    this._downInfo = null;
    this._dragState = null;

    this._bindCanvasPick();
    this._bindPopupUi();
  }

  _bindCanvasPick() {
    this.domElement.addEventListener('pointerdown', e => {
      this._activePointers.add(e.pointerId);
      if (this._activePointers.size > 1 || (e.pointerType === 'mouse' && e.button !== 0)) {
        this._downInfo = null;
        return;
      }
      this._downInfo = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        time: performance.now(),
      };
    });

    this.domElement.addEventListener('pointerup', e => {
      this._activePointers.delete(e.pointerId);
      const down = this._downInfo;
      this._downInfo = null;
      if (!down || down.id !== e.pointerId) return;

      const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const elapsed = performance.now() - down.time;
      if (dist > 6 || elapsed > 360) return;

      this._pickAtClientPos(e.clientX, e.clientY);
    });

    const cancel = e => {
      this._activePointers.delete(e.pointerId);
      this._downInfo = null;
    };
    this.domElement.addEventListener('pointercancel', cancel);
  }

  _bindPopupUi() {
    if (this.collapseBtn) {
      this.collapseBtn.addEventListener('click', () => this.setCollapsed(true));
    }
    if (this.closeBtn) {
      this.closeBtn.addEventListener('click', () => this.close());
    }
    if (this.pinBadgeBtn) {
      this.pinBadgeBtn.addEventListener('click', () => this.setCollapsed(false));
    }

    for (const btn of this.rangeBtns) {
      btn.addEventListener('click', () => {
        this._setRangeMode(btn.dataset.range || 'full', { userChosen: true });
        this.hoverMs = null;
        this._redrawAllCharts();
      });
    }

    // Draggable popup header so user can reposition freely while slim leader line tracks the globe point
    if (this.headerEl && this.popupEl) {
      this.headerEl.addEventListener('pointerdown', e => {
        if (e.target.closest('button')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        const rect = this.popupEl.getBoundingClientRect();
        this._dragState = {
          id: e.pointerId,
          offX: e.clientX - rect.left,
          offY: e.clientY - rect.top,
          w: rect.width,
          h: rect.height,
        };
        this.headerEl.setPointerCapture(e.pointerId);
      });

      this.headerEl.addEventListener('pointermove', e => {
        if (!this._dragState || this._dragState.id !== e.pointerId) return;
        const x = Math.min(window.innerWidth - this._dragState.w - 8, Math.max(8, e.clientX - this._dragState.offX));
        const y = Math.min(window.innerHeight - this._dragState.h - 8, Math.max(8, e.clientY - this._dragState.offY));
        this.popupEl.style.left = `${Math.round(x)}px`;
        this.popupEl.style.top = `${Math.round(y)}px`;
        this._userPositioned = true;
        this.updateLeader();
      });

      const endDrag = e => {
        if (!this._dragState || this._dragState.id !== e.pointerId) return;
        if (this.headerEl.hasPointerCapture(e.pointerId)) {
          this.headerEl.releasePointerCapture(e.pointerId);
        }
        this._dragState = null;
      };
      this.headerEl.addEventListener('pointerup', endDrag);
      this.headerEl.addEventListener('pointercancel', endDrag);
    }

    window.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.selected) {
        const about = document.getElementById('about');
        if (about && about.open) return;
        if (!this.collapsed) this.setCollapsed(true);
        else this.close();
      }
    });

    window.addEventListener('resize', () => {
      if (!this.selected) return;
      this._clampPopupInViewport();
      this._redrawAllCharts();
      this.updateLeader();
    });
  }

  _pickAtClientPos(clientX, clientY) {
    const rect = this.domElement.getBoundingClientRect();
    this.ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.ndc, this.camera);
    const hits = this.raycaster.intersectObject(this.earth.sphereMesh, false);
    if (!hits.length) return;

    const localPt = this.earth.sphereMesh.worldToLocal(hits[0].point.clone());
    const localDir = localPt.normalize();
    const lat = THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(localDir.y, -1, 1)));
    const lon = THREE.MathUtils.radToDeg(Math.atan2(-localDir.z, localDir.x));

    this.selectPoint({ localDir, lat, lon, clientX, clientY });
  }

  _defaultRangeModeForCurrentTime() {
    const timeMs = this.earth.activeTimeMs;
    const windMaxMs = this.earth.caps?.windMaxMs;
    const isForecast = Boolean(
      this.earth._windIsForecast ||
        (Number.isFinite(windMaxMs) && Number.isFinite(timeMs) && timeMs > windMaxMs),
    );
    return isForecast ? '7d' : '30d';
  }

  _setRangeMode(mode, { userChosen = false } = {}) {
    this.rangeMode = mode;
    this._userSelectedRange = userChosen;
    for (const b of this.rangeBtns) {
      b.classList.toggle('is-active', (b.dataset.range || 'full') === mode);
    }
  }

  selectPoint({ localDir, lat, lon, clientX = null, clientY = null }) {
    this.selected = { localDir: localDir.clone(), lat, lon };
    this.collapsed = false;
    this.hoverMs = null;
    this._setRangeMode(this._defaultRangeModeForCurrentTime(), { userChosen: false });

    const coordText = formatCoord(lat, lon);
    if (this.coordsEl) this.coordsEl.textContent = coordText;
    if (this.pinBadgeBtn) {
      this.pinBadgeBtn.textContent = coordText;
      this.pinBadgeBtn.hidden = true;
    }
    if (this.popupEl) this.popupEl.hidden = false;
    // SVGElement lacks HTMLElement.hidden setter -> manage attribute explicitly
    if (this.svgEl) this.svgEl.removeAttribute('hidden');

    if (!this._userPositioned || clientX != null) {
      this._placePopupNear(clientX ?? window.innerWidth * 0.5, clientY ?? window.innerHeight * 0.5);
    }

    this.refreshSeries({ force: true });
    this.updateLeader();
  }

  setCollapsed(collapsed) {
    if (!this.selected) return;
    this.collapsed = Boolean(collapsed);
    if (this.popupEl) this.popupEl.hidden = this.collapsed;
    if (this.pinBadgeBtn) this.pinBadgeBtn.hidden = !this.collapsed;
    if (!this.collapsed) {
      this._clampPopupInViewport();
      this._redrawAllCharts();
    }
    this.updateLeader();
  }

  _placePopupNear(px, py) {
    if (!this.popupEl) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const w = Math.min(356, vw - 24);
    this.popupEl.style.width = `${w}px`;

    if (vw <= 760) {
      // Mobile: dock cleanly below top header so slim leader line connects down to the point
      const x = Math.round((vw - w) / 2);
      const y = 76;
      this.popupEl.style.left = `${x}px`;
      this.popupEl.style.top = `${y}px`;
      return;
    }

    // Desktop: open on opposite side of tapped point with clear breathing room for the slim leader line
    const gap = 64;
    const approxH = 396;
    const preferRight = px < vw * 0.52;
    let x = preferRight ? px + gap : px - gap - w;
    // Keep clear of left margin and right dat.GUI / bottom-right zoom rail (290px)
    const minX = 16;
    const maxX = Math.max(minX, vw - w - 290);
    x = Math.min(maxX, Math.max(minX, x));

    const minY = 62;
    const bottomReserve = 108; // clear of #time-bar + #legends-row
    const maxY = Math.max(minY, vh - approxH - bottomReserve);
    const y = Math.min(maxY, Math.max(minY, py - approxH * 0.48));

    this.popupEl.style.left = `${Math.round(x)}px`;
    this.popupEl.style.top = `${Math.round(y)}px`;
  }

  _clampPopupInViewport() {
    if (!this.popupEl || this.popupEl.hidden) return;
    const rect = this.popupEl.getBoundingClientRect();
    const bottomReserve = this._userPositioned ? 8 : 108;
    const x = Math.min(window.innerWidth - rect.width - 8, Math.max(8, rect.left));
    const y = Math.min(Math.max(8, window.innerHeight - rect.height - bottomReserve), Math.max(8, rect.top));
    this.popupEl.style.left = `${Math.round(x)}px`;
    this.popupEl.style.top = `${Math.round(y)}px`;
  }

  onTimelineOrLayerChange() {
    if (!this.selected) return;
    const timeMs = this.earth.activeTimeMs;
    if (!Number.isFinite(timeMs)) return;

    if (!this._userSelectedRange) {
      this._setRangeMode(this._defaultRangeModeForCurrentTime(), { userChosen: false });
    }

    const plan = getActiveTimeseriesPlan(
      this.params,
      this.earth,
      timeMs,
      this.selected.lat,
      this.selected.lon,
    );
    const sig = planSignature(plan);
    if (sig !== this._activePlanSig) {
      this.refreshSeries({ force: true });
    } else {
      this._redrawAllCharts();
    }
  }

  async refreshSeries({ force = false } = {}) {
    if (!this.selected || !this.bodyEl) return;
    const timeMs = this.earth.activeTimeMs;
    if (!Number.isFinite(timeMs)) return;

    const { lat, lon } = this.selected;
    const plan = getActiveTimeseriesPlan(this.params, this.earth, timeMs, lat, lon);
    const sig = planSignature(plan);
    if (!force && sig === this._activePlanSig) {
      this._redrawAllCharts();
      return;
    }

    this._activePlanSig = sig;
    const seq = ++this._fetchSeq;
    if (this._abortController) this._abortController.abort();
    const controller = new AbortController();
    this._abortController = controller;

    this.bodyEl.textContent = '';
    this.loadedSeries = [];

    if (!plan.length) {
      const msg = document.createElement('div');
      msg.className = 'ts-empty';
      msg.textContent = 'Enable Wind or an Ocean layer to inspect time series.';
      this.bodyEl.appendChild(msg);
      return;
    }

    if (this.sourceEl) {
      const hasWn3 = plan.some(p => p.store?.provider === 'weathernext3');
      const hasZarr = plan.some(p => p.store?.provider !== 'weathernext3');
      this.sourceEl.textContent =
        hasWn3 && hasZarr
          ? 'ARCO Zarr · WeatherNext 3'
          : hasWn3
            ? 'WeatherNext 3 (p10–p90)'
            : 'ARCO Zarr';
    }

    for (const item of plan) {
      const pendingStore = item.region
        ? {
            tier: item.region.shortName,
            tierName: `${item.region.name} (${item.region.resolution})`,
            productId: item.region.name,
          }
        : item.store;
      const entry = {
        layer: item.layer,
        store: pendingStore,
        status: 'loading',
        series: null,
        error: null,
        layout: null,
        panelEls: this._createPanelDom(item.layer, pendingStore),
      };
      this.loadedSeries.push(entry);
      this.bodyEl.appendChild(entry.panelEls.root);

      fetchPointTimeseriesForLayer({
        ...item,
        lat,
        lon,
        signal: controller.signal,
      })
        .then(result => {
          if (seq !== this._fetchSeq) return;
          entry.status = 'ready';
          entry.series = result;
          entry.store = result.store;
          entry.panelEls.tierEl.textContent = result.store.tier;
          entry.panelEls.tierEl.title = `${result.store.tierName} (${result.store.productId})`;
          this._renderEntry(entry);
        })
        .catch(err => {
          if (err && err.name === 'AbortError') return;
          if (seq !== this._fetchSeq) return;
          entry.status = 'error';
          entry.error = err?.message || 'Failed to fetch time series';
          entry.panelEls.statusEl.textContent = entry.error;
          entry.panelEls.statusEl.hidden = false;
        });
    }

    if (!this._userPositioned) {
      this._clampPopupInViewport();
      this.updateLeader();
    }
  }

  _createPanelDom(layer, store) {
    const root = document.createElement('div');
    root.className = 'ts-panel';

    const head = document.createElement('div');
    head.className = 'ts-panel-head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ts-panel-title';
    const dot = document.createElement('span');
    dot.className = 'ts-dot';
    dot.style.background = layer.color;
    const nameEl = document.createElement('span');
    nameEl.textContent = layer.label;
    const tierEl = document.createElement('span');
    tierEl.className = 'ts-tier';
    tierEl.textContent = store.tier;
    tierEl.title = `${store.tierName} (${store.productId})`;
    titleWrap.append(dot, nameEl, tierEl);

    const valEl = document.createElement('span');
    valEl.className = 'ts-val';
    valEl.style.color = layer.color;
    valEl.textContent = '…';

    head.append(titleWrap, valEl);

    const canvasWrap = document.createElement('div');
    canvasWrap.className = 'ts-canvas-wrap';
    const canvas = document.createElement('canvas');
    canvas.className = 'ts-canvas';
    const statusEl = document.createElement('div');
    statusEl.className = 'ts-panel-status';
    statusEl.textContent =
      store.provider === 'weathernext3'
        ? 'Fetching WeatherNext 3 forecast…'
        : `Fetching ${store.tierName} Zarr…`;
    canvasWrap.append(canvas, statusEl);

    const statsEl = document.createElement('div');
    statsEl.className = 'ts-stats';

    root.append(head, canvasWrap, statsEl);

    // Hover to scrub timestamp + click to seek globe to any storm peak
    const timeFromEvent = e => {
      const entry = this.loadedSeries.find(x => x.panelEls.canvas === canvas);
      if (!entry || !entry.layout || !entry.series) return null;
      const rect = canvas.getBoundingClientRect();
      const { padL, plotW, startMs, endMs } = entry.layout;
      const frac = Math.min(1, Math.max(0, (e.clientX - rect.left - padL) / plotW));
      return startMs + frac * (endMs - startMs);
    };

    canvas.addEventListener('pointermove', e => {
      const t = timeFromEvent(e);
      if (t == null) return;
      this.hoverMs = t;
      this._redrawAllCharts();
    });

    canvas.addEventListener('pointerleave', () => {
      if (this.hoverMs == null) return;
      this.hoverMs = null;
      this._redrawAllCharts();
    });

    canvas.addEventListener('click', e => {
      const t = timeFromEvent(e);
      if (t == null || !this.onSeekTime) return;
      this.onSeekTime(t);
    });

    return { root, valEl, tierEl, canvas, statusEl, statsEl };
  }

  _renderEntry(entry) {
    if (entry.status !== 'ready' || !entry.series) return;
    const { canvas, valEl, statusEl, statsEl } = entry.panelEls;
    statusEl.hidden = true;

    const activeTimeMs = this.earth.activeTimeMs;
    const layout = renderSeriesCanvas(canvas, entry.series, {
      activeTimeMs,
      rangeMode: this.rangeMode,
      hoverMs: this.hoverMs,
    });
    entry.layout = layout;

    const { timesMs, values, valuesLow, valuesHigh, layer } = entry.series;
    const queryMs = this.hoverMs ?? activeTimeMs;
    const idx = Number.isFinite(queryMs) ? findNearestTimeIndex(timesMs, queryMs) : -1;
    const v = idx >= 0 ? values[idx] : NaN;
    if (Number.isFinite(v)) {
      const prefix = this.hoverMs != null ? `${formatUtcShort(timesMs[idx])} · ` : '';
      const lo = valuesLow && idx >= 0 ? valuesLow[idx] : NaN;
      const hi = valuesHigh && idx >= 0 ? valuesHigh[idx] : NaN;
      const spread =
        Number.isFinite(lo) && Number.isFinite(hi)
          ? ` (${lo.toFixed(1)}–${hi.toFixed(1)})`
          : '';
      valEl.textContent = `${prefix}${v.toFixed(1)} ${layer.units}${spread}`;
    } else {
      valEl.textContent = '—';
    }

    if (layout && layout.validCount > 0) {
      const spanStart = formatUtcShort(layout.startMs).slice(0, 10);
      const spanEnd = formatUtcShort(layout.endMs).slice(0, 10);
      const spreadTag = valuesLow && valuesHigh ? ' · p10–p90' : '';
      statsEl.textContent =
        `x̄ ${layout.mean.toFixed(2)}  ↓ ${layout.min.toFixed(2)}  ↑ ${layout.max.toFixed(2)} ${layer.units}` +
        `${spreadTag}  ·  ${spanStart} → ${spanEnd}`;
    } else {
      statsEl.textContent = 'No ocean data at selected point';
    }
  }

  _redrawAllCharts() {
    for (const entry of this.loadedSeries) {
      if (entry.status === 'ready') this._renderEntry(entry);
    }
  }

  updateLeader() {
    if (!this.selected || !this.svgEl) return;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (this.svgEl.getAttribute('viewBox') !== `0 0 ${vw} ${vh}`) {
      this.svgEl.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
    }

    this._worldPos.copy(this.selected.localDir).multiplyScalar(EARTH_RADIUS);
    this.earth.sphereMesh.localToWorld(this._worldPos);

    this._worldNormal.copy(this._worldPos).normalize();
    this._toCam.copy(this.camera.position).sub(this._worldPos).normalize();
    const frontFacing = this._worldNormal.dot(this._toCam) > 0.02;

    this._projected.copy(this._worldPos).project(this.camera);
    const inFront = frontFacing && this._projected.z <= 1;

    const px = (this._projected.x * 0.5 + 0.5) * vw;
    const py = (-this._projected.y * 0.5 + 0.5) * vh;

    if (!inFront || px < -40 || px > vw + 40 || py < -40 || py > vh + 40) {
      this.lineEl.style.opacity = '0';
      this.pinGroupEl.style.opacity = '0';
      this.anchorDotEl.style.opacity = '0';
      if (this.pinBadgeBtn) this.pinBadgeBtn.style.opacity = '0';
      return;
    }

    const fx = px.toFixed(1);
    const fy = py.toFixed(1);
    this.pinGroupEl.setAttribute('transform', `translate(${fx}, ${fy})`);
    this.pinGroupEl.style.opacity = '1';

    if (this.collapsed || !this.popupEl || this.popupEl.hidden) {
      this.lineEl.style.opacity = '0';
      this.anchorDotEl.style.opacity = '0';
      if (this.pinBadgeBtn) {
        this.pinBadgeBtn.hidden = false;
        this.pinBadgeBtn.style.opacity = '1';
        this.pinBadgeBtn.style.left = `${Math.round(px + 16)}px`;
        this.pinBadgeBtn.style.top = `${Math.round(py)}px`;
      }
      return;
    }

    if (this.pinBadgeBtn) this.pinBadgeBtn.hidden = true;

    const rect = this.popupEl.getBoundingClientRect();
    let ax;
    let ay;
    if (px < rect.left) {
      ax = rect.left;
      ay = Math.min(rect.bottom - 18, Math.max(rect.top + 18, py));
    } else if (px > rect.right) {
      ax = rect.right;
      ay = Math.min(rect.bottom - 18, Math.max(rect.top + 18, py));
    } else if (py < rect.top) {
      ax = Math.min(rect.right - 24, Math.max(rect.left + 24, px));
      ay = rect.top;
    } else if (py > rect.bottom) {
      ax = Math.min(rect.right - 24, Math.max(rect.left + 24, px));
      ay = rect.bottom;
    } else {
      ax = px;
      ay = py;
    }

    this.anchorDotEl.setAttribute('cx', ax.toFixed(1));
    this.anchorDotEl.setAttribute('cy', ay.toFixed(1));

    this.lineEl.setAttribute('x1', fx);
    this.lineEl.setAttribute('y1', fy);
    this.lineEl.setAttribute('x2', ax.toFixed(1));
    this.lineEl.setAttribute('y2', ay.toFixed(1));

    this.lineEl.style.opacity = '1';
    this.anchorDotEl.style.opacity = '1';
  }

  close() {
    this.selected = null;
    this.collapsed = false;
    this._userSelectedRange = false;
    this.hoverMs = null;
    this._activePlanSig = '';
    this._userPositioned = false;
    this._fetchSeq++;
    if (this._abortController) {
      this._abortController.abort();
      this._abortController = null;
    }
    this.loadedSeries = [];
    if (this.popupEl) this.popupEl.hidden = true;
    if (this.svgEl) this.svgEl.setAttribute('hidden', '');
    if (this.pinBadgeBtn) this.pinBadgeBtn.hidden = true;
  }
}
