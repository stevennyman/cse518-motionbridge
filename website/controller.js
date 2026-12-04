(() => {
  const roomInput = document.querySelector('#room');
  const connectButton = document.querySelector('#connect');
  const scanButton = document.querySelector('#scan-qr');
  const scannerPanel = document.querySelector('#scanner');
  const scannerVideo = document.querySelector('#scanner-video');
  const scannerStatus = document.querySelector('#scanner-status');
  const stopScanButton = document.querySelector('#stop-scan');
  const motionButton = document.querySelector('#enable-motion');
  const statusEl = document.querySelector('#status');
  const gestureOutput = document.querySelector('#gesture-output');
  const motionReadout = document.querySelector('#motion-readout');
  const recalibrateButton = document.querySelector('#recalibrate');
  const unpairButton = document.querySelector('#unpair');
  const dictationStatus = document.querySelector('#dictation-status');
  const dictationSupported = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  const config = window.MOTIONBRIDGE_CONFIG || {};
  const ROOM_STORAGE_KEY = 'motionbridge-room';
  const dictationPosture = new MotionBridgeDictationPosture();
  let socket = null;
  let desktopConnected = false;
  let peer = null;
  let channel = null;
  let reconnectTimer = null;
  let reconnectProbeTimer = null;
  let reconnectDelay = 1000;
  let lastDesktopHelloAt = 0;
  let autoReconnectEnabled = false;
  let resumeMotionAfterReconnect = false;
  const iceQueue = [];
  let listening = false;
  let wakeLockSentinel = null;
  let wakeLockRequested = false;
  let wakeLockRequestInProgress = false;
  let wakeLockGestureRetryRequested = false;
  let baseline = null;
  let lastBeta = null;
  let lastGamma = null;
  let lastScroll = 0;
  let restAcceleration = { x: null, y: null, z: null };
  let gestureClassifier;
  let motionDiagnosticLabel = 'Waiting for movement';
  let motionDiagnosticAt = 0;
  let lastMotionReadoutAt = 0;
  let pairingTimer = null;
  let tiltStartedAt = 0;
  let tiltDirection = null;
  let scrollingFromTilt = false;
  let tiltGestureActive = false;
  let lastTiltActivity = 0;
  let speechRecognition = null;
  let dictationEnabled = localStorage.getItem('motionbridge-dictation-permission-v3') === 'true';
  if (dictationEnabled) dictationStatus.textContent = 'Ready when a text field is focused on your computer.';
  let dictationActive = false;
  let dictationSetupPending = false;
  let microphoneAccessReady = false;
  let microphoneSetupAttempted = false;
  let motionAccessReady = false;
  let dictationFieldFocused = false;
  let dictationSetupWatchdog = null;

  dictationStatus.hidden = true;
  if (!dictationEnabled && !dictationSupported) dictationStatus.textContent = 'Dictation is not available in this browser.';

  function motionSetupLabel() {
    const needsMotionPrompt = typeof DeviceMotionEvent !== 'undefined' &&
      typeof DeviceMotionEvent.requestPermission === 'function';
    if (needsMotionPrompt && !motionAccessReady && dictationSupported) {
      return microphoneSetupAttempted
        ? 'Step 2/2 · Request motion'
        : 'Step 1/2 · Request microphone';
    }
    return 'Turn on motion controls';
  }

  async function requestDictationSetup(microphoneReady = false) {
    if (dictationSetupPending || dictationEnabled) return;
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      dictationStatus.textContent = 'Dictation is not available in this browser.';
      return;
    }
    try {
      dictationSetupPending = true;
      if (!microphoneReady) {
        dictationStatus.textContent = 'Requesting microphone access…';
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
      }

      // Start the speech request only after the microphone request has settled.
      // Safari presents these permissions separately and can hang if both are
      // requested together.
      dictationStatus.textContent = 'Microphone ready. Requesting speech access…';
      const priming = new Recognition();
      let primingSucceeded = false;
      let primingTimer = null;
      priming.lang = navigator.language || 'en-US';
      priming.onstart = () => {
        clearTimeout(dictationSetupWatchdog);
        primingSucceeded = true;
        dictationStatus.textContent = 'Confirming speech access briefly… please do not speak yet.';
        // Safari may present its Speech Recognition disclosure just after the
        // recognizer starts. Keep it alive briefly so setup can trigger that prompt.
        primingTimer = setTimeout(() => {
          priming.abort();
          dictationSetupPending = false;
          dictationEnabled = true;
          localStorage.setItem('motionbridge-dictation-permission-v3', 'true');
          dictationStatus.textContent = 'Ready when a text field is focused on your computer.';
        }, 1200);
      };
      priming.onerror = (event) => {
        if (primingSucceeded && event.error === 'aborted') return;
        clearTimeout(dictationSetupWatchdog);
        clearTimeout(primingTimer);
        dictationSetupPending = false;
        dictationStatus.textContent = event.error === 'not-allowed'
          ? 'Speech access was declined. Check Safari settings, then turn motion controls off and on to retry.'
          : `Could not set up dictation (${event.error}).`;
      };
      dictationSetupWatchdog = setTimeout(() => {
        try { priming.abort(); } catch {}
        dictationSetupPending = false;
        dictationStatus.textContent = 'Speech access did not start. Turn motion controls off and on to retry.';
      }, 10000);
      priming.start();
    } catch (error) {
      dictationSetupPending = false;
      dictationStatus.textContent = error?.name === 'NotAllowedError'
        ? 'Microphone or speech access was declined. Check Safari settings; motion controls still work.'
        : 'Could not set up dictation. Motion controls still work.';
    }
  }

  function stopDictation() {
    if (!dictationActive) return;
    dictationActive = false;
    try { speechRecognition?.stop(); } catch {}
    document.querySelector('#dictation-notice').hidden = true;
    send('dictation-state', { active: false });
    announce('Dictation stopped');
    dictationStatus.textContent = 'Dictation stopped.';
  }

  function startDictation() {
    if (!dictationEnabled || dictationActive) return;
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return;
    const recognition = new Recognition();
    speechRecognition = recognition;
    recognition.lang = navigator.language || 'en-US';
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        if (!event.results[index].isFinal) continue;
        const text = event.results[index][0]?.transcript?.trim();
        if (text) send('dictation-text', { text });
      }
    };
    recognition.onerror = (event) => {
      if (event.error === 'not-allowed') {
        dictationEnabled = false;
        localStorage.removeItem('motionbridge-dictation-permission-v3');
      }
      dictationStatus.textContent = event.error === 'not-allowed'
        ? 'Safari blocked dictation. Check site permissions, then turn motion controls off and on to retry.'
        : `Dictation stopped (${event.error}).`;
      document.querySelector('#dictation-notice').hidden = true;
      send('dictation-state', { active: false });
      dictationActive = false;
    };
    recognition.onend = () => {
      if (speechRecognition === recognition && dictationActive) stopDictation();
    };
    try {
      recognition.start();
      dictationActive = true;
      document.querySelector('#dictation-notice').hidden = false;
      send('dictation-state', { active: true });
      dictationStatus.textContent = 'Listening. Return the phone to portrait to stop.';
      announce('Dictation started');
    } catch {
      dictationEnabled = false;
      localStorage.removeItem('motionbridge-dictation-permission-v3');
      dictationStatus.textContent = 'Could not start dictation. Try the microphone setup again.';
      dictationActive = false;
    }
  }

  function status(text, state = '') {
    statusEl.textContent = text;
    statusEl.dataset.state = state;
    delete statusEl.dataset.wakeLockError;
  }

  function reportWakeLockError(message) {
    status(message, 'error');
    statusEl.dataset.wakeLockError = 'true';
  }

  function clearWakeLockError() {
    if (!statusEl.dataset.wakeLockError) return;
    status(listening ? 'Motion enabled' : 'Connected to your browser', 'connected');
  }

  async function requestScreenWakeLock(userInitiated = false) {
    if (!wakeLockRequested || !desktopConnected || document.hidden) return;
    if (wakeLockRequestInProgress) {
      if (userInitiated) wakeLockGestureRetryRequested = true;
      return;
    }
    if (wakeLockSentinel && !wakeLockSentinel.released) return;
    wakeLockSentinel = null;
    if (!navigator.wakeLock) {
      reportWakeLockError('This browser does not support keeping the screen awake.');
      return;
    }

    wakeLockRequestInProgress = true;
    try {
      const sentinel = await navigator.wakeLock.request('screen');
      if (!wakeLockRequested || !desktopConnected || document.hidden) {
        await sentinel.release();
        return;
      }
      wakeLockSentinel = sentinel;
      sentinel.addEventListener('release', () => {
        if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
        if (wakeLockRequested && desktopConnected && !document.hidden) {
          reportWakeLockError('The browser released the screen wake lock.');
        }
      }, { once: true });
      clearWakeLockError();
    } catch (error) {
      if (error?.name === 'NotAllowedError' && !userInitiated) return;
      reportWakeLockError('Could not keep the screen awake. Check browser support and permissions.');
    } finally {
      wakeLockRequestInProgress = false;
      if (wakeLockGestureRetryRequested) {
        wakeLockGestureRetryRequested = false;
        void requestScreenWakeLock(true);
      }
    }
  }

  async function releaseScreenWakeLock() {
    const sentinel = wakeLockSentinel;
    wakeLockSentinel = null;
    if (!sentinel || sentinel.released) return;
    try {
      await sentinel.release();
    } catch (error) {
      if (desktopConnected) {
        reportWakeLockError('Could not release the screen wake lock.');
      } else {
        console.error('Could not release the screen wake lock.', error);
      }
    }
  }

  function send(type, extra = {}) {
    const message = { type, ...extra, at: Date.now() };
    if (channel && channel.readyState === 'open') channel.send(JSON.stringify(message));
    else if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    else return false;
    return true;
  }

  function scheduleReconnect(delay = reconnectDelay) {
    if (!autoReconnectEnabled || reconnectTimer || document.hidden) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      reconnectDelay = Math.min(reconnectDelay * 2, 15000);
      if (!document.hidden && autoReconnectEnabled) connect(true);
    }, delay);
  }

  function resumePhoneConnection() {
    if (document.hidden || !autoReconnectEnabled || !/^[A-Z0-9]{6,10}$/i.test(roomInput.value.trim())) return;
    if (!socket || socket.readyState >= WebSocket.CLOSING) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
      connect(true);
      return;
    }
    if (socket.readyState !== WebSocket.OPEN) return;
    const ws = socket;
    const helloAt = lastDesktopHelloAt;
    try {
      ws.send(JSON.stringify({ type: 'hello', role: 'phone', at: Date.now() }));
    } catch {
      ws.close();
      scheduleReconnect(0);
      return;
    }
    clearTimeout(reconnectProbeTimer);
    reconnectProbeTimer = setTimeout(() => {
      reconnectProbeTimer = null;
      if (socket === ws && !document.hidden && lastDesktopHelloAt === helloAt) {
        ws.close();
        scheduleReconnect(0);
      }
    }, 5000);
  }

  function linearAxis(a, ag, axis) {
    if (a && Number.isFinite(a[axis])) return a[axis];
    if (ag && Number.isFinite(ag[axis])) {
      if (restAcceleration[axis] === null) restAcceleration[axis] = ag[axis];
      return ag[axis] - restAcceleration[axis];
    }
    return null;
  }

  function showMotionReadout(x, y, z) {
    if (!motionReadout || !document.querySelector('.motion-diagnostics')?.open) return;
    const now = Date.now();
    if (now - lastMotionReadoutAt < 100) return;
    lastMotionReadoutAt = now;
    const value = (number) => number === null ? '—' : `${number >= 0 ? '+' : ''}${number.toFixed(1)}`;
    const label = now - motionDiagnosticAt < 1000 ? motionDiagnosticLabel : 'Ready';
    motionReadout.textContent = `X ${value(x)}  Y ${value(y)}  Z ${value(z)} m/s² · ${label}`;
  }

  function handleDesktopMessage(message) {
    if (message.type === 'dictation-field-state') {
      dictationFieldFocused = Boolean(message.focused);
      if (!dictationFieldFocused && dictationActive) stopDictation();
      else if (dictationFieldFocused && dictationEnabled && dictationPosture.sideways) startDictation();
      else if (dictationEnabled && !dictationActive) {
        dictationStatus.textContent = dictationFieldFocused
          ? 'Ready. Hold the phone sideways to dictate.'
          : 'Focus a text field on your computer to enable dictation.';
      }
      return;
    }
  }

  async function startPeer() {
    if (!window.RTCPeerConnection) return;
    if (peer) peer.close();
    peer = null; channel = null; iceQueue.length = 0;
    const connection = new RTCPeerConnection(config.iceServers ? { iceServers: config.iceServers } : undefined);
    peer = connection;
    channel = connection.createDataChannel('motionbridge', { ordered: true });
    channel.addEventListener('message', (event) => {
      try { handleDesktopMessage(JSON.parse(event.data)); } catch {}
    });
    connection.onicecandidate = ({ candidate }) => {
      if (candidate && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'rtc-ice', candidate }));
    };
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'connected' || connection.connectionState === 'failed' || connection.connectionState === 'disconnected') {
        status('Connected to your browser', 'connected');
      }
    };
    const offer = await connection.createOffer();
    await connection.setLocalDescription(offer);
    if (peer === connection && socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'rtc-offer', description: connection.localDescription }));
    }
  }

  function announce(label) {
    gestureOutput.textContent = label;
    if ('vibrate' in navigator) navigator.vibrate(18);
  }

  function resetGestures() {
    gestureClassifier.reset();
  }

  gestureClassifier = new MotionBridgeGestureClassifier(({ type, label, direction }) => {
    send(type, direction ? { direction } : {});
    announce(label);
    motionDiagnosticLabel = label;
    motionDiagnosticAt = Date.now();
  });

  function connect(isReconnect = false) {
    const room = roomInput.value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6,10}$/.test(room)) {
      status('Check the pairing code and try again.', 'error');
      return;
    }
    if (!config.relayUrl || !/^wss:\/\//.test(config.relayUrl)) {
      status('Pairing is not available right now.', 'error');
      return;
    }
    autoReconnectEnabled = true;
    desktopConnected = false;
    wakeLockRequested = false;
    void releaseScreenWakeLock();
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    clearTimeout(reconnectProbeTimer);
    reconnectProbeTimer = null;
    lastDesktopHelloAt = 0;
    scanButton.disabled = false;
    clearTimeout(pairingTimer);
    document.body.classList.remove('pair-error', 'permission-error');
    motionButton.disabled = !isReconnect;
    motionButton.textContent = isReconnect ? 'Start when connected' : 'Connecting…';
    if (socket) socket.close();
    window.MotionBridgeQrScanner.stop();
    scannerPanel.hidden = true;
    if (peer) peer.close();
    peer = null; channel = null; iceQueue.length = 0;
    status('Connecting…');
    const ws = new WebSocket(`${config.relayUrl.replace(/\/$/, '')}/room/${room}`);
    socket = ws;
    let gotDesktopHello = false;
    ws.addEventListener('open', () => {
      if (socket !== ws) return;
      status('Waiting for your computer…');
      send('hello', { role: 'phone' });
      pairingTimer = setTimeout(() => {
        if (socket !== ws || gotDesktopHello) return;
        if (autoReconnectEnabled) {
          status('Trying to reconnect to your browser…');
          scheduleReconnect(0);
          return;
        }
        document.body.classList.add('pair-error');
        document.querySelector('#room-entry').hidden = false;
        document.querySelector('#connection-title').textContent = 'Computer not found';
        document.querySelector('#connection-instructions').textContent = 'Open MotionBridge in your computer’s browser, or pair again with another room.';
        status('MotionBridge is not connected on your computer.', 'error');
      }, 12000);
    });
    ws.addEventListener('error', () => {
      if (socket !== ws) return;
      if (autoReconnectEnabled) {
        status('Connection interrupted. Reconnecting…');
        scheduleReconnect();
        return;
      }
      document.body.classList.add('pair-error');
      motionButton.disabled = true;
      motionButton.textContent = 'Connection unavailable';
      document.querySelector('#room-entry').hidden = false;
      document.querySelector('#connection-title').textContent = 'Could not connect';
      document.querySelector('#connection-instructions').textContent = 'Try again with the scanner or enter the room code below.';
      status('Could not connect. Check your internet and try again.', 'error');
    });
    ws.addEventListener('close', () => {
      if (socket !== ws) return;
      desktopConnected = false;
      wakeLockRequested = false;
      void releaseScreenWakeLock();
      clearTimeout(pairingTimer);
      clearTimeout(reconnectProbeTimer);
      reconnectProbeTimer = null;
      if (peer) peer.close();
      peer = null; channel = null;
      if (listening) {
        resumeMotionAfterReconnect = true;
        stopMotion();
      }
      if (autoReconnectEnabled) {
        status('Connection interrupted. Reconnecting…');
        scheduleReconnect();
        return;
      }
      document.body.classList.add('pair-error');
      motionButton.disabled = true;
      motionButton.textContent = 'Connection ended';
      document.querySelector('#room-entry').hidden = false;
      document.querySelector('#connection-title').textContent = 'Connection ended';
      document.querySelector('#connection-instructions').textContent = 'Pair again with the desktop QR or room code.';
      status('Connection ended');
    });
    ws.addEventListener('message', (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === 'dictation-field-state') {
        handleDesktopMessage(message);
        return;
      }
      if (message.type === 'connected') status('Connected to your browser', 'connected');
      if (message.type === 'hello' && message.role === 'desktop') {
        desktopConnected = true;
        lastDesktopHelloAt = Date.now();
        reconnectDelay = 1000;
        clearTimeout(reconnectProbeTimer);
        reconnectProbeTimer = null;
        if (gotDesktopHello) return;
        gotDesktopHello = true;
        clearTimeout(pairingTimer);
        document.body.classList.add('paired');
        document.body.classList.remove('pair-error', 'permission-error');
        document.querySelector('#room-entry').hidden = true;
        motionButton.disabled = false;
        motionButton.textContent = motionSetupLabel();
        status('Connected to your browser', 'connected');
        wakeLockRequested = true;
        void requestScreenWakeLock();
        try { localStorage.setItem(ROOM_STORAGE_KEY, room); } catch {}
        const cleanUrl = new URL(location.href);
        if (cleanUrl.searchParams.has('room')) {
          cleanUrl.searchParams.delete('room');
          history.replaceState(null, '', cleanUrl);
        }
        startPeer().catch(() => {});
        if (resumeMotionAfterReconnect) {
          resumeMotionAfterReconnect = false;
          startMotionListening();
        }
      }
      if (message.type === 'rtc-answer' && peer) {
        peer.setRemoteDescription(message.description).then(async () => {
          while (iceQueue.length) await peer.addIceCandidate(iceQueue.shift());
        }).catch(() => {});
      }
      if (message.type === 'rtc-ice' && peer) {
        if (peer.remoteDescription) peer.addIceCandidate(message.candidate).catch(() => {});
        else iceQueue.push(message.candidate);
      }
    });
  }

  function handleScannedQr(value) {
    let room = '';
    const scanned = value.trim();
    if (/^[A-Z0-9]{6,10}$/i.test(scanned)) {
      room = scanned;
    } else {
      try {
        const url = new URL(scanned);
        if (url.origin === location.origin) room = url.searchParams.get('room') || '';
      } catch {}
    }
    if (!/^[A-Z0-9]{6,10}$/i.test(room)) {
      scannerPanel.hidden = false;
      scannerStatus.textContent = 'That QR code is not a MotionBridge pairing code.';
      scanButton.disabled = false;
      return;
    }
    roomInput.value = room.toUpperCase();
    document.querySelector('#room-entry').hidden = true;
    scannerPanel.hidden = true;
    connect();
  }

  scanButton.addEventListener('click', async () => {
    scannerPanel.hidden = false;
    scanButton.disabled = true;
    try {
      await window.MotionBridgeQrScanner.start(scannerVideo, handleScannedQr, (text) => { scannerStatus.textContent = text; });
    } catch (error) {
      scannerStatus.textContent = error && error.name === 'NotAllowedError'
        ? 'Camera access was denied. Enter the room code below instead.'
        : 'Camera scanner unavailable. Enter the room code below instead.';
    }
  });

  stopScanButton.addEventListener('click', () => {
    window.MotionBridgeQrScanner.stop();
    scannerPanel.hidden = true;
    scanButton.disabled = false;
  });

  function onOrientation(event) {
    if (typeof event.beta !== 'number') return;
    lastBeta = event.beta;
    if (typeof event.gamma === 'number') lastGamma = event.gamma;
    if (!baseline) baseline = { beta: event.beta, gamma: lastGamma };
    if (listening) recalibrateButton.disabled = false;
    if (baseline.gamma !== null && Number.isFinite(lastGamma)) {
      gestureClassifier.updateRoll(lastGamma - baseline.gamma, {
        now: Date.now(),
        enabled: !scrollingFromTilt && !dictationPosture.sideways && !dictationPosture.candidate,
      });
    }
    let beta = event.beta - baseline.beta;
    // Normalize the discontinuity around +/-180 degrees.
    if (beta > 180) beta -= 360;
    if (beta < -180) beta += 360;
    const now = Date.now();
    if (dictationPosture.sideways || dictationPosture.candidate) {
      tiltGestureActive = true;
      lastTiltActivity = now;
      return;
    }
    const tilt = Math.abs(beta);
    // Ignore small wrist rotation while sweeping. Start a tilt gesture only
    // above 20 degrees, then keep it active until it settles below 18.
    if (tilt < 18) {
      if (scrollingFromTilt) send('scroll-stop');
      tiltGestureActive = false;
      tiltStartedAt = 0;
      tiltDirection = null;
      scrollingFromTilt = false;
      return;
    }
    if (!tiltGestureActive && tilt < 20) return;
    tiltGestureActive = true;
    lastTiltActivity = now;
    if (tilt > 18) {
      tiltGestureActive = true;
      const direction = beta > 0 ? 'down' : 'up';
      if (!tiltStartedAt || direction !== tiltDirection) {
        if (scrollingFromTilt) send('scroll-stop');
        tiltStartedAt = now;
        tiltDirection = direction;
        scrollingFromTilt = false;
        lastScroll = 0;
      } else if (!scrollingFromTilt && now - tiltStartedAt >= 450) {
        scrollingFromTilt = true;
      }
      if (scrollingFromTilt && now - lastScroll >= 230) {
        const amount = Math.min(86, Math.max(48, 48 + (tilt - 15) * 1.1));
        send('scroll', { direction, amount: Math.round(amount), gesture: lastScroll === 0 || now - lastScroll > 700 });
        if (lastScroll === 0 || now - lastScroll > 700) announce(direction === 'down' ? 'Scroll down' : 'Scroll up');
        lastScroll = now;
      }
    }
  }

  function onMotion(event) {
    const now = Date.now();
    const a = event.acceleration;
    const ag = event.accelerationIncludingGravity;
    const posture = dictationPosture.update(ag, now);
    if (posture.started && dictationEnabled) {
      dictationStatus.textContent = dictationFieldFocused
        ? 'Sideways hold detected. Starting dictation…'
        : 'Focus a text field on your computer, then hold the phone sideways to dictate.';
    }
    if (dictationPosture.sideways && dictationEnabled && dictationFieldFocused && !dictationActive) startDictation();
    if (posture.stopped && dictationActive) stopDictation();
    if (posture.blocking) {
      if (scrollingFromTilt) send('scroll-stop');
      scrollingFromTilt = false;
      tiltGestureActive = true;
      lastTiltActivity = now;
      if (posture.sideways) return;
    }
    const ax = linearAxis(a, ag, 'x');
    const ay = linearAxis(a, ag, 'y');
    const az = linearAxis(a, ag, 'z');
    const tiltRecentlyActive = tiltGestureActive || now - lastTiltActivity < 450;
    const gestureLabel = gestureClassifier.update(ax, ay, az, {
      scrolling: scrollingFromTilt,
      dictationCandidate: posture.candidate,
      now,
    });
    if (gestureLabel) {
      motionDiagnosticLabel = gestureLabel;
      motionDiagnosticAt = now;
    }
    if (!tiltRecentlyActive && gestureClassifier.isSettled(ax, ay, az) && ag) {
      for (const axis of ['x', 'y', 'z']) {
        if (Number.isFinite(ag[axis])) {
          restAcceleration[axis] = restAcceleration[axis] === null
            ? ag[axis]
            : restAcceleration[axis] * 0.9 + ag[axis] * 0.1;
        }
      }
    }
    showMotionReadout(ax, ay, az);
  }

  function stopMotion() {
    if (scrollingFromTilt) send('scroll-stop');
    window.removeEventListener('deviceorientation', onOrientation);
    window.removeEventListener('devicemotion', onMotion);
    listening = false;
    resetGestures();
    stopDictation();
    dictationPosture.reset();
    baseline = null;
    lastBeta = null;
    lastGamma = null;
    tiltStartedAt = 0;
    tiltDirection = null;
    scrollingFromTilt = false;
    tiltGestureActive = false;
    lastTiltActivity = 0;
    lastScroll = 0;
    restAcceleration = { x: null, y: null, z: null };
    document.body.classList.remove('motion-enabled');
    dictationStatus.hidden = true;
    motionButton.textContent = motionSetupLabel();
    recalibrateButton.disabled = true;
  }

  function startMotionListening() {
    window.addEventListener('deviceorientation', onOrientation, { passive: true });
    window.addEventListener('devicemotion', onMotion, { passive: true });
    listening = true;
    document.body.classList.add('motion-enabled');
    document.body.classList.remove('permission-error');
    motionButton.textContent = 'Stop motion controls';
    motionButton.disabled = false;
    recalibrateButton.disabled = lastBeta === null;
    dictationStatus.hidden = false;
    dictationStatus.textContent = dictationEnabled
      ? 'Ready when a text field is focused on your computer.'
      : dictationSupported
        ? microphoneAccessReady ? 'Microphone ready. Requesting speech access…' : 'Microphone access unavailable. Motion controls still work.'
        : 'Dictation is not available in this browser.';
    status('Motion enabled', 'connected');
  }

  async function enableMotion() {
    try {
      if (typeof DeviceMotionEvent === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
        throw new Error('Motion sensors are not available in this browser.');
      }
      // Get microphone permission first. On iOS, asking for it can consume the
      // tap activation needed by the separate motion permission prompt, so
      // continue motion setup on a fresh tap.
      if (dictationSupported && !microphoneSetupAttempted) {
        microphoneSetupAttempted = true;
        motionButton.disabled = true;
        motionButton.textContent = 'Step 1/2 · Requesting microphone…';
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          stream.getTracks().forEach((track) => track.stop());
          microphoneAccessReady = true;
        } catch (error) {
          dictationStatus.hidden = false;
          dictationStatus.textContent = error?.name === 'NotAllowedError'
            ? 'Step 1/2 complete: microphone access was declined. Continue to motion access; dictation may ask again later.'
            : 'Step 1/2 complete: microphone access is unavailable. Continue to motion access.';
        }
        if (typeof DeviceMotionEvent.requestPermission === 'function') {
          motionButton.disabled = false;
          motionButton.textContent = 'Step 2/2 · Request motion';
          return;
        }
        motionButton.disabled = false;
      }
      if (!motionAccessReady && typeof DeviceMotionEvent.requestPermission === 'function') {
        const motion = await DeviceMotionEvent.requestPermission();
        if (motion !== 'granted') throw new Error('Motion permission was not granted.');
        if (typeof DeviceOrientationEvent.requestPermission === 'function') {
          const orientation = await DeviceOrientationEvent.requestPermission();
          if (orientation !== 'granted') throw new Error('Motion permission was not granted.');
        }
      }
      motionAccessReady = true;
      if (!desktopConnected) {
        resumeMotionAfterReconnect = true;
        motionButton.disabled = true;
        motionButton.textContent = 'Starting when connected…';
        status('Waiting for your computer…');
        if (microphoneAccessReady) requestDictationSetup(true);
        return;
      }
      startMotionListening();
      if (microphoneAccessReady) requestDictationSetup(true);
    } catch (error) {
      const unavailable = error && error.message && error.message.includes('not available');
      document.body.classList.add('permission-error');
      motionButton.disabled = false;
      motionButton.textContent = unavailable ? 'Motion controls unavailable' : 'Step 2/2 · Retry motion access';
      status(unavailable ? 'Motion controls are not available in this browser.' : 'Motion access was not granted. Check Safari site permissions, then retry step 2.', 'error');
    }
  }

  connectButton.addEventListener('click', () => connect());
  motionButton.addEventListener('click', () => {
    if (desktopConnected) void requestScreenWakeLock(true);
    if (listening) stopMotion();
    else enableMotion();
  });
  recalibrateButton.addEventListener('click', () => {
    if (!listening || lastBeta === null) return;
    baseline = { beta: lastBeta, gamma: lastGamma };
    tiltStartedAt = 0;
    tiltDirection = null;
    scrollingFromTilt = false;
    tiltGestureActive = false;
    lastTiltActivity = 0;
    resetGestures();
    restAcceleration = { x: null, y: null, z: null };
    lastScroll = 0;
    announce('Recalibrated');
  });
  unpairButton.addEventListener('click', () => {
    wakeLockRequested = false;
    void releaseScreenWakeLock();
    autoReconnectEnabled = false;
    resumeMotionAfterReconnect = false;
    clearTimeout(pairingTimer);
    clearTimeout(reconnectTimer);
    clearTimeout(reconnectProbeTimer);
    reconnectTimer = null;
    reconnectProbeTimer = null;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'unpair', role: 'phone', at: Date.now() }));
    if (listening) stopMotion();
    window.MotionBridgeQrScanner.stop();
    const oldSocket = socket;
    socket = null;
    desktopConnected = false;
    oldSocket?.close();
    peer?.close();
    peer = null; channel = null; iceQueue.length = 0;
    try { localStorage.removeItem(ROOM_STORAGE_KEY); } catch {}
    document.body.classList.remove('paired', 'pair-error', 'permission-error', 'motion-enabled');
    document.body.classList.remove('has-saved-room');
    roomInput.value = '';
    document.querySelector('#room-entry').hidden = false;
    document.querySelector('#connection-title').textContent = 'Pair with your computer';
    document.querySelector('#connection-instructions').textContent = 'Scan the QR code shown in your computer’s browser, or enter its room code below.';
    status('This phone is unpaired.');
    motionButton.disabled = true;
    motionButton.textContent = 'Connect your phone first';
    document.querySelector('.reference').open = false;
    const cleanUrl = new URL(location.href);
    cleanUrl.searchParams.delete('room');
    history.replaceState(null, '', cleanUrl);
  });
  roomInput.addEventListener('input', () => { roomInput.value = roomInput.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      if (wakeLockRequested) void requestScreenWakeLock();
      resumePhoneConnection();
    }
  });
  window.addEventListener('pageshow', () => {
    if (wakeLockRequested) void requestScreenWakeLock();
    resumePhoneConnection();
  });
  window.addEventListener('online', resumePhoneConnection);
  const queryRoom = new URLSearchParams(location.search).get('room');
  let savedRoom = '';
  try { savedRoom = localStorage.getItem(ROOM_STORAGE_KEY) || ''; } catch {}
  const pairedRoom = /^[A-Z0-9]{6,10}$/i.test(queryRoom || '') ? queryRoom : savedRoom;
  if (pairedRoom && /^[A-Z0-9]{6,10}$/i.test(pairedRoom)) {
    document.body.classList.add('has-saved-room');
    roomInput.value = pairedRoom.toUpperCase();
    document.querySelector('#connection-title').textContent = 'Pairing your phone';
    document.querySelector('#connection-instructions').textContent = 'Your phone is linking to the browser. Tap below to turn on motion controls.';
    document.querySelector('#room-entry').hidden = true;
    connect();
  }

})();
