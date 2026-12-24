import {
  EARTH_RADIUS,
  clampCameraDistance,
  distanceToZoomProgress,
  zoomProgressToDistance,
} from '../components/camera.js';
import { zoomForCamera } from './tiles/coordinates.js';
import { TILE_SOURCES } from './tiles/config.js';
import { isMobileDevice } from './deviceTier.js';

const STEP_PROGRESS = 1 / 13; // ~1 map zoom level (2x altitude change) per click
const HOLD_RATE_PER_SEC = 0.38; // smooth continuous zoom speed while holding + / -
const GLIDE_DURATION_MS = 170;

function isEditableTarget(el) {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(el.isContentEditable);
}

function formatAltitudeKm(dist) {
  const km = Math.max(0, (dist - EARTH_RADIUS) * 25);
  if (km >= 1000) return `${Math.round(km / 100) / 10}k km`;
  if (km >= 100) return `${Math.round(km)} km`;
  return `${km.toFixed(1)} km`;
}

export class ZoomControl {
  constructor({ camera, orbitControls, globe, onUserInteract = null }) {
    this.camera = camera;
    this.orbitControls = orbitControls;
    this.globe = globe;
    this.onUserInteract = onUserInteract;
    this.mobile = isMobileDevice();

    this.rootEl = document.getElementById('zoom-control');
    this.inBtn = document.getElementById('zoom-in');
    this.outBtn = document.getElementById('zoom-out');
    this.trackEl = document.getElementById('zoom-track');
    this.fillEl = document.getElementById('zoom-fill');
    this.thumbEl = document.getElementById('zoom-thumb');
    this.readoutEl = document.getElementById('zoom-readout');

    this._lastProgress = -1;
    this._lastZoomLevel = -1;
    this._dragging = false;
    this._glide = null;
    this._holdDir = 0;
    this._holdTimer = null;
    this._lastFrameMs = 0;
    this._flashTimers = new WeakMap();

    this._bindEvents();
    this.sync(true);
  }

  _currentDistance() {
    return this.camera.position.distanceTo(this.orbitControls.target);
  }

  _currentProgress() {
    return distanceToZoomProgress(this._currentDistance());
  }

  _applyProgress(progress) {
    const clamped = Math.min(1, Math.max(0, progress));
    const targetDist = clampCameraDistance(zoomProgressToDistance(clamped));
    const offset = this.camera.position.clone().sub(this.orbitControls.target);
    if (offset.lengthSq() < 1e-8) offset.set(0, 0, 1);
    offset.setLength(targetDist);
    this.camera.position.copy(this.orbitControls.target).add(offset);
    if (this.onUserInteract) this.onUserInteract();
    this.orbitControls.tick();
    this.sync();
  }

  _startGlide(deltaProgress) {
    const startP = this._glide ? this._glide.targetP : this._currentProgress();
    const targetP = Math.min(1, Math.max(0, startP + deltaProgress));
    this._glide = {
      fromP: this._currentProgress(),
      targetP,
      startMs: performance.now(),
    };
  }

  cancelAnimation() {
    this._glide = null;
    this._stopHold();
  }

  _stopHold() {
    this._holdDir = 0;
    if (this._holdTimer) {
      clearTimeout(this._holdTimer);
      this._holdTimer = null;
    }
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

  _progressFromPointerEvent(e) {
    const rect = this.trackEl.getBoundingClientRect();
    if (rect.height <= 0) return this._currentProgress();
    // Top of track = 1 (max zoom), bottom of track = 0 (farthest out)
    return Math.min(1, Math.max(0, (rect.bottom - e.clientY) / rect.height));
  }

  _bindStepButton(btn, dir) {
    if (!btn) return;

    btn.addEventListener('pointerdown', e => {
      if (btn.disabled) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      this._stopHold();
      this._flashButton(btn);
      this._startGlide(dir * STEP_PROGRESS);

      this._holdTimer = setTimeout(() => {
        this._glide = null;
        this._holdDir = dir;
        this._lastFrameMs = performance.now();
      }, 280);
    });

    const endHold = () => this._stopHold();
    btn.addEventListener('pointerup', endHold);
    btn.addEventListener('pointercancel', endHold);
    btn.addEventListener('pointerleave', endHold);

    btn.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this._flashButton(btn);
        this._startGlide(dir * STEP_PROGRESS);
      }
    });
  }

  _bindEvents() {
    this._bindStepButton(this.inBtn, +1);
    this._bindStepButton(this.outBtn, -1);

    // Stop button/keyboard glide if user starts manually orbiting/zooming the globe
    this.orbitControls.addEventListener('start', () => {
      this._glide = null;
      this._stopHold();
    });

    if (this.trackEl) {
      this.trackEl.addEventListener('pointerdown', e => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        this.cancelAnimation();
        this._dragging = true;
        this.trackEl.classList.add('is-dragging');
        this.trackEl.setPointerCapture(e.pointerId);
        this._applyProgress(this._progressFromPointerEvent(e));
      });

      this.trackEl.addEventListener('pointermove', e => {
        if (!this._dragging) return;
        e.preventDefault();
        this._applyProgress(this._progressFromPointerEvent(e));
      });

      const stopDrag = e => {
        if (!this._dragging) return;
        this._dragging = false;
        this.trackEl.classList.remove('is-dragging');
        if (this.trackEl.hasPointerCapture(e.pointerId)) {
          this.trackEl.releasePointerCapture(e.pointerId);
        }
      };
      this.trackEl.addEventListener('pointerup', stopDrag);
      this.trackEl.addEventListener('pointercancel', stopDrag);

      this.trackEl.addEventListener('keydown', e => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
          e.preventDefault();
          this._startGlide(STEP_PROGRESS);
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
          e.preventDefault();
          this._startGlide(-STEP_PROGRESS);
        } else if (e.key === 'PageUp') {
          e.preventDefault();
          this._startGlide(STEP_PROGRESS * 2);
        } else if (e.key === 'PageDown') {
          e.preventDefault();
          this._startGlide(-STEP_PROGRESS * 2);
        } else if (e.key === 'Home') {
          e.preventDefault();
          this._applyProgress(0);
        } else if (e.key === 'End') {
          e.preventDefault();
          this._applyProgress(1);
        }
      });
    }

    if (this.rootEl) {
      this.rootEl.addEventListener(
        'wheel',
        e => {
          e.preventDefault();
          const dir = e.deltaY < 0 ? 1 : -1;
          this._startGlide(dir * STEP_PROGRESS * 0.65);
        },
        { passive: false },
      );
    }

    window.addEventListener('keydown', e => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const aboutDialog = document.getElementById('about');
      if (aboutDialog && aboutDialog.open) return;
      if (isEditableTarget(document.activeElement)) return;

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        this._flashButton(this.inBtn);
        this._startGlide(STEP_PROGRESS);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        this._flashButton(this.outBtn);
        this._startGlide(-STEP_PROGRESS);
      }
    });
  }

  tick(now = performance.now()) {
    if (this._holdDir !== 0) {
      const dt = Math.min(0.05, Math.max(0.001, (now - this._lastFrameMs) / 1000));
      this._lastFrameMs = now;
      const nextP = this._currentProgress() + this._holdDir * HOLD_RATE_PER_SEC * dt;
      this._applyProgress(nextP);
      if ((this._holdDir > 0 && nextP >= 1) || (this._holdDir < 0 && nextP <= 0)) {
        this._stopHold();
      }
      return;
    }

    if (this._glide) {
      const u = Math.min(1, (now - this._glide.startMs) / GLIDE_DURATION_MS);
      const eased = 1 - Math.pow(1 - u, 3);
      const p = this._glide.fromP + (this._glide.targetP - this._glide.fromP) * eased;
      this._applyProgress(p);
      if (u >= 1) this._glide = null;
      return;
    }

    this.sync();
  }

  sync(force = false) {
    const dist = this._currentDistance();
    const progress = distanceToZoomProgress(dist);
    const pct = Math.round(progress * 100);
    const zoomLevel = this.globe
      ? zoomForCamera(this.camera, this.globe, window.innerHeight || 800, TILE_SOURCES.satellite, this.mobile)
      : Math.round(3 + progress * 13);

    if (!force && Math.abs(progress - this._lastProgress) < 0.0005 && zoomLevel === this._lastZoomLevel) {
      return;
    }
    this._lastProgress = progress;
    this._lastZoomLevel = zoomLevel;

    const pctStr = `${(progress * 100).toFixed(2)}%`;
    if (this.fillEl) this.fillEl.style.height = pctStr;
    if (this.thumbEl) this.thumbEl.style.bottom = pctStr;

    if (this.trackEl) {
      this.trackEl.setAttribute('aria-valuenow', String(pct));
      this.trackEl.setAttribute('aria-valuetext', `Zoom level ${zoomLevel} (${formatAltitudeKm(dist)} altitude)`);
    }
    if (this.readoutEl) {
      this.readoutEl.textContent = `z${zoomLevel}`;
      this.readoutEl.title = `Altitude: ${formatAltitudeKm(dist)}`;
    }
    if (this.inBtn) this.inBtn.disabled = progress >= 0.998;
    if (this.outBtn) this.outBtn.disabled = progress <= 0.002;
  }
}
