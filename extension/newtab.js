const api = globalThis.browser || globalThis.chrome;
const PHONE_PAGE = 'https://motionbridge.steven-nyman.workers.dev/';
const pairingDetails = document.querySelector('#phone-pairing');
let room = '';

function makeRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => alphabet[byte & 31]).join('');
}

function updatePairingView(connection = '') {
  const connected = connection === 'Phone connected';
  document.querySelector('#phone-status').textContent = connected
    ? 'Phone connected'
    : connection === 'Disconnected'
      ? 'Phone disconnected'
      : connection === 'Connection error'
        ? 'Phone connection unavailable'
        : room ? 'Waiting for phone' : 'Phone not connected';
  pairingDetails.hidden = connected;
  if (!pairingDetails.open || !room) return;
  const url = new URL(PHONE_PAGE);
  url.searchParams.set('room', room);
  document.querySelector('#pairing-qr').innerHTML = MotionBridgeQr.makeQr(url.href);
  document.querySelector('#pairing-code').textContent = room;
}

async function refreshConnection() {
  const data = await api.storage.local.get(['room', 'connection']);
  room = data.room || '';
  updatePairingView(data.connection || '');
}

pairingDetails.addEventListener('toggle', async () => {
  if (!pairingDetails.open) return;
  if (!room) room = makeRoomCode();
  updatePairingView();
  try {
    await api.runtime.sendMessage({ type: 'connect', room });
  } catch {
    document.querySelector('#phone-status').textContent = 'Could not start phone connection';
  }
});

api.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.room || changes.connection)) refreshConnection();
});
refreshConnection();

document.querySelector('#address-form').addEventListener('submit', (event) => {
  event.preventDefault();
  api.runtime.sendMessage({ type: 'menu-action', action: 'address', value: document.querySelector('#address').value, replaceTab: true });
});
