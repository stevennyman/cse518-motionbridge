const status = document.querySelector('#status');
const metrics = document.querySelector('#metrics');
const api = globalThis.browser || globalThis.chrome;
const PHONE_PAGE = 'https://motionbridge.steven-nyman.workers.dev/';
let activeRoom = '';
let initialized = false;
let closeTimer = null;
let dismissEligible = false;
let closeAttempts = 0;
const popupOpenedAt = Date.now();

function maybeDismiss(room, at) {
  if (!dismissEligible || room !== activeRoom || at <= popupOpenedAt || closeTimer !== null) return;
  closeAttempts = 0;
  const tryClose = () => {
    closeTimer = null;
    if (!dismissEligible || room !== activeRoom) return;
    closeAttempts += 1;
    window.close();
    // Some Firefox builds defer closing extension popups while they are
    // processing storage updates. Retry briefly if the popup remains alive.
    if (closeAttempts < 8) closeTimer = setTimeout(tryClose, 250);
  };
  closeTimer = setTimeout(tryClose, 150);
}
function showStatus(message, connectionAt = 0, room = '') {
  const friendly = {
    'Connection error': 'Could not connect. Check the internet and try again.',
    'Connecting…': 'Getting ready…',
    'Disconnected': 'The phone disconnected.'
  };
  status.textContent = friendly[message] || message;
  if (message === 'Phone connected') maybeDismiss(room, connectionAt);
}
function makeRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => alphabet[byte & 31]).join('');
}
document.querySelector('#tutorial').addEventListener('click', () => {
  api.tabs.create({ url: api.runtime.getURL('tutorial.html') });
});
async function activateRoom(code) {
  activeRoom = code;
  dismissEligible = true;
  const url = new URL(PHONE_PAGE);
  url.searchParams.set('room', code);
  document.querySelector('#qr').innerHTML = MotionBridgeQr.makeQr(url.href);
  document.querySelector('#room-label').textContent = code;
  document.querySelector('#pairing').hidden = false;
  showStatus('Waiting for your phone…');
  await api.runtime.sendMessage({ type: 'connect', room: code });
}
async function refresh() {
  const data = await api.storage.local.get(['events', 'room', 'connection']);
  if (!initialized) {
    initialized = true;
    if (!data.room) await activateRoom(makeRoomCode());
  }
  // If the popup opens during an in-progress connection, close it when that
  // pairing finishes. A session that was already connected stays open when
  // the user reopens the toolbar popup later.
  if (data.room && data.connection !== 'Phone connected') dismissEligible = true;
  const reconnect = Boolean(data.room && !activeRoom);
  if (data.room && data.room !== activeRoom) {
    activeRoom = data.room;
    const url = new URL(PHONE_PAGE);
    url.searchParams.set('room', activeRoom);
    document.querySelector('#qr').innerHTML = MotionBridgeQr.makeQr(url.href);
    document.querySelector('#room-label').textContent = activeRoom;
    document.querySelector('#pairing').hidden = false;
  }
  if (reconnect) api.runtime.sendMessage({ type: 'connect', room: data.room });
  if (data.connection && data.room === activeRoom) showStatus(data.connection, data.connectionAt, data.room);
  const events = data.events || [];
  const counts = events.reduce((acc, event) => { acc[event.type] = (acc[event.type] || 0) + 1; return acc; }, {});
  metrics.textContent = events.length ? `${events.length} events · ${Object.entries(counts).map(([k,v]) => `${k}: ${v}`).join(' · ')}` : 'No events recorded';
}
document.querySelector('#pair').addEventListener('click', () => {
  document.querySelector('.options').open = false;
  activateRoom(makeRoomCode());
});
document.querySelector('#copy-phone-url').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(PHONE_PAGE);
    showStatus('Phone page address copied.');
  } catch {
    showStatus(PHONE_PAGE);
  }
});
document.querySelector('#export').addEventListener('click', async () => {
  const { events = [] } = await api.storage.local.get('events');
  const blob = new Blob([JSON.stringify(events, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'motionbridge-events.json'; a.click(); URL.revokeObjectURL(url);
});
document.querySelector('#clear').addEventListener('click', async () => { await api.storage.local.set({ events: [] }); refresh(); });
api.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.connection || changes.events || changes.room)) refresh();
});
api.runtime.onMessage.addListener((message) => {
  if (message.type === 'phone-connected' && message.room === activeRoom) {
    showStatus('Phone connected');
    maybeDismiss(message.room, message.at);
  }
});
refresh();
