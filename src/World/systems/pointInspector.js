import * as THREE from 'three';
import { EARTH_RADIUS } from '../components/camera.js';
import { computeSubsolarLatLonMs } from '../components/sun.js';
import { isMobileDevice } from './deviceTier.js';
import {
  fetchPointTimeseriesForLayer,
  fetchWaterLevelModelsForPoint,
  getActiveTimeseriesPlan,
  planSignature,
} from './timeseriesService.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const COMPASS_16 = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
];
const DAY_MS = 86400 * 1000;
const DEG2RAD = Math.PI / 180;
const DESKTOP_MIN_WIDTH = 900;

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function renderDayNightUnderlay(ctx, { lat, lon, startMs, endMs, padL, padT, plotW, plotH }) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  const spanMs = endMs - startMs;
  if (spanMs <= 0 || spanMs > 45 * DAY_MS) return;

  // Fade bands cleanly above 30D so dense daily cycles never alias in 1Y/Full views
  const fade = spanMs <= 32 * DAY_MS ? 1 : Math.max(0, 1 - (spanMs - 32 * DAY_MS) / (13 * DAY_MS));
  if (fade <= 0.02) return;

  const sinLat = Math.sin(lat * DEG2RAD);
  const cosLat = Math.cos(lat * DEG2RAD);
  const x0 = Math.floor(padL);
  const x1 = Math.ceil(padL + plotW);

  ctx.save();
  for (let x = x0; x < x1; x++) {
    const t = startMs + ((x + 0.5 - padL) / plotW) * spanMs;
    const sun = computeSubsolarLatLonMs(t);
    const sinSun = Math.sin(sun.lat * DEG2RAD);
    const cosSun = Math.cos(sun.lat * DEG2RAD);
    const sinAlt = sinLat * sinSun + cosLat * cosSun * Math.cos((lon - sun.lon) * DEG2RAD);

    // Civil twilight (-6 deg -> sinAlt ~ -0.1045) smoothly into full daylight (+3 deg -> +0.052)
    const day = smoothstep(-0.1045, 0.052, sinAlt);

    if (day > 0.02) {
      ctx.fillStyle = `rgba(186, 214, 245, ${(0.085 * day * fade).toFixed(4)})`;
      ctx.fillRect(x, padT, 1, plotH);
    }
    if (day < 0.98) {
      const night = 1 - day;
      ctx.fillStyle = `rgba(1, 3, 7, ${(0.42 * night * fade).toFixed(4)})`;
      ctx.fillRect(x, padT, 1, plotH);
    }
    if (day > 0.5) {
      ctx.fillStyle = `rgba(255, 224, 150, ${(0.3 * (day - 0.5) * 2 * fade).toFixed(4)})`;
      ctx.fillRect(x, padT, 1, 1.5);
    }
  }
  ctx.restore();
}

function isDesktopPanelMode() {
  return !isMobileDevice() && window.innerWidth > DESKTOP_MIN_WIDTH;
}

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

function windFromDeg(u, v) {
  if (!Number.isFinite(u) || !Number.isFinite(v)) return NaN;
  if (Math.hypot(u, v) < 1e-4) return NaN;
  return ((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360;
}

function compassLabel(deg) {
  if (!Number.isFinite(deg)) return '';
  return COMPASS_16[Math.round(deg / 22.5) % 16];
}

function formatSigned(v, digits = 2) {
  if (!Number.isFinite(v)) return '—';
  return `${v >= 0 ? '+' : ''}${v.toFixed(digits)}`;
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

function formatYTick(yv, yStep) {
  if (Math.abs(yv) < 1e-9) return '0';
  if (yStep < 0.1) return yv.toFixed(2);
  if (yStep < 1) return yv.toFixed(1);
  return String(Math.round(yv));
}

function computeWindowFromBounds(tMin, tMax, activeTimeMs, rangeMode) {
  if (rangeMode === 'full' || !Number.isFinite(activeTimeMs)) {
    return { startMs: tMin, endMs: tMax };
  }
  const anchor = Math.min(tMax, Math.max(tMin, activeTimeMs));
  let halfSpan;
  if (rangeMode === '1y') halfSpan = 182.5 * DAY_MS;
  else if (rangeMode === '30d') halfSpan = 15 * DAY_MS;
  else if (rangeMode === '3d') halfSpan = 3 * DAY_MS;
  else if (rangeMode === '1d') halfSpan = 1 * DAY_MS;
  else halfSpan = 7 * DAY_MS;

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

function computeVisibleWindow(timesMs, activeTimeMs, rangeMode) {
  return computeWindowFromBounds(timesMs[0], timesMs[timesMs.length - 1], activeTimeMs, rangeMode);
}

function drawDirectionArrow(
  ctx,
  x,
  y,
  u,
  v,
  { length = 11, highlighted = false, color = 'rgba(232, 245, 255, 0.92)' } = {},
) {
  const mag = Math.hypot(u, v);
  if (!Number.isFinite(mag) || mag < 1e-4) return;
  // Screen space: +x East, -y North -> propagation/downwind TO angle is atan2(-v, u)
  const angle = Math.atan2(-v, u);
  const half = length * 0.5;
  const head = Math.max(3.6, length * 0.38);

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.strokeStyle = 'rgba(5, 8, 12, 0.88)';
  ctx.lineWidth = highlighted ? 4.2 : 3.2;
  ctx.beginPath();
  ctx.moveTo(-half, 0);
  ctx.lineTo(half, 0);
  ctx.moveTo(half - head, -head * 0.62);
  ctx.lineTo(half, 0);
  ctx.lineTo(half - head, head * 0.62);
  ctx.stroke();

  ctx.strokeStyle = highlighted ? '#ffffff' : color;
  ctx.lineWidth = highlighted ? 1.85 : 1.35;
  ctx.beginPath();
  ctx.moveTo(-half, 0);
  ctx.lineTo(half, 0);
  ctx.moveTo(half - head, -head * 0.62);
  ctx.lineTo(half, 0);
  ctx.lineTo(half - head, head * 0.62);
  ctx.stroke();

  ctx.restore();
}

function renderDirectionVectors(
  ctx,
  { timesMs, values, u, v, iStart, iEnd, startMs, spanMs, padT, plotW, plotH, xOf, yOf, scaleRef = 20, color },
) {
  const slotPx = plotW >= 320 ? 26 : 23;
  const nSlots = Math.max(4, Math.floor(plotW / slotPx));
  let ptr = iStart;
  let lastSingleIdx = -1;

  for (let s = 0; s < nSlots; s++) {
    const t0 = startMs + (s / nSlots) * spanMs;
    const t1 = startMs + ((s + 1) / nSlots) * spanMs;
    while (ptr <= iEnd && timesMs[ptr] < t0) ptr++;

    let sumU = 0;
    let sumV = 0;
    let sumVal = 0;
    let sumT = 0;
    let cnt = 0;
    let j = ptr;
    while (j <= iEnd && timesMs[j] <= t1) {
      const ui = u[j];
      const vi = v[j];
      const val = values[j];
      if (Number.isFinite(ui) && Number.isFinite(vi) && Number.isFinite(val)) {
        sumU += ui;
        sumV += vi;
        sumVal += val;
        sumT += timesMs[j];
        cnt++;
      }
      j++;
    }
    ptr = j;

    if (cnt === 0) {
      const midT = 0.5 * (t0 + t1);
      const near = findNearestTimeIndex(timesMs, midT);
      if (
        near >= iStart &&
        near <= iEnd &&
        near !== lastSingleIdx &&
        Math.abs(timesMs[near] - midT) <= (t1 - t0) * 0.6 &&
        Number.isFinite(u[near]) &&
        Number.isFinite(v[near]) &&
        Number.isFinite(values[near])
      ) {
        lastSingleIdx = near;
        sumU = u[near];
        sumV = v[near];
        sumVal = values[near];
        sumT = timesMs[near];
        cnt = 1;
      }
    }
    if (cnt === 0) continue;

    const meanU = sumU / cnt;
    const meanV = sumV / cnt;
    const meanVal = sumVal / cnt;
    if (Math.hypot(meanU, meanV) < 0.02) continue;

    const ax = xOf(sumT / cnt);
    const ay = Math.max(padT + 6, Math.min(padT + plotH - 6, yOf(meanVal)));
    const len = 9.5 + Math.min(1, meanVal / scaleRef) * 3.2;
    drawDirectionArrow(ctx, ax, ay, meanU, meanV, { length: len, color });
  }
}

function renderSeriesCanvas(canvas, series, { activeTimeMs, rangeMode, hoverMs, lat, lon }) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 320;
  const cssH = canvas.clientHeight || 112;
  const w = Math.round(cssW * dpr);
  const h = Math.round(cssH * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }

  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);

  const { timesMs, values, valuesLow, valuesHigh, secondary, u, v, layer } = series;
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
    const val = values[i];
    if (Number.isFinite(val)) {
      if (val < minV) minV = val;
      if (val > maxV) maxV = val;
      sumV += val;
      validCount++;
    }
    if (valuesLow && Number.isFinite(valuesLow[i]) && valuesLow[i] < minV) minV = valuesLow[i];
    if (valuesHigh && Number.isFinite(valuesHigh[i]) && valuesHigh[i] > maxV) maxV = valuesHigh[i];
  }

  let secMin = Infinity;
  let secMax = -Infinity;
  let secSum = 0;
  let secValidCount = 0;
  if (secondary && secondary.values) {
    const sVals = secondary.values;
    for (let i = iStart; i <= iEnd; i++) {
      const sv = sVals[i];
      if (Number.isFinite(sv)) {
        if (sv < secMin) secMin = sv;
        if (sv > secMax) secMax = sv;
        secSum += sv;
        secValidCount++;
      }
    }
  }

  const hasDualAxis = Boolean(secondary && secValidCount > 0);
  const hasDirectionVectors = Boolean(u && v);

  const padL = hasDualAxis ? 34 : 6;
  const padR = 34;
  const padT = hasDualAxis || hasDirectionVectors ? 17 : 8;
  const padB = 18;
  const plotW = Math.max(10, cssW - padL - padR);
  const plotH = Math.max(10, cssH - padT - padB);

  if (validCount === 0) {
    ctx.fillStyle = '#8b9aa6';
    ctx.font = '11px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('No ocean data at this point (land / masked)', padL + plotW / 2, padT + plotH / 2 + 4);
    return { validCount: 0, startMs, endMs, padL, plotW };
  }

  const rawSpan = Math.max(maxV - minV, 0.2);
  const yStep = niceStep(rawSpan * 1.15, plotH >= 120 ? 4 : 3);
  const floorZero = layer.id === 'wave_hm0' || layer.id === 'wind_speed';
  const yMinRaw = Math.floor((minV - rawSpan * 0.08) / yStep) * yStep;
  const yMin = floorZero ? Math.max(0, yMinRaw) : yMinRaw;
  const yMax = Math.ceil((maxV + rawSpan * 0.08) / yStep) * yStep;
  const ySpan = Math.max(1e-4, yMax - yMin);

  const xOf = t => padL + ((t - startMs) / spanMs) * plotW;
  const yOf = val => padT + plotH - ((val - yMin) / ySpan) * plotH;

  renderDayNightUnderlay(ctx, { lat, lon, startMs, endMs, padL, padT, plotW, plotH });

  // Horizontal grid + primary Y ticks
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.lineWidth = 1;
  ctx.font = '9.5px "SFMono-Regular", Consolas, monospace';
  ctx.textBaseline = 'middle';

  for (let yv = yMin; yv <= yMax + yStep * 0.01; yv += yStep) {
    const py = Math.round(yOf(yv)) + 0.5;
    if (py < padT - 2 || py > padT + plotH + 2) continue;
    ctx.beginPath();
    ctx.moveTo(padL, py);
    ctx.lineTo(padL + plotW, py);
    ctx.stroke();

    const lbl = formatYTick(yv, yStep);
    if (hasDualAxis) {
      ctx.fillStyle = '#7fe8a6';
      ctx.textAlign = 'right';
      ctx.fillText(lbl, padL - 5, py);
    } else {
      ctx.fillStyle = '#8b9aa6';
      ctx.textAlign = 'left';
      ctx.fillText(lbl, padL + plotW + 5, py);
    }
  }

  let yOfSec = null;
  if (hasDualAxis) {
    const secRawSpan = Math.max(secMax - secMin, 1.0);
    const secStep = niceStep(secRawSpan * 1.15, plotH >= 120 ? 4 : 3);
    const secYMin = Math.max(0, Math.floor((secMin - secRawSpan * 0.08) / secStep) * secStep);
    const secYMax = Math.ceil((secMax + secRawSpan * 0.08) / secStep) * secStep;
    const secYSpan = Math.max(1e-4, secYMax - secYMin);
    yOfSec = val => padT + plotH - ((val - secYMin) / secYSpan) * plotH;

    // Axis unit tags above left & right scales
    ctx.font = '8.5px "SFMono-Regular", Consolas, monospace';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#7fe8a6';
    ctx.textAlign = 'right';
    ctx.fillText(layer.units, padL - 5, 1);
    ctx.fillStyle = secondary.color;
    ctx.textAlign = 'left';
    ctx.fillText(secondary.units, padL + plotW + 5, 1);

    // Secondary right Y ticks
    ctx.font = '9.5px "SFMono-Regular", Consolas, monospace';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = secondary.color;
    ctx.strokeStyle = secondary.color;
    ctx.textAlign = 'left';
    for (let sv = secYMin; sv <= secYMax + secStep * 0.01; sv += secStep) {
      const py = Math.round(yOfSec(sv)) + 0.5;
      if (py < padT - 2 || py > padT + plotH + 2) continue;
      ctx.save();
      ctx.globalAlpha = 0.45;
      ctx.beginPath();
      ctx.moveTo(padL + plotW, py);
      ctx.lineTo(padL + plotW + 3, py);
      ctx.stroke();
      ctx.restore();
      ctx.fillText(formatYTick(sv, secStep), padL + plotW + 5, py);
    }
  }

  // Bottom time ticks
  const nXTicks = spanMs <= 5 * DAY_MS ? (plotW >= 260 ? 3 : 2) : plotW >= 340 ? 5 : 4;
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#8b9aa6';
  ctx.font = '9.5px "SFMono-Regular", Consolas, monospace';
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

  // Primary curve (min-max pixel-bucket envelope preserves every storm peak at 100k+ points)
  const nPts = iEnd - iStart + 1;
  const cols = Math.max(1, Math.floor(plotW));

  if (nPts > cols * 2) {
    const bMin = new Float32Array(cols).fill(Infinity);
    const bMax = new Float32Array(cols).fill(-Infinity);
    const bAvg = new Float32Array(cols);
    const bCnt = new Uint32Array(cols);

    for (let i = iStart; i <= iEnd; i++) {
      const val = values[i];
      if (!Number.isFinite(val)) continue;
      const col = Math.min(cols - 1, Math.max(0, Math.floor(((timesMs[i] - startMs) / spanMs) * cols)));
      if (val < bMin[col]) bMin[col] = val;
      if (val > bMax[col]) bMax[col] = val;
      bAvg[col] += val;
      bCnt[col]++;
    }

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
    ctx.fillStyle = layer.fillColor;
    ctx.beginPath();
    let started = false;
    let lastX = padL;
    const baseY = padT + plotH;
    for (let i = iStart; i <= iEnd; i++) {
      const val = values[i];
      if (!Number.isFinite(val)) continue;
      const x = xOf(timesMs[i]);
      const y = yOf(val);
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
    ctx.lineWidth = 1.45;
    ctx.beginPath();
    let penDown = false;
    for (let i = iStart; i <= iEnd; i++) {
      const val = values[i];
      if (!Number.isFinite(val)) {
        penDown = false;
        continue;
      }
      const x = xOf(timesMs[i]);
      const y = yOf(val);
      if (!penDown) {
        ctx.moveTo(x, y);
        penDown = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  // Secondary axis curve (peak wave period Tp solid, or mean wave period dashed)
  if (hasDualAxis && yOfSec) {
    const sVals = secondary.values;
    ctx.save();
    ctx.strokeStyle = secondary.color;
    ctx.lineWidth = 1.35;
    if (secondary.dashed) ctx.setLineDash([5, 3]);

    ctx.beginPath();
    if (nPts > cols * 2) {
      const sAvg = new Float32Array(cols);
      const sCnt = new Uint32Array(cols);
      for (let i = iStart; i <= iEnd; i++) {
        const sv = sVals[i];
        if (!Number.isFinite(sv)) continue;
        const col = Math.min(cols - 1, Math.max(0, Math.floor(((timesMs[i] - startMs) / spanMs) * cols)));
        sAvg[col] += sv;
        sCnt[col]++;
      }
      let penDown = false;
      for (let c = 0; c < cols; c++) {
        if (!sCnt[c]) {
          penDown = false;
          continue;
        }
        const x = padL + c + 0.5;
        const y = yOfSec(sAvg[c] / sCnt[c]);
        if (!penDown) {
          ctx.moveTo(x, y);
          penDown = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
    } else {
      let penDown = false;
      for (let i = iStart; i <= iEnd; i++) {
        const sv = sVals[i];
        if (!Number.isFinite(sv)) {
          penDown = false;
          continue;
        }
        const x = xOf(timesMs[i]);
        const y = yOfSec(sv);
        if (!penDown) {
          ctx.moveTo(x, y);
          penDown = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // Direction vector arrows along the primary curve (wind downwind / wave propagation)
  const isWaveDir = layer.id === 'wave_hm0';
  const arrowColor = isWaveDir ? 'rgba(218, 255, 232, 0.92)' : 'rgba(232, 245, 255, 0.92)';
  if (hasDirectionVectors) {
    renderDirectionVectors(ctx, {
      timesMs,
      values,
      u,
      v,
      iStart,
      iEnd,
      startMs,
      spanMs,
      padT,
      plotW,
      plotH,
      xOf,
      yOf,
      scaleRef: isWaveDir ? 6 : 20,
      color: arrowColor,
    });
    ctx.fillStyle = isWaveDir ? 'rgba(127, 232, 166, 0.6)' : 'rgba(154, 199, 232, 0.55)';
    ctx.font = '8.5px "SFMono-Regular", Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('↑N', padL + 3, 1);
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
      const cy = yOf(values[ai]);
      if (hasDirectionVectors && Number.isFinite(u[ai]) && Number.isFinite(v[ai])) {
        const ay = Math.max(padT + 6, Math.min(padT + plotH - 6, cy));
        drawDirectionArrow(ctx, cx, ay, u[ai], v[ai], {
          length: 13.5,
          highlighted: true,
          color: arrowColor,
        });
      } else {
        ctx.fillStyle = '#f2f5f7';
        ctx.beginPath();
        ctx.arc(cx, cy, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (hasDualAxis && yOfSec && ai >= 0 && Number.isFinite(secondary.values[ai])) {
      ctx.fillStyle = secondary.color;
      ctx.strokeStyle = '#05080c';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, yOfSec(secondary.values[ai]), 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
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
      const hy = yOf(values[hi]);
      if (hasDirectionVectors && Number.isFinite(u[hi]) && Number.isFinite(v[hi])) {
        const ay = Math.max(padT + 6, Math.min(padT + plotH - 6, hy));
        drawDirectionArrow(ctx, hx, ay, u[hi], v[hi], {
          length: 14.5,
          highlighted: true,
          color: arrowColor,
        });
      } else {
        ctx.fillStyle = layer.color;
        ctx.beginPath();
        ctx.arc(hx, hy, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (hasDualAxis && yOfSec && hi >= 0 && Number.isFinite(secondary.values[hi])) {
      ctx.fillStyle = secondary.color;
      ctx.strokeStyle = '#05080c';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(hx, yOfSec(secondary.values[hi]), 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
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
    secValidCount,
    secMin,
    secMax,
    secMean: secValidCount > 0 ? secSum / secValidCount : NaN,
    startMs,
    endMs,
    padL,
    plotW,
  };
}

function renderMultiSeriesCanvas(canvas, wlState, { activeTimeMs, rangeMode, hoverMs, lat, lon }) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cssW = canvas.clientWidth || 380;
  const cssH = canvas.clientHeight || 152;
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
  const padR = 38;
  const padT = 10;
  const padB = 18;
  const plotW = Math.max(10, cssW - padL - padR);
  const plotH = Math.max(10, cssH - padT - padB);

  const loaded = wlState.loaded;
  if (!loaded.length) {
    if (wlState.pendingIds.size === 0) {
      ctx.fillStyle = '#8b9aa6';
      ctx.font = '11px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('No ocean data at this point (land / masked)', padL + plotW / 2, padT + plotH / 2 + 4);
    }
    return null;
  }

  const visible = loaded.filter(s => !wlState.hiddenIds.has(s.modelId));
  const spanSource = visible.length ? visible : loaded;

  let tMin = Infinity;
  let tMax = -Infinity;
  for (const s of spanSource) {
    if (!s.timesMs.length) continue;
    if (s.timesMs[0] < tMin) tMin = s.timesMs[0];
    if (s.timesMs[s.timesMs.length - 1] > tMax) tMax = s.timesMs[s.timesMs.length - 1];
  }
  if (!Number.isFinite(tMin) || !Number.isFinite(tMax)) return null;

  const { startMs, endMs } = computeWindowFromBounds(tMin, tMax, activeTimeMs, rangeMode);
  const spanMs = Math.max(1, endMs - startMs);

  // Per-model slice & window mean (for optional datum alignment)
  const prepared = [];
  let minV = Infinity;
  let maxV = -Infinity;

  for (const s of visible) {
    if (!s.timesMs.length) continue;
    const iStart = Math.max(0, findNearestTimeIndex(s.timesMs, startMs) - 1);
    const iEnd = Math.min(s.timesMs.length - 1, findNearestTimeIndex(s.timesMs, endMs) + 1);
    let sum = 0;
    let cnt = 0;
    let sMin = Infinity;
    let sMax = -Infinity;
    for (let i = iStart; i <= iEnd; i++) {
      const val = s.values[i];
      if (!Number.isFinite(val)) continue;
      sum += val;
      cnt++;
      if (val < sMin) sMin = val;
      if (val > sMax) sMax = val;
    }
    if (cnt === 0) continue;
    const mean = sum / cnt;
    const offset = wlState.demean ? mean : 0;
    const adjMin = sMin - offset;
    const adjMax = sMax - offset;
    if (adjMin < minV) minV = adjMin;
    if (adjMax > maxV) maxV = adjMax;
    prepared.push({ series: s, iStart, iEnd, mean, offset, adjMin, adjMax });
  }

  if (!prepared.length) {
    ctx.fillStyle = '#8b9aa6';
    ctx.font = '11px monospace';
    ctx.textAlign = 'center';
    ctx.fillText(
      visible.length ? 'No WL samples in selected window' : 'Click a model pill above to show',
      padL + plotW / 2,
      padT + plotH / 2 + 4,
    );
    return { validCount: 0, startMs, endMs, padL, plotW, offsets: new Map() };
  }

  const rawSpan = Math.max(maxV - minV, 0.2);
  const yStep = niceStep(rawSpan * 1.15, plotH >= 120 ? 4 : 3);
  const yMin = Math.floor((minV - rawSpan * 0.08) / yStep) * yStep;
  const yMax = Math.ceil((maxV + rawSpan * 0.08) / yStep) * yStep;
  const ySpan = Math.max(1e-4, yMax - yMin);

  const xOf = t => padL + ((t - startMs) / spanMs) * plotW;
  const yOf = val => padT + plotH - ((val - yMin) / ySpan) * plotH;

  renderDayNightUnderlay(ctx, { lat, lon, startMs, endMs, padL, padT, plotW, plotH });

  // Horizontal grid + right-aligned Y ticks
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
    ctx.fillText(formatYTick(yv, yStep), padL + plotW + 5, py);
  }

  // Zero datum line
  if (0 >= yMin && 0 <= yMax) {
    const zy = Math.round(yOf(0)) + 0.5;
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(padL, zy);
    ctx.lineTo(padL + plotW, zy);
    ctx.stroke();
    ctx.restore();
  }

  // Bottom time ticks
  const nXTicks = spanMs <= 5 * DAY_MS ? (plotW >= 260 ? 3 : 2) : plotW >= 340 ? 5 : 4;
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

  // Draw coarse/global models first and finest regional models on top
  const cols = Math.max(1, Math.floor(plotW));
  const multi = prepared.length > 1;
  const drawOrder = prepared.slice().reverse();

  for (const item of drawOrder) {
    const { series: s, iStart, iEnd, offset } = item;
    const color = s.color;
    const nPts = iEnd - iStart + 1;

    if (nPts > cols * 2) {
      const bMin = new Float32Array(cols).fill(Infinity);
      const bMax = new Float32Array(cols).fill(-Infinity);
      const bAvg = new Float32Array(cols);
      const bCnt = new Uint32Array(cols);

      for (let i = iStart; i <= iEnd; i++) {
        const raw = s.values[i];
        if (!Number.isFinite(raw)) continue;
        const val = raw - offset;
        const col = Math.min(cols - 1, Math.max(0, Math.floor(((s.timesMs[i] - startMs) / spanMs) * cols)));
        if (val < bMin[col]) bMin[col] = val;
        if (val > bMax[col]) bMax[col] = val;
        bAvg[col] += val;
        bCnt[col]++;
      }

      // Soft min-max tidal range envelope so overlapping models stay readable
      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = multi ? 0.28 : 0.45;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let c = 0; c < cols; c++) {
        if (!bCnt[c]) continue;
        const x = padL + c + 0.5;
        const yTop = yOf(bMax[c]);
        const yBot = yOf(bMin[c]);
        ctx.moveTo(x, yTop);
        ctx.lineTo(x, Math.max(yBot, yTop + 0.8));
      }
      ctx.stroke();

      // Crisp mean curve through the envelope
      ctx.globalAlpha = s.modelId === 'glo' && multi ? 0.88 : 0.98;
      ctx.lineWidth = s.modelId === 'glo' && multi ? 1.25 : 1.5;
      ctx.beginPath();
      let penDown = false;
      for (let c = 0; c < cols; c++) {
        if (!bCnt[c]) {
          penDown = false;
          continue;
        }
        const x = padL + c + 0.5;
        const y = yOf(bAvg[c] / bCnt[c]);
        if (!penDown) {
          ctx.moveTo(x, y);
          penDown = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    } else {
      if (!multi) {
        const baseY = 0 >= yMin && 0 <= yMax ? yOf(0) : padT + plotH;
        ctx.save();
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.12;
        ctx.beginPath();
        let started = false;
        let lastX = padL;
        for (let i = iStart; i <= iEnd; i++) {
          const raw = s.values[i];
          if (!Number.isFinite(raw)) continue;
          const x = xOf(s.timesMs[i]);
          const y = yOf(raw - offset);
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
        ctx.restore();
      }

      ctx.save();
      ctx.strokeStyle = color;
      ctx.globalAlpha = s.modelId === 'glo' && multi ? 0.88 : 0.98;
      ctx.lineWidth = s.modelId === 'glo' && multi ? 1.3 : 1.55;
      ctx.beginPath();
      let penDown = false;
      for (let i = iStart; i <= iEnd; i++) {
        const raw = s.values[i];
        if (!Number.isFinite(raw)) {
          penDown = false;
          continue;
        }
        const x = xOf(s.timesMs[i]);
        const y = yOf(raw - offset);
        if (!penDown) {
          ctx.moveTo(x, y);
          penDown = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  // Active globe timestamp cursor line + dots on each visible model
  if (Number.isFinite(activeTimeMs) && activeTimeMs >= startMs && activeTimeMs <= endMs) {
    const cx = Math.round(xOf(activeTimeMs)) + 0.5;
    ctx.strokeStyle = '#9ac7e8';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(cx, padT);
    ctx.lineTo(cx, padT + plotH);
    ctx.stroke();

    for (const item of drawOrder) {
      const s = item.series;
      if (activeTimeMs < s.timesMs[0] || activeTimeMs > s.timesMs[s.timesMs.length - 1]) continue;
      const ai = findNearestTimeIndex(s.timesMs, activeTimeMs);
      if (ai >= 0 && Number.isFinite(s.values[ai])) {
        ctx.fillStyle = s.color;
        ctx.strokeStyle = '#05080c';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, yOf(s.values[ai] - item.offset), 3, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  // Hover crosshair + dots on each visible model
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

    for (const item of drawOrder) {
      const s = item.series;
      if (hoverMs < s.timesMs[0] || hoverMs > s.timesMs[s.timesMs.length - 1]) continue;
      const hi = findNearestTimeIndex(s.timesMs, hoverMs);
      if (hi >= 0 && Number.isFinite(s.values[hi])) {
        ctx.fillStyle = s.color;
        ctx.strokeStyle = '#05080c';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(hx, yOf(s.values[hi] - item.offset), 3.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  // Baseline axis rule
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padL, padT + plotH + 0.5);
  ctx.lineTo(padL + plotW, padT + plotH + 0.5);
  ctx.stroke();

  const offsets = new Map();
  for (const item of prepared) offsets.set(item.series.modelId, item.offset);

  return {
    validCount: prepared.length,
    min: minV,
    max: maxV,
    startMs,
    endMs,
    padL,
    plotW,
    offsets,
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
    this.isDesktopPanel = isDesktopPanelMode();
    this.rangeMode = '7d';
    this._userSelectedRange = false;
    this.hoverMs = null;
    this.loadedSeries = [];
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

    this._syncDockState();
    this._bindCanvasPick();
    this._bindPopupUi();
  }

  _syncDockState() {
    const desktop = isDesktopPanelMode();
    const changed = desktop !== this.isDesktopPanel;
    this.isDesktopPanel = desktop;
    const dockOpen = desktop && Boolean(this.selected) && !this.collapsed;

    if (this.popupEl) {
      this.popupEl.classList.toggle('ts-desktop-dock', desktop);
      if (desktop) {
        this.popupEl.style.left = '';
        this.popupEl.style.top = '';
        this.popupEl.style.width = '';
        this._userPositioned = false;
      }
    }
    document.body.classList.toggle('ts-desktop-open', dockOpen);
    return changed;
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

    // Draggable header only in floating/mobile popup mode (disabled when docked as desktop left panel)
    if (this.headerEl && this.popupEl) {
      this.headerEl.addEventListener('pointerdown', e => {
        if (this.isDesktopPanel) return;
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
      const modeChanged = this._syncDockState();
      if (!this.selected) return;
      if (!this.isDesktopPanel) {
        if (modeChanged) {
          this._placePopupNear(window.innerWidth * 0.5, window.innerHeight * 0.5);
        } else {
          this._clampPopupInViewport();
        }
      }
      if (modeChanged) {
        this.refreshSeries({ force: true });
      } else {
        this._redrawAllCharts();
      }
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

    this._syncDockState();

    if (!this.isDesktopPanel && (!this._userPositioned || clientX != null)) {
      this._placePopupNear(clientX ?? window.innerWidth * 0.5, clientY ?? window.innerHeight * 0.5);
    }

    this.refreshSeries({ force: true });
    this.updateLeader();
    requestAnimationFrame(() => {
      this._redrawAllCharts();
      this.updateLeader();
    });
  }

  setCollapsed(collapsed) {
    if (!this.selected) return;
    this.collapsed = Boolean(collapsed);
    if (this.popupEl) this.popupEl.hidden = this.collapsed;
    if (this.pinBadgeBtn) this.pinBadgeBtn.hidden = !this.collapsed;
    this._syncDockState();
    if (!this.collapsed) {
      if (!this.isDesktopPanel) this._clampPopupInViewport();
      requestAnimationFrame(() => {
        this._redrawAllCharts();
        this.updateLeader();
      });
    }
    this.updateLeader();
  }

  _placePopupNear(px, py) {
    if (!this.popupEl || this.isDesktopPanel) return;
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

    // Floating fallback (narrow desktop or ?mobile=1 on wide screen)
    const gap = 64;
    const approxH = 396;
    const preferRight = px < vw * 0.52;
    let x = preferRight ? px + gap : px - gap - w;
    const minX = 16;
    const maxX = Math.max(minX, vw - w - 290);
    x = Math.min(maxX, Math.max(minX, x));

    const minY = 62;
    const bottomReserve = 108;
    const maxY = Math.max(minY, vh - approxH - bottomReserve);
    const y = Math.min(maxY, Math.max(minY, py - approxH * 0.48));

    this.popupEl.style.left = `${Math.round(x)}px`;
    this.popupEl.style.top = `${Math.round(y)}px`;
  }

  _clampPopupInViewport() {
    if (!this.popupEl || this.popupEl.hidden || this.isDesktopPanel) return;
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
      { includeWaterLevel: this.isDesktopPanel },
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
    const plan = getActiveTimeseriesPlan(
      this.params,
      this.earth,
      timeMs,
      lat,
      lon,
      { includeWaterLevel: this.isDesktopPanel },
    );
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
      const hasZarr = plan.some(p => p.multiModel || p.store?.provider !== 'weathernext3');
      this.sourceEl.textContent =
        hasWn3 && hasZarr
          ? 'ARCO Zarr · WeatherNext 3'
          : hasWn3
            ? 'WeatherNext 3 (p10–p90)'
            : 'ARCO Zarr';
    }

    for (const item of plan) {
      if (item.multiModel) {
        this._mountWaterLevelPanel(item, { lat, lon, seq, signal: controller.signal });
        continue;
      }

      const pendingStore = item.region
        ? {
            tier: item.region.shortName,
            tierName: `${item.region.name} (${item.region.resolution})`,
            productId: item.region.name,
          }
        : item.store;
      const entry = {
        multiModel: false,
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
          this._syncWaveSecondaryLegend(entry);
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

    if (!this.isDesktopPanel && !this._userPositioned) {
      this._clampPopupInViewport();
      this.updateLeader();
    }
  }

  _mountWaterLevelPanel(item, { lat, lon, seq, signal }) {
    const wlState = {
      models: item.models,
      loaded: [],
      pendingIds: new Set(item.models.map(m => m.id)),
      hiddenIds: new Set(),
      demean: false,
    };

    const panelEls = this._createWaterLevelPanelDom(item.layer, wlState);
    const entry = {
      multiModel: true,
      layer: item.layer,
      status: 'loading',
      wlState,
      layout: null,
      panelEls,
    };
    this.loadedSeries.push(entry);
    this.bodyEl.appendChild(panelEls.root);

    this._renderWaterLevelLegend(entry);

    const priorityIndex = new Map(item.models.map((m, i) => [m.id, i]));

    fetchWaterLevelModelsForPoint({
      models: item.models,
      timeMs: item.timeMs,
      lat,
      lon,
      signal,
      onModelUpdate: ({ model, result }) => {
        if (seq !== this._fetchSeq) return;
        wlState.pendingIds.delete(model.id);
        if (result && result.stats.count > 0) {
          wlState.loaded.push(result);
          wlState.loaded.sort((a, b) => (priorityIndex.get(a.modelId) ?? 99) - (priorityIndex.get(b.modelId) ?? 99));
        }
        entry.status = wlState.loaded.length > 0 || wlState.pendingIds.size === 0 ? 'ready' : 'loading';
        this._renderWaterLevelEntry(entry);
      },
    }).then(() => {
      if (seq !== this._fetchSeq) return;
      wlState.pendingIds.clear();
      entry.status = 'ready';
      this._renderWaterLevelEntry(entry);
    });
  }

  _bindCanvasInteraction(canvas) {
    const timeFromEvent = e => {
      const entry = this.loadedSeries.find(x => x.panelEls.canvas === canvas);
      if (!entry || !entry.layout) return null;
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
    nameEl.textContent =
      layer.id === 'wave_hm0'
        ? 'Waves (Hm0)'
        : layer.id === 'wind_speed' && !this.isDesktopPanel
          ? '10 m Wind'
          : layer.label;
    const secBadgeEl = document.createElement('span');
    secBadgeEl.className = 'ts-sec-badge';
    secBadgeEl.hidden = true;
    const tierEl = document.createElement('span');
    tierEl.className = 'ts-tier';
    tierEl.textContent = store.tier;
    tierEl.title = `${store.tierName} (${store.productId})`;
    titleWrap.append(dot, nameEl, secBadgeEl, tierEl);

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
    this._bindCanvasInteraction(canvas);

    return { root, valEl, tierEl, secBadgeEl, canvas, statusEl, statsEl };
  }

  _createWaterLevelPanelDom(layer, wlState) {
    const root = document.createElement('div');
    root.className = 'ts-panel ts-panel-wl';

    const head = document.createElement('div');
    head.className = 'ts-panel-head';

    const titleWrap = document.createElement('div');
    titleWrap.className = 'ts-panel-title';
    const dot = document.createElement('span');
    dot.className = 'ts-dot';
    dot.style.background = layer.color;
    const nameEl = document.createElement('span');
    nameEl.textContent = layer.label;
    const countBadge = document.createElement('span');
    countBadge.className = 'ts-tier';
    countBadge.textContent =
      wlState.models.length > 1 ? `${wlState.models.length} models` : 'GLO';
    titleWrap.append(dot, nameEl, countBadge);

    const headRight = document.createElement('div');
    headRight.className = 'ts-wl-controls';
    const timeEl = document.createElement('span');
    timeEl.className = 'ts-wl-time';
    const demeanBtn = document.createElement('button');
    demeanBtn.type = 'button';
    demeanBtn.className = 'ts-chip-toggle';
    demeanBtn.textContent = '−x̄';
    demeanBtn.title = 'Toggle datum alignment (subtract each model’s window mean)';
    demeanBtn.addEventListener('click', () => {
      wlState.demean = !wlState.demean;
      demeanBtn.classList.toggle('is-active', wlState.demean);
      const entry = this.loadedSeries.find(e => e.wlState === wlState);
      if (entry) this._renderWaterLevelEntry(entry);
    });
    headRight.append(timeEl, demeanBtn);
    head.append(titleWrap, headRight);

    const legendEl = document.createElement('div');
    legendEl.className = 'ts-wl-legend';

    const canvasWrap = document.createElement('div');
    canvasWrap.className = 'ts-canvas-wrap';
    const canvas = document.createElement('canvas');
    canvas.className = 'ts-canvas';
    const statusEl = document.createElement('div');
    statusEl.className = 'ts-panel-status';
    statusEl.textContent = `Fetching ${wlState.models.map(m => m.shortName).join(' · ')} WL…`;
    canvasWrap.append(canvas, statusEl);

    const statsEl = document.createElement('div');
    statsEl.className = 'ts-stats';

    root.append(head, legendEl, canvasWrap, statsEl);
    this._bindCanvasInteraction(canvas);

    return { root, countBadge, timeEl, demeanBtn, legendEl, canvas, statusEl, statsEl };
  }

  _syncWaveSecondaryLegend(entry) {
    const sec = entry.series?.secondary;
    const badge = entry.panelEls.secBadgeEl;
    if (!badge) return;
    if (!sec) {
      badge.hidden = true;
      return;
    }
    badge.hidden = false;
    badge.textContent = '';
    const line = document.createElement('span');
    line.className = sec.dashed ? 'ts-sec-swatch is-dashed' : 'ts-sec-swatch';
    line.style.borderColor = sec.color;
    const lbl = document.createElement('span');
    lbl.textContent = sec.shortLabel;
    lbl.style.color = sec.color;
    badge.title = sec.isFallback ? `${sec.label} (Tp unavailable)` : sec.label;
    badge.append(line, lbl);
  }

  _renderEntry(entry) {
    if (entry.multiModel) {
      this._renderWaterLevelEntry(entry);
      return;
    }
    if (entry.status !== 'ready' || !entry.series) return;
    const { canvas, valEl, statusEl, statsEl } = entry.panelEls;
    statusEl.hidden = true;

    const activeTimeMs = this.earth.activeTimeMs;
    const layout = renderSeriesCanvas(canvas, entry.series, {
      activeTimeMs,
      rangeMode: this.rangeMode,
      hoverMs: this.hoverMs,
      lat: this.selected?.lat,
      lon: this.selected?.lon,
    });
    entry.layout = layout;

    const { timesMs, values, valuesLow, valuesHigh, secondary, u, v, layer } = entry.series;
    const queryMs = this.hoverMs ?? activeTimeMs;
    const idx = Number.isFinite(queryMs) ? findNearestTimeIndex(timesMs, queryMs) : -1;
    const val = idx >= 0 ? values[idx] : NaN;

    if (Number.isFinite(val)) {
      const prefix = this.hoverMs != null ? `${formatUtcShort(timesMs[idx])} · ` : '';
      if (secondary && idx >= 0 && Number.isFinite(secondary.values[idx])) {
        const sv = secondary.values[idx];
        const deg = u && v ? windFromDeg(u[idx], v[idx]) : NaN;
        const dirText = Number.isFinite(deg)
          ? this.isDesktopPanel
            ? ` ${compassLabel(deg)} ${Math.round(deg)}°`
            : ` ${compassLabel(deg)}`
          : '';
        valEl.textContent = '';
        if (prefix) {
          const pre = document.createElement('span');
          pre.className = 'ts-val-muted';
          pre.textContent = prefix;
          valEl.appendChild(pre);
        }
        const pri = document.createElement('span');
        pri.style.color = layer.color;
        pri.textContent = this.isDesktopPanel
          ? `${val.toFixed(1)} ${layer.units}${dirText}`
          : `${val.toFixed(1)}${layer.units}${dirText}`;
        const sep = document.createElement('span');
        sep.className = 'ts-val-muted';
        sep.textContent = ' · ';
        const secSpan = document.createElement('span');
        secSpan.style.color = secondary.color;
        secSpan.textContent = `${secondary.shortLabel} ${sv.toFixed(1)}${secondary.units}`;
        valEl.append(pri, sep, secSpan);
      } else {
        const lo = valuesLow && idx >= 0 ? valuesLow[idx] : NaN;
        const hi = valuesHigh && idx >= 0 ? valuesHigh[idx] : NaN;
        const spread =
          this.isDesktopPanel && Number.isFinite(lo) && Number.isFinite(hi)
            ? ` (${lo.toFixed(1)}–${hi.toFixed(1)})`
            : '';
        let dirPart = '';
        if (u && v && idx >= 0) {
          const deg = windFromDeg(u[idx], v[idx]);
          if (Number.isFinite(deg)) {
            dirPart = ` · ${compassLabel(deg)} ${Math.round(deg)}°`;
          }
        }
        valEl.textContent = `${prefix}${val.toFixed(1)} ${layer.units}${spread}${dirPart}`;
      }
    } else {
      valEl.textContent = '—';
    }

    if (layout && layout.validCount > 0) {
      const spanStart = formatUtcShort(layout.startMs).slice(0, 10);
      const spanEnd = formatUtcShort(layout.endMs).slice(0, 10);
      if (secondary && layout.secValidCount > 0) {
        statsEl.textContent = this.isDesktopPanel
          ? `Hm0 x̄${layout.mean.toFixed(2)} ↓${layout.min.toFixed(2)} ↑${layout.max.toFixed(2)}m · ${secondary.shortLabel} x̄${layout.secMean.toFixed(1)} ↑${layout.secMax.toFixed(1)}s · ${spanStart}→${spanEnd}`
          : `Hm0 ${layout.min.toFixed(1)}–${layout.max.toFixed(1)}m · ${secondary.shortLabel} ${layout.secMin.toFixed(0)}–${layout.secMax.toFixed(0)}s · ${spanStart.slice(5)}→${spanEnd.slice(5)}`;
      } else {
        const spreadTag = valuesLow && valuesHigh ? ' · p10–p90' : '';
        const dirTag = u && v ? ' · →downwind' : '';
        statsEl.textContent = this.isDesktopPanel
          ? `x̄ ${layout.mean.toFixed(2)} ↓ ${layout.min.toFixed(2)} ↑ ${layout.max.toFixed(2)} ${layer.units}${spreadTag}${dirTag} · ${spanStart}→${spanEnd}`
          : `x̄${layout.mean.toFixed(1)} ↓${layout.min.toFixed(1)} ↑${layout.max.toFixed(1)}${layer.units}${spreadTag} · ${spanStart.slice(5)}→${spanEnd.slice(5)}`;
      }
    } else {
      statsEl.textContent = 'No ocean data at selected point';
    }
  }

  _renderWaterLevelLegend(entry) {
    const { wlState, panelEls, layout } = entry;
    const { legendEl, countBadge, timeEl } = panelEls;
    const loaded = wlState.loaded;
    const multi = loaded.length > 1;
    const queryMs = this.hoverMs ?? this.earth.activeTimeMs;

    if (countBadge) {
      if (wlState.pendingIds.size > 0) {
        countBadge.textContent = `${loaded.length}/${wlState.models.length} loading`;
      } else if (loaded.length > 1) {
        countBadge.textContent = `${loaded.length} models`;
      } else if (loaded.length === 1) {
        countBadge.textContent = `${loaded[0].shortName} ${loaded[0].tier}`;
      } else {
        countBadge.textContent = 'masked';
      }
    }

    if (timeEl) {
      timeEl.textContent = this.hoverMs != null ? formatUtcShort(this.hoverMs) : '';
    }

    legendEl.textContent = '';

    for (const s of loaded) {
      const pill = document.createElement('button');
      pill.type = 'button';
      const isHidden = wlState.hiddenIds.has(s.modelId);
      pill.className = isHidden ? 'ts-wl-pill is-off' : 'ts-wl-pill';
      pill.title = `${s.tierName} (${s.productId} · ${s.varName}) — click to toggle`;

      const swatch = document.createElement('span');
      swatch.className = 'ts-dot';
      swatch.style.background = s.color;

      const label = document.createElement('span');
      label.className = 'ts-wl-name';
      label.textContent = `${s.shortName} ${s.resolution}`;

      const valSpan = document.createElement('span');
      valSpan.className = 'ts-wl-val';
      let v = NaN;
      if (
        Number.isFinite(queryMs) &&
        s.timesMs.length &&
        queryMs >= s.timesMs[0] &&
        queryMs <= s.timesMs[s.timesMs.length - 1]
      ) {
        const idx = findNearestTimeIndex(s.timesMs, queryMs);
        if (idx >= 0 && Number.isFinite(s.values[idx])) {
          const offset = wlState.demean && layout?.offsets?.has(s.modelId)
            ? layout.offsets.get(s.modelId)
            : 0;
          v = s.values[idx] - offset;
        }
      }
      valSpan.textContent = Number.isFinite(v) ? `${formatSigned(v, 2)} m` : '—';
      valSpan.style.color = s.color;

      pill.addEventListener('click', () => {
        if (wlState.hiddenIds.has(s.modelId)) wlState.hiddenIds.delete(s.modelId);
        else wlState.hiddenIds.add(s.modelId);
        this._renderWaterLevelEntry(entry);
      });

      pill.append(swatch, label, valSpan);
      legendEl.appendChild(pill);
    }

    for (const m of wlState.models) {
      if (!wlState.pendingIds.has(m.id)) continue;
      const chip = document.createElement('span');
      chip.className = 'ts-wl-pill is-pending';
      const swatch = document.createElement('span');
      swatch.className = 'ts-dot';
      swatch.style.background = m.color;
      const txt = document.createElement('span');
      txt.textContent = `${m.shortName}…`;
      chip.append(swatch, txt);
      legendEl.appendChild(chip);
    }
  }

  _renderWaterLevelEntry(entry) {
    const { wlState, panelEls } = entry;
    const { canvas, statusEl, statsEl } = panelEls;

    if (wlState.loaded.length === 0 && wlState.pendingIds.size > 0) {
      statusEl.hidden = false;
      this._renderWaterLevelLegend(entry);
      return;
    }

    statusEl.hidden = true;
    const layout = renderMultiSeriesCanvas(canvas, wlState, {
      activeTimeMs: this.earth.activeTimeMs,
      rangeMode: this.rangeMode,
      hoverMs: this.hoverMs,
      lat: this.selected?.lat,
      lon: this.selected?.lon,
    });
    entry.layout = layout;
    this._renderWaterLevelLegend(entry);

    if (layout && layout.validCount > 0) {
      const spanStart = formatUtcShort(layout.startMs).slice(0, 10);
      const spanEnd = formatUtcShort(layout.endMs).slice(0, 10);
      const datumTag = wlState.demean ? 'anomaly (−x̄)' : 'raw SSH / WL';
      const pendingTag = wlState.pendingIds.size > 0 ? ' · loading more…' : '';
      statsEl.textContent =
        `↓ ${formatSigned(layout.min, 2)}  ↑ ${formatSigned(layout.max, 2)} m  ·  ${datumTag}` +
        `  ·  ${spanStart} → ${spanEnd}${pendingTag}`;
    } else if (wlState.pendingIds.size === 0) {
      statsEl.textContent = 'No ocean WL data at selected point';
    }
  }

  _redrawAllCharts() {
    for (const entry of this.loadedSeries) {
      if (entry.multiModel) this._renderWaterLevelEntry(entry);
      else if (entry.status === 'ready') this._renderEntry(entry);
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
    this._syncDockState();
  }
}
