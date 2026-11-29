(() => {
  const LIMITS = {
    neutral: 4,
    pulse: 6,
    lateralRatio: 1.6,
    settleMs: 300,
    rollThreshold: 22,
    rollRelease: 12,
    rollSettleMs: 220,
    historyWindowMs: 1500,
    jab: 12,
    jabRelease: 6,
    jabWindowMs: 900,
  };

  class GestureClassifier {
    static isSettled(x, y, z) {
      return Math.abs(x || 0) < LIMITS.neutral &&
        Math.abs(y || 0) < LIMITS.neutral && Math.abs(z || 0) < LIMITS.neutral;
    }

    constructor(onGesture) {
      this.onGesture = onGesture;
      this.reset();
    }

    reset() {
      clearTimeout(this.jabTimer);
      this.jabTimer = null;
      this.jabCount = 0;
      this.jabDirection = 0;
      this.ignoreJabsUntil = 0;
      this.jabArmed = true;
      this.controlReady = true;
      this.neutralSince = 0;
      this.rollReady = true;
      this.rollNeutralSince = 0;
      this.historyFlick = null;
    }

    emit(type, label, extra = {}) {
      this.onGesture({ type, label, ...extra });
    }

    isSettled(x, y, z) {
      return GestureClassifier.isSettled(x, y, z);
    }

    updateRoll(gamma, { now = Date.now(), enabled = true } = {}) {
      if (!Number.isFinite(gamma)) return '';
      if (Math.abs(gamma) < LIMITS.rollRelease) {
        if (!this.rollNeutralSince) this.rollNeutralSince = now;
        if (now - this.rollNeutralSince >= LIMITS.rollSettleMs) this.rollReady = true;
        return '';
      }
      this.rollNeutralSince = 0;
      if (!enabled) {
        this.rollReady = false;
        return '';
      }
      if (!this.rollReady || Math.abs(gamma) < LIMITS.rollThreshold) return '';
      this.rollReady = false;
      const direction = gamma > 0 ? 'next' : 'previous';
      const label = direction === 'next' ? 'Next control' : 'Previous control';
      this.emit('focus', label, { direction });
      return label;
    }

    update(x, y, z, { scrolling = false, dictationCandidate = false, now = Date.now() } = {}) {
      const ax = Math.abs(x || 0);
      const ay = Math.abs(y || 0);
      const az = Math.abs(z || 0);
      const settled = this.isSettled(x, y, z);

      if (settled) {
        if (!this.neutralSince) this.neutralSince = now;
        if (now - this.neutralSince >= LIMITS.settleMs) {
          this.controlReady = true;
        }
      } else {
        this.neutralSince = 0;
      }

      let label = '';

      if (this.historyFlick && now - this.historyFlick.at > LIMITS.historyWindowMs) this.historyFlick = null;

      const sequenceActive = Boolean(this.historyFlick);
      const lateral = x !== null && ax > LIMITS.pulse &&
        ax > ay * LIMITS.lateralRatio && ax > az * 1.3;
      if (!scrolling && this.controlReady && !sequenceActive && lateral) {
        const sign = Math.sign(x);
        this.historyFlick = { sign, lastSign: sign, returned: false, at: now };
        label = 'History flick 1 of 2';
      } else if (!scrolling && sequenceActive && lateral) {
        const sign = Math.sign(x);
        if (sign !== this.historyFlick.lastSign) {
          this.historyFlick.lastSign = sign;
          this.historyFlick.at = now;
          if (!this.historyFlick.returned && sign === -this.historyFlick.sign) {
            this.historyFlick.returned = true;
            label = 'Phone returned · repeat first direction';
          } else if (this.historyFlick.returned && sign === this.historyFlick.sign) {
            const type = sign > 0 ? 'back' : 'forward';
            label = type === 'back' ? 'Back' : 'Forward';
            this.historyFlick = null;
            this.controlReady = false;
            this.emit(type, label);
          }
        }
      }

      const jabDominant = az > ax * 1.3 && az > ay * 1.3;
      if (z !== null && Math.abs(z) < LIMITS.jabRelease) this.jabArmed = true;
      if (!scrolling && !dictationCandidate && this.controlReady && !this.historyFlick &&
          z !== null && az > LIMITS.jab && jabDominant && now >= this.ignoreJabsUntil) {
        const sign = Math.sign(z);
        if (this.jabCount && sign !== this.jabDirection) {
          this.jabArmed = true;
        } else if (this.jabArmed) {
          this.jabArmed = false;
          if (!this.jabCount) this.jabDirection = sign;
          this.jabCount += 1;
          clearTimeout(this.jabTimer);
          if (this.jabCount >= 2) {
            this.jabCount = 0;
            this.jabDirection = 0;
            this.ignoreJabsUntil = now + LIMITS.jabWindowMs;
            label = 'Open browser menu';
            this.emit('menu', label);
          } else {
            label = 'Jab';
            this.jabTimer = setTimeout(() => {
              this.jabCount = 0;
              this.jabDirection = 0;
              this.emit('select', 'Activate control');
            }, LIMITS.jabWindowMs);
          }
        }
      }

      return label;
    }
  }

  globalThis.MotionBridgeGestureClassifier = GestureClassifier;
})();
