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
  hostIps: $('hostIps'),
  btnJoinAudio: $('btnJoinAudio'),
  btnJoinVideo: $('btnJoinVideo'),
  btnScreenShare: $('btnScreenShare'),
  btnMicToggle: $('btnMicToggle'),
  btnVideoToggle: $('btnVideoToggle'),
  btnHangUp: $('btnHangUp'),
  videoContainer: $('videoContainer'),
  incomingCallAlert: $('incomingCallAlert'),
  callerName: $('callerName'),
  btnAcceptVideo: $('btnAcceptVideo'),
  btnAcceptAudio: $('btnAcceptAudio'),
  btnDecline: $('btnDecline')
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
  if (!on) {
    els.btnJoinAudio.disabled = true;
    els.btnJoinVideo.disabled = true;
    els.btnScreenShare.disabled = true;
    els.btnHangUp.disabled = true;
    if (typeof stopMedia === 'function') stopMedia();
  } else {
    els.btnJoinAudio.disabled = false;
    els.btnJoinVideo.disabled = false;
    els.btnScreenShare.disabled = false;
  }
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

const myClientId = Math.random().toString(36).slice(2, 10);
let localStream = null;
let localRecorder = null;
let localRecorderMimeType = '';
let callActive = false;
let ringInterval = null;
let audioCtx = null;
let activeCallerId = null;
const remoteTcpMedia = new Map();

function chooseRecorderMimeType(video) {
  const candidates = video
    ? ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8', 'video/webm']
    : ['audio/webm;codecs=opus', 'audio/webm'];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

function uint8ToBase64(uint8) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < uint8.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, uint8.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUint8(base64) {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function createTcpMediaElement(id, mediaType) {
  const video = document.createElement('video');
  video.id = 'tcpvid-' + id;
  video.autoplay = true;
  video.playsInline = true;
  video.controls = false;
  const mediaSource = new MediaSource();
  video.src = URL.createObjectURL(mediaSource);
  els.videoContainer.appendChild(video);

  const entry = { mediaSource, sourceBuffer: null, queue: [] };
  remoteTcpMedia.set(id, entry);

  mediaSource.addEventListener('sourceopen', () => {
    try {
      entry.sourceBuffer = mediaSource.addSourceBuffer(mediaType);
      entry.sourceBuffer.mode = 'sequence';
      entry.sourceBuffer.addEventListener('updateend', () => {
        if (entry.queue.length > 0 && !entry.sourceBuffer.updating) {
          entry.sourceBuffer.appendBuffer(entry.queue.shift());
        }
      });
    } catch (err) {
      console.error('Could not create TCP media source buffer', err);
    }
  }, { once: true });

  els.videoContainer.hidden = false;
  return entry;
}

function appendTcpMediaChunk(id, mediaType, base64) {
  const entry = remoteTcpMedia.get(id) || createTcpMediaElement(id, mediaType);
  const chunk = base64ToUint8(base64);
  if (!entry.sourceBuffer || entry.sourceBuffer.updating || entry.queue.length > 0) {
    entry.queue.push(chunk);
  } else {
    try {
      entry.sourceBuffer.appendBuffer(chunk);
    } catch (err) {
      console.error('TCP media append failed', err);
      entry.queue.push(chunk);
    }
  }
}

function removeTcpMedia(id) {
  const entry = remoteTcpMedia.get(id);
  if (!entry) return;
  const el = document.getElementById('tcpvid-' + id);
  if (el) el.remove();
  remoteTcpMedia.delete(id);
  if (els.videoContainer.childElementCount === 0) {
    els.videoContainer.hidden = true;
  }
}

function startTcpMediaRecording(video) {
  const mimeType = chooseRecorderMimeType(video);
  if (!mimeType) {
    els.status.textContent = 'Media recording not supported in this browser.';
    return;
  }

  localRecorderMimeType = mimeType;
  try {
    localRecorder = new MediaRecorder(localStream, { mimeType });
  } catch (err) {
    els.status.textContent = 'Media recorder failed: ' + err.message;
    return;
  }

  localRecorder.ondataavailable = async (event) => {
    if (!event.data || event.data.size === 0 || !callActive) return;
    try {
      const buffer = await event.data.arrayBuffer();
      const base64 = uint8ToBase64(new Uint8Array(buffer));
      wifiChat.sendLine({
        action: 'media_chunk',
        clientId: myClientId,
        mediaType: localRecorderMimeType,
        data: base64
      });
    } catch (err) {
      console.error('Failed to encode media chunk', err);
    }
  };

  localRecorder.start(250);
}

function stopTcpMediaRecording() {
  if (localRecorder && localRecorder.state !== 'inactive') {
    localRecorder.stop();
  }
  localRecorder = null;
  localRecorderMimeType = '';
}

function playRing() {
  if (ringInterval) return;
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  
  if (audioCtx.state === 'suspended') {
    audioCtx.resume();
  }

  ringInterval = setInterval(() => {
    try {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.frequency.setValueAtTime(440, audioCtx.currentTime);
      osc.frequency.setValueAtTime(480, audioCtx.currentTime + 0.5);
      gain.gain.setValueAtTime(0.1, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 1);
      osc.start();
      osc.stop(audioCtx.currentTime + 1);
    } catch(e) {}
  }, 2000);
}

function stopRing() {
  if (ringInterval) {
    clearInterval(ringInterval);
    ringInterval = null;
  }
}

function showIncomingCall(callerNameText, callerId) {
  activeCallerId = callerId;
  els.callerName.textContent = callerNameText || 'Guest';
  els.incomingCallAlert.hidden = false;
  playRing();
}

function hideIncomingCall() {
  activeCallerId = null;
  els.incomingCallAlert.hidden = true;
  stopRing();
}
const peerConnections = new Map();
const pendingCandidates = new Map();
const rtcConfig = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

async function startMedia(video, isInitiating = false) {
  try {
    localStream = await navigator.mediaDevices.getUserMedia({ video, audio: true });
    els.videoContainer.hidden = false;
    addVideo(myClientId, localStream, true);
    
    callActive = !isInitiating;
    startTcpMediaRecording(video);

    els.btnJoinAudio.disabled = true;
    els.btnJoinVideo.disabled = true;
    els.btnScreenShare.disabled = true;
    els.btnHangUp.disabled = false;

    updateMediaButtons();
    hideIncomingCall();
    if (isInitiating) {
      wifiChat.sendLine({ action: 'call_ring', clientId: myClientId, user: displayName() });
    } else {
      wifiChat.sendLine({ action: 'call_accept', clientId: myClientId, user: displayName(), mediaType: video ? 'video' : 'audio' });
    }
  } catch (e) {
    els.status.textContent = 'Media error: ' + e.message;
  }
}

async function startScreenShare(isInitiating = false) {
  try {
    localStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    els.videoContainer.hidden = false;
    addVideo(myClientId, localStream, true); 
    
    callActive = !isInitiating;
    startTcpMediaRecording(true);

    els.btnJoinAudio.disabled = true;
    els.btnJoinVideo.disabled = true;
    els.btnScreenShare.disabled = true;
    els.btnHangUp.disabled = false;

    updateMediaButtons();
    const tracks = localStream.getVideoTracks();
    if (tracks.length > 0) {
      tracks[0].onended = () => stopMedia();
    }

    hideIncomingCall();
    if (isInitiating) {
      wifiChat.sendLine({ action: 'call_ring', clientId: myClientId, user: displayName() });
    } else {
      wifiChat.sendLine({ action: 'call_accept', clientId: myClientId, user: displayName(), mediaType: 'video' });
    }
  } catch (e) {
    els.status.textContent = 'Screen share error: ' + e.message;
  }
}

function stopMedia() {
  if (localStream) {
    localStream.getTracks().forEach(t => t.stop());
    localStream = null;
  }
  stopTcpMediaRecording();
  callActive = false;

  els.videoContainer.innerHTML = '';
  els.videoContainer.hidden = true;
  for (const pc of peerConnections.values()) {
    pc.close();
  }
  peerConnections.clear();
  pendingCandidates.clear();
  
  els.btnJoinAudio.disabled = false;
  els.btnJoinVideo.disabled = false;
  els.btnScreenShare.disabled = false;
  els.btnHangUp.disabled = true;

  updateMediaButtons();
  wifiChat.sendLine({ action: 'media_stop', clientId: myClientId });
  wifiChat.sendLine({ action: 'call_leave', clientId: myClientId });
}

function updateMediaButtons() {
  const hasStream = !!localStream;
  const audioTracks = localStream?.getAudioTracks() || [];
  const videoTracks = localStream?.getVideoTracks() || [];
  const audioEnabled = audioTracks.some((track) => track.enabled);
  const videoEnabled = videoTracks.some((track) => track.enabled);

  els.btnMicToggle.disabled = !hasStream || audioTracks.length === 0;
  els.btnVideoToggle.disabled = !hasStream || videoTracks.length === 0;
  els.btnMicToggle.textContent = audioEnabled ? 'Mic On' : 'Mic Off';
  els.btnVideoToggle.textContent = videoEnabled ? 'Video On' : 'Video Off';
  els.btnMicToggle.className = audioEnabled ? 'primary' : 'ghost';
  els.btnVideoToggle.className = videoEnabled ? 'primary' : 'ghost';
}

function toggleMic() {
  if (!localStream) return;
  const tracks = localStream.getAudioTracks();
  if (!tracks.length) return;
  const enable = !tracks.some((track) => track.enabled);
  tracks.forEach((track) => { track.enabled = enable; });
  updateMediaButtons();
}

function toggleVideo() {
  if (!localStream) return;
  const tracks = localStream.getVideoTracks();
  if (!tracks.length) return;
  const enable = !tracks.some((track) => track.enabled);
  tracks.forEach((track) => { track.enabled = enable; });
  updateMediaButtons();
}

function addVideo(id, stream, muted = false) {
  let vid = document.getElementById('vid-' + id);
  if (!vid) {
    vid = document.createElement('video');
    vid.id = 'vid-' + id;
    vid.autoplay = true;
    vid.playsInline = true;
    if (muted) vid.muted = true;
    els.videoContainer.appendChild(vid);
  }
  vid.srcObject = stream;
}

function removeVideo(id) {
  const vid = document.getElementById('vid-' + id);
  if (vid) vid.remove();
  if (els.videoContainer.childElementCount === 0) {
    els.videoContainer.hidden = true;
  }
}

async function createPeerConnection(remoteId, isInitiator) {
  if (peerConnections.has(remoteId)) return peerConnections.get(remoteId);
  const pc = new RTCPeerConnection(rtcConfig);
  peerConnections.set(remoteId, pc);
  pendingCandidates.set(remoteId, []);

  pc.onicecandidate = (e) => {
    if (e.candidate) {
      wifiChat.sendLine({ action: 'signal', from: myClientId, to: remoteId, data: { candidate: e.candidate }});
    }
  };

  pc.ontrack = (e) => {
    addVideo(remoteId, e.streams[0]);
    els.videoContainer.hidden = false;
  };

  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed' || pc.connectionState === 'closed') {
      removeVideo(remoteId);
      pc.close();
      peerConnections.delete(remoteId);
      pendingCandidates.delete(remoteId);
    }
  };

  if (localStream) {
    localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
  }

  if (isInitiator) {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    wifiChat.sendLine({ action: 'signal', from: myClientId, to: remoteId, data: { sdp: pc.localDescription }});
  }

  return pc;
}

async function handleSignal(fromId, data) {
  let pc = peerConnections.get(fromId);
  if (!pc) {
    if (!localStream) return; 
    pc = await createPeerConnection(fromId, false);
  }

  if (data.sdp) {
    await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
    
    const queue = pendingCandidates.get(fromId) || [];
    for (const c of queue) {
      try { await pc.addIceCandidate(new RTCIceCandidate(c)); } catch (ignore) {}
    }
    pendingCandidates.delete(fromId);

    if (data.sdp.type === 'offer') {
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      wifiChat.sendLine({ action: 'signal', from: myClientId, to: fromId, data: { sdp: pc.localDescription }});
    }
  } else if (data.candidate) {
    if (pc.remoteDescription && pc.remoteDescription.type) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
      } catch (ignore) {}
    } else {
      if (!pendingCandidates.has(fromId)) pendingCandidates.set(fromId, []);
      pendingCandidates.get(fromId).push(data.candidate);
    }
  }
}

function wireUi() {
  loadName();
  updateMediaButtons();
  els.username.addEventListener('change', saveName);

  wifiChat.onStatus((msg) => {
    els.status.textContent = msg;
  });

  wifiChat.onChatLine(async (line) => {
    const obj = parseLine(line);
    if (!obj) return;
    
    if (obj.action === 'call_ring') {
      if (obj.clientId !== myClientId) {
        if (localStream) {
          createPeerConnection(obj.clientId, true);
        } else {
          showIncomingCall(obj.user, obj.clientId);
        }
      }
      return;
    } else if (obj.action === 'call_accept') {
      if (obj.clientId !== myClientId) {
        callActive = true;
      }
      return;
    } else if (obj.action === 'media_chunk') {
      if (obj.clientId !== myClientId) {
        appendTcpMediaChunk(obj.clientId, obj.mediaType, obj.data);
      }
      return;
    } else if (obj.action === 'media_stop') {
      if (obj.clientId !== myClientId) {
        removeTcpMedia(obj.clientId);
      }
      return;
    } else if (obj.action === 'call_leave') {
      if (obj.clientId === activeCallerId) {
        hideIncomingCall();
      }
      removeVideo(obj.clientId);
      removeTcpMedia(obj.clientId);
      if (peerConnections.has(obj.clientId)) {
        peerConnections.get(obj.clientId).close();
        peerConnections.delete(obj.clientId);
      }
      return;
    } else if (obj.action === 'signal') {
      if (obj.to !== myClientId) return;
      await handleSignal(obj.from, obj.data);
      return;
    }

    appendMessage(obj);
  });

  els.btnJoinAudio.addEventListener('click', () => startMedia(false, true));
  els.btnJoinVideo.addEventListener('click', () => startMedia(true, true));
  els.btnScreenShare.addEventListener('click', () => startScreenShare(true));
  els.btnHangUp.addEventListener('click', () => stopMedia());

  els.btnAcceptVideo.addEventListener('click', () => startMedia(true, false));
  els.btnAcceptAudio.addEventListener('click', () => startMedia(false, false));
  els.btnDecline.addEventListener('click', () => hideIncomingCall());
  els.btnMicToggle.addEventListener('click', () => toggleMic());
  els.btnVideoToggle.addEventListener('click', () => toggleVideo());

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
