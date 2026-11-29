(() => {
  class DictationPostureClassifier {
    constructor() { this.reset(); }

    reset() {
      this.sideways = false;
      this.sidewaysSince = 0;
      this.portraitSince = 0;
      this.candidate = false;
    }

    update(gravity, now = Date.now()) {
      if (!gravity || !Number.isFinite(gravity.x) || !Number.isFinite(gravity.y)) {
        this.candidate = false;
        this.sidewaysSince = 0;
        this.portraitSince = 0;
        return { blocking: this.sideways, started: false, stopped: false };
      }

      const x = Math.abs(gravity.x);
      const y = Math.abs(gravity.y);
      const sidewaysNow = x >= 3.5 && x >= y * 0.8;
      const portraitNow = y >= 4 && y > x * 1.25;
      let started = false;
      let stopped = false;

      if (sidewaysNow) {
        this.portraitSince = 0;
        if (!this.sideways) {
          this.candidate = true;
          if (!this.sidewaysSince) this.sidewaysSince = now;
          if (now - this.sidewaysSince >= 350) {
            this.sideways = true;
            this.candidate = false;
            started = true;
          }
        }
      } else {
        this.candidate = false;
        this.sidewaysSince = 0;
        if (portraitNow) {
          if (!this.portraitSince) this.portraitSince = now;
          if (now - this.portraitSince >= 300 && this.sideways) {
            this.sideways = false;
            stopped = true;
          }
        } else this.portraitSince = 0;
      }

      return { blocking: this.sideways || this.candidate, started, stopped };
    }
  }

  globalThis.MotionBridgeDictationPosture = DictationPostureClassifier;
})();
