(() => {
  let stream = null;
  let video = null;
  let scanTimer = null;
  let scanning = false;
  let generation = 0;
  let decoderPromise = null;
  let detector = null;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });

  function loadJsQr() {
    if (window.jsQR) return Promise.resolve(window.jsQR);
    if (decoderPromise) return decoderPromise;
    decoderPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
      script.integrity = 'sha256-vEDIoVGWI2sjFNsIVvcsoLSZgM1UE7jIUqc0n1/uCFk=';
      script.crossOrigin = 'anonymous';
      script.referrerPolicy = 'no-referrer';
      script.onload = () => window.jsQR ? resolve(window.jsQR) : reject(new Error('QR decoder did not load.'));
      script.onerror = () => reject(new Error('QR decoder could not be downloaded.'));
      document.head.append(script);
    });
    return decoderPromise;
  }

  async function findDecoder() {
    if ('BarcodeDetector' in window) {
      try {
        const formats = await BarcodeDetector.getSupportedFormats();
        if (formats.includes('qr_code')) {
          detector = new BarcodeDetector({ formats: ['qr_code'] });
          return;
        }
      } catch {}
    }
    await loadJsQr();
  }

  function stop() {
    generation += 1;
    scanning = false;
    clearTimeout(scanTimer);
    scanTimer = null;
    if (stream) stream.getTracks().forEach((track) => track.stop());
    stream = null;
    if (video) video.srcObject = null;
    video = null;
  }

  async function start(videoElement, onResult, onStatus) {
    stop();
    const currentGeneration = generation;
    video = videoElement;
    onStatus('Opening camera…');
    await findDecoder();
    if (currentGeneration !== generation) return;
    const cameraStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' } }
    });
    if (currentGeneration !== generation) {
      cameraStream.getTracks().forEach((track) => track.stop());
      return;
    }
    stream = cameraStream;
    video.srcObject = stream;
    await video.play();
    scanning = true;
    onStatus('Point the camera at the QR code on your computer.');

    const scanFrame = async () => {
      if (!scanning || currentGeneration !== generation || !video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
        if (scanning) scanTimer = setTimeout(scanFrame, 140);
        return;
      }
      let value = null;
      try {
        if (detector) {
          const codes = await detector.detect(video);
          value = codes[0]?.rawValue || null;
        } else {
          const scale = Math.min(1, 720 / video.videoWidth);
          canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
          canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          const frame = context.getImageData(0, 0, canvas.width, canvas.height);
          value = window.jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' })?.data || null;
        }
      } catch {}
      if (!scanning || currentGeneration !== generation) return;
      if (value) {
        stop();
        onResult(value);
        return;
      }
      if (scanning) scanTimer = setTimeout(scanFrame, 140);
    };
    scanFrame();
  }

  window.MotionBridgeQrScanner = { start, stop };
  window.addEventListener('pagehide', stop, { once: true });
})();
