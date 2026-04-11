const $ = (id) => document.getElementById(id);

const els = {
  username: $('username'),
  port: $('port'),
  btnHost: $('btnHost'),
  btnStopHost: $('btnStopHost'),
  btnJoin: $('btnJoin'),
  btnDisconnect: $('btnDisconnect'),
  joinHost: $('joinHost'),
  messages: $('messages'),
  formSend: $('formSend'),
  inputMsg: $('inputMsg'),
  btnSend: $('btnSend'),
  status: $('status'),
  hostIps: $('hostIps')
};

const STORAGE_NAME = 'wifi-chat-username';

function loadName() {
  try {
    const v = localStorage.getItem(STORAGE_NAME);
    if (v) els.username.value = v;
  } catch (_) {}
}

function saveName() {
  try {
    localStorage.setItem(STORAGE_NAME, els.username.value.trim() || 'Guest');
  } catch (_) {}
}

function displayName() {
  const n = els.username.value.trim();
  return n || 'Guest';
}

function setComposerEnabled(on) {
  els.inputMsg.disabled = !on;
  els.btnSend.disabled = !on;
}

function appendMessage(obj) {
  const sender = (obj.user || '').trim() || 'Guest';
  const mine = sender === displayName();
  const div = document.createElement('div');
  div.className = mine ? 'msg msg--mine' : 'msg msg--other';

  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  const who = document.createElement('span');
  who.className = 'who';
  who.textContent = mine ? 'You' : sender;
  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = new Date(obj.ts || Date.now()).toLocaleTimeString();
  meta.appendChild(who);
  meta.appendChild(time);

  const text = document.createElement('div');
  text.className = 'msg-text';
  text.textContent = obj.text || '';

  div.appendChild(meta);
  div.appendChild(text);
  els.messages.appendChild(div);
  els.messages.scrollTop = els.messages.scrollHeight;
}

function parseLine(line) {
  try {
    return JSON.parse(line);
  } catch {
    return { user: '…', text: line, ts: Date.now() };
  }
}

function wireUi() {
  loadName();
  els.username.addEventListener('change', saveName);

  wifiChat.onStatus((msg) => {
    els.status.textContent = msg;
  });

  wifiChat.onChatLine((line) => {
    appendMessage(parseLine(line));
  });

  els.btnHost.addEventListener('click', async () => {
    saveName();
    const port = Number(els.port.value) || 37500;
    els.btnHost.disabled = true;
    const res = await wifiChat.serverStart(port);
    els.btnHost.disabled = false;
    if (!res.ok) {
      els.status.textContent = res.error || 'Could not start server.';
      return;
    }
    els.btnStopHost.disabled = false;
    els.btnJoin.disabled = true;
    els.joinHost.disabled = true;
    setComposerEnabled(true);
    const addrs = res.addresses || [];
    if (addrs.length) {
      els.hostIps.hidden = false;
      els.hostIps.innerHTML =
        '<strong>Your IPs</strong><br />' +
        addrs.map((a) => `${a.address} <span style="opacity:.75">(${a.name})</span>`).join('<br />');
    } else {
      els.hostIps.hidden = true;
    }
  });

  els.btnStopHost.addEventListener('click', async () => {
    await wifiChat.serverStop();
    els.btnStopHost.disabled = true;
    els.btnJoin.disabled = false;
    els.joinHost.disabled = false;
    els.hostIps.hidden = true;
    setComposerEnabled(false);
  });

  els.btnJoin.addEventListener('click', async () => {
    saveName();
    const host = els.joinHost.value.trim();
    const port = Number(els.port.value) || 37500;
    els.btnJoin.disabled = true;
    const res = await wifiChat.clientConnect(host, port);
    els.btnJoin.disabled = false;
    if (!res.ok) {
      els.status.textContent = res.error || 'Could not connect.';
      return;
    }
    els.btnDisconnect.disabled = false;
    els.btnHost.disabled = true;
    els.btnStopHost.disabled = true;
    els.port.disabled = true;
    setComposerEnabled(true);
  });

  els.btnDisconnect.addEventListener('click', async () => {
    await wifiChat.clientDisconnect();
    els.btnDisconnect.disabled = true;
    els.btnHost.disabled = false;
    els.port.disabled = false;
    setComposerEnabled(false);
  });

  els.formSend.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = els.inputMsg.value.trim();
    if (!text) return;
    const payload = { user: displayName(), text, ts: Date.now() };
    const res = await wifiChat.sendLine(payload);
    if (!res.ok) {
      els.status.textContent = res.error || 'Send failed.';
      return;
    }
    els.inputMsg.value = '';
  });
}

wireUi();
