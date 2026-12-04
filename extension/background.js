const api = globalThis.browser || globalThis.chrome;
let socket = null;
let activeRoom = null;
let peer = null;
let channel = null;
let iceQueue = [];
let lastScrollLog = 0;
let dictationFieldFocused = false;
const contentScriptInjections = new Map();
const pageFindSessions = new Map();
const config = { relayUrl: 'wss://motionbridge.steven-nyman.workers.dev', iceServers: [] };

api.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') api.tabs.create({ url: api.runtime.getURL('tutorial.html') });
});

function sendFindResults(tabId, state) {
  return api.tabs.sendMessage(tabId, { type: 'find-results', source: 'motionbridge', ...state }).catch(() => {});
}

function saveStatus(text) { api.storage.local.set({ connection: text, connectionAt: Date.now() }); }
function notifyPhoneConnected() {
  saveStatus('Phone connected');
  api.runtime.sendMessage({ type: 'phone-connected', room: activeRoom, at: Date.now() }).catch(() => {});
  relayDictationFieldState();
}
function relayDictationFieldState() {
  const packet = JSON.stringify({ type: 'dictation-field-state', focused: dictationFieldFocused });
  if (channel?.readyState === 'open') channel.send(packet);
  else if (socket?.readyState === WebSocket.OPEN) socket.send(packet);
}
function refreshDictationFieldState(tabId) {
  api.tabs.get(tabId).then((tab) => {
    if (tab.url === api.runtime.getURL('newtab.html')) {
      return api.runtime.sendMessage({ type: 'get-extension-dictation-focus', tabId });
    }
    return api.tabs.sendMessage(tabId, { type: 'get-dictation-focus' });
  }).then((state) => {
    dictationFieldFocused = Boolean(state?.focused);
    relayDictationFieldState();
  }).catch(() => {
    dictationFieldFocused = false;
    relayDictationFieldState();
  });
}
function logEvent(type) {
  api.storage.local.get('events').then(({ events = [] }) => {
    events.push({ type, at: new Date().toISOString() });
    // Keep the pilot log bounded.
    return api.storage.local.set({ events: events.slice(-2000) });
  });
}
async function injectContentScript(tabId) {
  let injection = contentScriptInjections.get(tabId);
  if (!injection) {
    injection = api.tabs.executeScript(tabId, { file: 'menu-icons.js' })
      .then(() => api.tabs.executeScript(tabId, { file: 'menu-overlay.js' }))
      .then(() => api.tabs.executeScript(tabId, { file: 'content.js' }))
      .finally(() => contentScriptInjections.delete(tabId));
    contentScriptInjections.set(tabId, injection);
  }
  return injection;
}
async function sendToPage(message, targetTabId = null) {
  const tab = targetTabId
    ? await api.tabs.get(targetTabId).catch(() => null)
    : (await api.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!tab || !tab.id) return;
  const packet = { ...message, source: 'motionbridge' };
  if (tab.url === api.runtime.getURL('newtab.html')) {
    api.runtime.sendMessage({ type: 'motion-page-command', tabId: tab.id, command: packet }).catch(() => {});
    return true;
  }
  try {
    await api.tabs.sendMessage(tab.id, packet);
    return true;
  } catch {
    // A restored page can survive extension reload through the back/forward
    // cache without a live content-script listener. Reinject on demand.
    try {
      await injectContentScript(tab.id);
      await api.tabs.sendMessage(tab.id, packet);
      return true;
    } catch { return false; }
  }
}
async function findInPage(tabId, query) {
  const text = String(query || '').trim().slice(0, 200);
  if (!tabId) return { query: text, count: 0, index: -1, error: 'This page cannot be searched.' };
  if (!text) {
    const empty = { query: text, count: 0, index: -1, error: 'Enter text to find.' };
    await sendFindResults(tabId, empty);
    return empty;
  }
  if (!api.find) {
    const unsupported = { query: text, count: 0, index: -1, error: 'Find in page is unavailable.' };
    await sendFindResults(tabId, unsupported);
    return unsupported;
  }
  try {
    const results = await api.find.find(text, { tabId, includeRangeData: true });
    const session = {
      query: text,
      count: results.count || 0,
      index: results.count ? 0 : -1,
      matches: results.rangeData || []
    };
    pageFindSessions.set(tabId, session);
    if (session.count) {
      await api.find.highlightResults({ tabId, rangeIndex: 0, noScroll: false });
    }
    const response = { query: session.query, count: session.count, index: session.index, matchData: session.matches[session.index] || null };
    await sendFindResults(tabId, response);
    return response;
  } catch {
    const error = { query: text, count: 0, index: -1, error: 'Could not search this page.' };
    await sendFindResults(tabId, error);
    return error;
  }
}
async function stepPageFind(tabId, direction) {
  const session = pageFindSessions.get(tabId);
  if (!session?.count) return null;
  session.index = (session.index + (direction < 0 ? -1 : 1) + session.count) % session.count;
  try {
    await api.find.highlightResults({ tabId, rangeIndex: session.index, noScroll: false });
  } catch {}
  const response = { query: session.query, count: session.count, index: session.index, matchData: session.matches[session.index] || null };
  await sendFindResults(tabId, response);
  return response;
}
async function clearPageFind(tabId) {
  pageFindSessions.delete(tabId);
  try {
    const [activeTab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab?.id === tabId) await api.find?.removeHighlighting();
  } catch {}
  await sendToPage({ type: 'find-exit' }, tabId);
}
function showPageToast(tabId, label) {
  const text = JSON.stringify(label);
  const code = `(() => { let node = document.getElementById('motionbridge-gesture-feedback'); if (!node) { node = document.createElement('div'); node.id = 'motionbridge-gesture-feedback'; node.setAttribute('role', 'status'); Object.assign(node.style, { position: 'fixed', zIndex: '2147483647', left: '50%', bottom: '24px', transform: 'translateX(-50%)', padding: '10px 16px', borderRadius: '12px', background: '#10251f', color: '#f1f5ef', boxShadow: '0 4px 24px #0008', font: '600 14px/1.4 system-ui,sans-serif', pointerEvents: 'none' }); document.documentElement.append(node); } node.textContent = ${text}; clearTimeout(window.__motionBridgeToastTimer); window.__motionBridgeToastTimer = setTimeout(() => node.remove(), 1600); })()`;
  api.tabs.executeScript(tabId, { code }).catch(() => {});
}
function connect(room) {
  if (activeRoom === room && socket && socket.readyState <= WebSocket.OPEN) return;
  if (socket) socket.close();
  if (peer) peer.close();
  peer = null; channel = null; iceQueue = [];
  activeRoom = room;
  api.storage.local.set({ room, connection: 'Waiting for your phone…' });
  const ws = new WebSocket(`${config.relayUrl}/room/${encodeURIComponent(room)}`);
  socket = ws;
  saveStatus('Connecting…');
  ws.addEventListener('open', () => {
    if (socket !== ws) return;
    ws.send(JSON.stringify({ type: 'hello', role: 'desktop' }));
    saveStatus('Waiting for your phone…');
  });
  ws.addEventListener('error', () => { if (socket === ws) saveStatus('Connection error'); });
  ws.addEventListener('close', () => {
    if (socket === ws && activeRoom === room) saveStatus('Disconnected');
  });
  ws.addEventListener('message', (event) => {
    if (socket !== ws) return;
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.type === 'hello' && message.role === 'phone') {
      notifyPhoneConnected();
      ws.send(JSON.stringify({ type: 'hello', role: 'desktop' }));
      return;
    }
    if (message.type === 'rtc-offer') { acceptOffer(message.description).catch(() => {}); return; }
    if (message.type === 'rtc-ice' && peer) {
      if (peer.remoteDescription) peer.addIceCandidate(message.candidate).catch(() => {});
      else iceQueue.push(message.candidate);
      return;
    }
    handleCommand(message);
  });
}
async function acceptOffer(description) {
  if (!globalThis.RTCPeerConnection) return;
  notifyPhoneConnected();
  if (peer) peer.close();
  iceQueue = [];
  const connection = new RTCPeerConnection(config.iceServers.length ? { iceServers: config.iceServers } : undefined);
  peer = connection;
  connection.ondatachannel = (event) => {
    channel = event.channel;
    channel.onmessage = (packet) => {
      try { handleCommand(JSON.parse(packet.data)); } catch {}
    };
  };
  connection.onicecandidate = ({ candidate }) => {
    if (candidate && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'rtc-ice', candidate }));
  };
  await connection.setRemoteDescription(description);
  while (iceQueue.length) await connection.addIceCandidate(iceQueue.shift());
  const answer = await connection.createAnswer();
  await connection.setLocalDescription(answer);
  if (peer === connection && socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'rtc-answer', description: connection.localDescription }));
  }
}
function handleCommand(message) {
  if (message.type === 'unpair' && message.role === 'phone') {
    saveStatus('Waiting for your phone…');
    return;
  }
  if (message.type === 'dictation-text') {
    logEvent('dictation');
    sendToPage({ type: 'dictation-text', text: String(message.text || '').slice(0, 2000) });
    return;
  }
  if (message.type === 'dictation-state') {
    sendToPage({ type: 'dictation-state', active: Boolean(message.active) });
    return;
  }
  if (message.type === 'menu') {
    logEvent('menu');
    api.tabs.query({ active: true, lastFocusedWindow: true }).then(async ([tab]) => {
      if (!tab?.id) return;
      if (pageFindSessions.has(tab.id)) await clearPageFind(tab.id);
      if (tab.url === api.runtime.getURL('newtab.html')) {
        api.runtime.sendMessage({ type: 'show-menu-overlay', tabId: tab.id });
        return;
      }
      sendToPage({ type: 'menu-overlay' }).then((shown) => {
        if (shown) return;
        const menuUrl = new URL(api.runtime.getURL('menu.html'));
        menuUrl.searchParams.set('tab', tab.id);
        api.tabs.create({ url: menuUrl.href });
      });
    });
    return;
  }
  if (!['back', 'forward', 'scroll', 'scroll-stop', 'focus', 'focus-edge', 'select'].includes(message.type)) return;
  if (message.type === 'scroll-stop') {
    sendToPage(message);
    return;
  }
  if (message.type !== 'scroll' || message.gesture || Date.now() - lastScrollLog > 1000) {
    logEvent(message.type);
    if (message.type === 'scroll') lastScrollLog = Date.now();
  }
  if (message.type === 'back' || message.type === 'forward') {
    api.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => {
      if (!tab || !tab.id) return;
      const navigate = message.type === 'back' ? api.tabs.goBack : api.tabs.goForward;
      navigate(tab.id).then(() => {
        setTimeout(() => showPageToast(tab.id, message.type === 'back' ? 'Went back' : 'Went forward'), 250);
      }).catch(() => {});
    });
    return;
  }
  if (message.type === 'focus') {
    message.feedback = message.direction === 'next' ? 'Next control' : 'Previous control';
  } else if (message.type === 'focus-edge') {
    message.feedback = message.edge === 'first' ? 'First control' : 'Last control';
  } else {
    message.feedback = message.type === 'scroll' && message.gesture ? `Scroll ${message.direction}` : '';
  }
  sendToPage(message);
}
api.runtime.onMessage.addListener((message, sender) => {
  if (message.type === 'replace-newtab-loader') {
    const loaderTab = sender.tab;
    if (!loaderTab?.id || sender.url !== api.runtime.getURL('newtab-loader.html')) return false;
    return (async () => {
      let replacementTab;
      try {
        replacementTab = await api.tabs.create({
          url: api.runtime.getURL('newtab.html'),
          active: true,
          windowId: loaderTab.windowId,
          index: loaderTab.index
        });
      } catch (error) {
        console.error('Could not create the replacement new-tab page.', error);
        return false;
      }

      try {
        await api.tabs.remove(loaderTab.id);
        return true;
      } catch (error) {
        console.error('Could not close the new-tab loader.', error);
        await api.tabs.remove(replacementTab.id).catch((cleanupError) => {
          console.error('Could not remove the replacement new-tab page.', cleanupError);
        });
        return false;
      }
    })();
  }
  if (message.type === 'connect') connect(message.room);
  if (message.type === 'find-match-step') {
    const tabId = sender.tab?.id || Number(message.tabId);
    return stepPageFind(tabId, Number(message.direction) || 1);
  }
  if (message.type === 'dictation-focus-state') {
    const sourceTabId = sender.tab?.id || Number(message.tabId);
    api.tabs.query({ active: true, lastFocusedWindow: true }).then(([activeTab]) => {
      if (sourceTabId && activeTab?.id !== sourceTabId) return;
      dictationFieldFocused = Boolean(message.focused);
      relayDictationFieldState();
    });
    return;
  }
  if (message.type === 'list-tabs') {
    return (async () => {
      const sourceTabId = Number(message.sourceTabId) || sender.tab?.id;
      const sourceTab = sourceTabId ? await api.tabs.get(sourceTabId).catch(() => null) : null;
      const currentWindowId = sourceTab?.windowId ?? sender.tab?.windowId;
      const currentTabId = sourceTab?.id ?? sender.tab?.id;
      const standaloneMenuTab = sender.tab?.url?.startsWith(api.runtime.getURL('menu.html'))
        ? sender.tab.id
        : null;
      const incognitoAllowed = await api.extension.isAllowedIncognitoAccess();
      const tabs = await api.tabs.query({});
      return tabs
        .filter((tab) => tab.id !== standaloneMenuTab)
        .filter((tab) => incognitoAllowed || !tab.incognito)
        .map((tab) => ({
          id: tab.id,
          title: tab.title || 'Untitled tab',
          windowId: tab.windowId,
          index: tab.index,
          active: currentTabId ? tab.id === currentTabId : Boolean(tab.active),
          currentWindow: currentWindowId ? tab.windowId === currentWindowId : Boolean(tab.active)
        }))
        .sort((a, b) => Number(b.currentWindow) - Number(a.currentWindow) ||
          a.windowId - b.windowId || a.index - b.index);
    })();
  }
  if (message.type === 'menu-action') {
    const action = message.action;
    return api.tabs.query({ active: true, lastFocusedWindow: true }).then(async ([tab]) => {
      const sourceTabId = Number(message.sourceTabId) || sender.tab?.id || tab?.id;
      const fallbackMenuTabId = sender.tab?.id &&
        sender.tab.url?.startsWith(api.runtime.getURL('menu.html')) ? sender.tab.id : null;
      const finishNavigation = (navigation) => Promise.resolve(navigation).finally(async () => {
        if (!fallbackMenuTabId || fallbackMenuTabId === sourceTabId) return;
        await api.tabs.remove(fallbackMenuTabId).catch(() => {});
        if (sourceTabId) await api.tabs.update(sourceTabId, { active: true }).catch(() => {});
      });
      if (action === 'first-control' || action === 'last-control') {
        return sendToPage({ type: 'focus-edge', edge: action === 'first-control' ? 'first' : 'last' }, sourceTabId);
      }
      if (action === 'find-page') return findInPage(sourceTabId, message.value);
      if (action === 'reload' && sourceTabId) return finishNavigation(api.tabs.reload(sourceTabId));
      if (action === 'new-tab') return api.tabs.create({ url: api.runtime.getURL('newtab.html') });
      if (action === 'new-window') return api.windows.create({ url: api.runtime.getURL('newtab.html') });
      if (action === 'private-window') {
        try {
          if (!await api.extension.isAllowedIncognitoAccess()) {
            return { ok: false, error: 'Allow MotionBridge in private windows in your browser extension settings, then try again.' };
          }
          await api.windows.create({ url: api.runtime.getURL('newtab.html'), incognito: true });
          return { ok: true };
        } catch {
          return { ok: false, error: 'Could not open a private window. Check MotionBridge private-window access and try again.' };
        }
      }
      if (action === 'close-tab' && sourceTabId) return api.tabs.remove(sourceTabId);
      if (action === 'open-link' && typeof message.value === 'string') {
        try {
          const url = new URL(message.value);
          if (url.protocol === 'http:' || url.protocol === 'https:') return api.tabs.create({ url: url.href });
        } catch {}
        return;
      }
      if (action === 'switch-tab') {
        const targetTabId = Number(message.targetTabId);
        if (!Number.isInteger(targetTabId)) return;
        const targetTab = await api.tabs.get(targetTabId);
        await api.tabs.update(targetTabId, { active: true });
        if (fallbackMenuTabId && fallbackMenuTabId !== targetTabId) {
          await api.tabs.remove(fallbackMenuTabId).catch(() => {});
        }
        return api.windows.update(targetTab.windowId, { focused: true });
      }
      if (action === 'bookmark') {
        return api.tabs.get(sourceTabId).then((sourceTab) => {
          if (sourceTab?.url && /^https?:/i.test(sourceTab.url)) {
            return api.bookmarks.create({ title: sourceTab.title || sourceTab.url, url: sourceTab.url });
          }
        });
      }
      if (action === 'address' && typeof message.value === 'string') {
        let value = message.value.trim();
        if (!value) return;
        const targetTabId = sourceTabId;
        const isWebUrl = /^https?:\/\//i.test(value);
        const looksLikeHost = /^(localhost|(?:\d{1,3}\.){3}\d{1,3}|[\w-]+(?:\.[\w-]+)+)(:\d+)?(?:\/\S*)?$/i.test(value);
        if (!isWebUrl && !looksLikeHost) {
          const searchOptions = { text: value };
          if (targetTabId) searchOptions.tabId = targetTabId;
          return api.search.query(searchOptions);
        }
        if (!isWebUrl) value = `https://${value}`;
        let url;
        try { url = new URL(value); } catch { return; }
        if (!['http:', 'https:'].includes(url.protocol)) return;
        if (message.replaceTab && targetTabId) return api.tabs.update(targetTabId, { url: url.href });
        return api.tabs.create({ url: url.href });
      }
    }).catch(() => {});
  }
  if (message.type === 'open-link') {
    try {
      const url = new URL(message.url);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        if (message.replaceTab && sender.tab?.id) api.tabs.update(sender.tab.id, { url: url.href });
        else api.tabs.create({ url: url.href });
      }
    } catch {}
  }
  if (message.type === 'menu') handleCommand(message);
  if (message.type === 'dictation-text') handleCommand(message);
});
api.tabs.onActivated.addListener(({ tabId }) => refreshDictationFieldState(tabId));
api.tabs.query({ active: true, lastFocusedWindow: true }).then(([tab]) => {
  if (tab?.id) refreshDictationFieldState(tab.id);
});
api.storage.local.get('room').then(({ room }) => {
  if (room && /^[A-Z0-9]{6,10}$/i.test(room)) connect(room);
});
