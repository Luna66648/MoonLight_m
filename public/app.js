'use strict';

const $ = id => document.getElementById(id);

const STICKERS = ['🌙', '🌕', '🌗', '🌑', '⭐', '✨', '🌟', '💫', '🚀', '🛸', '🌌', '🪐', '☄️', '👽', '🌠', '🔥'];

const state = {
  me: null,
  users: [],
  chats: [],
  online: new Set(),
  activeId: null,
  messages: [],
  pendingFile: null,
  authMode: 'login',
  es: null,
  packs: [],
  packId: 'emoji',
};

const profile = { user: null, isMe: false };
const verify = { phone: '', demo: false, timer: null };
const readTimers = {};

/* ---------- мелкие помощники ---------- */

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

const initials = name => name.trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();

function gradientFor(name) {
  let hue = 0;
  for (const ch of name) hue = (hue * 31 + ch.codePointAt(0)) % 360;
  return `linear-gradient(140deg, hsl(${hue} 72% 58%), hsl(${(hue + 55) % 360} 70% 44%))`;
}

function moonSvg(on) {
  return on
    ? '<svg class="moon on" viewBox="0 0 24 24" width="14" height="14" aria-label="в сети"><circle cx="12" cy="12" r="6.2" fill="#ffe9ae"/><circle cx="12" cy="12" r="10.5" fill="none" stroke="rgba(255,233,174,.3)"/><circle cx="12" cy="12" r="18" fill="rgba(255,233,174,.1)"/></svg>'
    : '<svg class="moon" viewBox="0 0 24 24" width="14" height="14" aria-label="не в сети"><path d="M15 3.4A8.8 8.8 0 1 0 20.6 15 9.2 9.2 0 0 1 15 3.4Z" fill="#c3cbf0"/></svg>';
}

function avatarUrl(avatarId) {
  return `/api/avatar/${avatarId}`;
}

function paintAvatar(node, name, avatarId, userId) {
  const hasImage = !!avatarId && !!userId;
  node.classList.toggle('has-img', hasImage);
  node.textContent = hasImage ? '' : (initials(name) || '?');
  node.style.background = gradientFor(name);
  node.style.backgroundSize = hasImage ? 'cover' : '';
  node.style.backgroundPosition = hasImage ? 'center' : '';
  node.style.backgroundImage = hasImage ? `url("${avatarUrl(avatarId)}")` : '';
}

function avatarNode(user, online) {
  const box = el('div', 'avatar');
  paintAvatar(box, user.name, user.avatar, user.id);
  if (online !== undefined) {
    const dot = el('span', 'presence' + (online ? ' on' : ''));
    dot.innerHTML = moonSvg(online);
    box.append(dot);
  }
  return box;
}

function avatarForChat(chat) {
  if (chat.type === 'direct') {
    return otherUser(chat) || { id: '', name: chatTitle(chat), avatar: null };
  }
  return { id: chat.id, name: chatAvatarName(chat), avatar: chat.avatar || null };
}

const pad = n => String(n).padStart(2, '0');
const fmtTime = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

function dayKey(ts) { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }

function dayLabel(ts) {
  const d = new Date(ts);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86400000);
  if (dayKey(ts) === dayKey(today.getTime())) return 'Сегодня';
  if (dayKey(ts) === dayKey(yesterday.getTime())) return 'Вчера';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

function fmtListTime(ts) {
  const d = new Date(ts);
  if (dayKey(ts) === dayKey(Date.now())) return fmtTime(ts);
  if (dayKey(ts) === dayKey(Date.now() - 86400000)) return 'вчера';
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
}

function fmtSize(bytes) {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1)} МБ`;
}

let toastTimer = null;
function toast(message) {
  const box = $('toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 4000);
}

async function api(url, body) {
  const options = body === undefined
    ? { credentials: 'same-origin' }
    : {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      };
  const res = await fetch(url, options);
  let data = {};
  try { data = await res.json(); } catch { /* пустой ответ */ }
  if (!res.ok) {
    const err = new Error(data.error || 'Не удалось связаться с сервером');
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ---------- вход ---------- */

function setAuthMode(mode) {
  state.authMode = mode;
  const register = mode === 'register';
  $('phoneField').hidden = !register;
  $('authPhone').required = register;
  $('authNameLabel').textContent = register ? 'Позывной' : 'Телефон или позывной';
  $('authName').placeholder = register ? 'например, Звездочёт' : '+7 900 000-00-00 или позывной';
  $('authName').autocomplete = register ? 'nickname' : 'username';
  $('authHint').textContent = register
    ? 'Номер нужен как логин — SMS-код не отправляется.'
    : 'Вход по номеру телефона или позывному.';
  $('authToggle').textContent = register ? 'Уже есть аккаунт? Войти' : 'Нет аккаунта? Создать';
  $('authSubmit').textContent = register ? 'Создать аккаунт' : 'Войти';
  $('authPass').autocomplete = register ? 'new-password' : 'current-password';
  $('authError').textContent = '';
}

$('authToggle').addEventListener('click', () => setAuthMode(state.authMode === 'login' ? 'register' : 'login'));

function startResendCountdown(seconds) {
  clearInterval(verify.timer);
  let left = Math.max(0, Math.ceil(seconds));
  const button = $('resendBtn');
  const tick = () => {
    if (left <= 0) {
      clearInterval(verify.timer);
      button.disabled = false;
      button.textContent = 'Отправить код ещё раз';
      return;
    }
    button.disabled = true;
    button.textContent = `Отправить заново через ${left} с`;
    left -= 1;
  };
  tick();
  if (left > 0) verify.timer = setInterval(tick, 1000);
}

function showCodeStep(phone, demo, retryIn, demoCode, tgLink, via) {
  verify.phone = phone;
  verify.demo = demo;
  $('authFields').hidden = true;
  $('codeStep').hidden = false;
  $('authToggle').hidden = true;
  $('authError').textContent = '';
  const link = $('tgLink');
  link.hidden = !tgLink;
  if (tgLink) link.href = tgLink;
  $('codeHint').textContent = demo
    ? 'SMS-провайдер не подключён, поэтому код показан прямо здесь (демо-режим).'
    : via === 'telegram'
      ? 'Код отправлен в Telegram — введите его здесь.'
      : tgLink
        ? 'Откройте Telegram, нажмите Start — код придёт в чат.'
        : `Код отправлен на ${phone}. Действует 5 минут.`;
  $('demoCode').hidden = !demoCode;
  $('demoCode').textContent = demoCode ? 'Демо-код: ' + demoCode : '';
  $('authCode').value = '';
  $('authCode').focus();
  startResendCountdown(retryIn || 60);
}

function showAuthForm() {
  clearInterval(verify.timer);
  verify.phone = '';
  $('codeStep').hidden = true;
  $('authFields').hidden = false;
  $('authToggle').hidden = false;
  $('authError').textContent = '';
  $('authName').focus();
}

async function verifyCode() {
  const code = $('authCode').value.replace(/\D/g, '');
  if (code.length !== 6) { $('authError').textContent = 'Введите 6 цифр из SMS'; return; }
  const button = $('verifyBtn');
  button.disabled = true;
  $('authError').textContent = '';
  try {
    const { user } = await api('/api/register/verify', { phone: verify.phone, code });
    await enterApp(user);
  } catch (err) {
    $('authError').textContent = err.message;
  } finally {
    button.disabled = false;
  }
}

$('verifyBtn').addEventListener('click', verifyCode);
$('backToForm').addEventListener('click', showAuthForm);
$('authCode').addEventListener('input', event => {
  event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6);
});

$('resendBtn').addEventListener('click', async () => {
  if ($('resendBtn').disabled || !verify.phone) return;
  try {
    const result = await api('/api/register/code', { phone: verify.phone });
    showCodeStep(result.phone, result.demo, result.retryIn, result.demoCode, result.tgLink, result.via);
  } catch (err) {
    $('authError').textContent = err.message;
  }
});

$('authForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!$('codeStep').hidden) { verifyCode(); return; }

  const name = $('authName').value.trim();
  const phone = $('authPhone').value.trim();
  const password = $('authPass').value;
  $('authError').textContent = '';

  const register = state.authMode === 'register';
  if (!name) { $('authError').textContent = register ? 'Введите позывной' : 'Введите телефон или позывной'; return; }
  if (register && !phone) { $('authError').textContent = 'Введите номер телефона'; return; }
  if (!password) { $('authError').textContent = 'Введите код доступа'; return; }

  const button = $('authSubmit');
  button.disabled = true;
  try {
    if (register) {
      const result = await api('/api/register', { name, phone, password });
      showCodeStep(result.phone, result.demo, result.retryIn, result.demoCode, result.tgLink, result.via);
    } else {
      const { user } = await api('/api/login', { login: name, password });
      await enterApp(user);
    }
  } catch (err) {
    $('authError').textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

/* ---------- приложение ---------- */

function paintMe() {
  $('meName').textContent = state.me.name;
  paintAvatar($('meAvatar'), state.me.name, state.me.avatar, state.me.id);
  $('meMoon').innerHTML = moonSvg(true);
}

async function enterApp(user) {
  state.me = user;
  $('authScreen').hidden = true;
  $('appScreen').hidden = false;
  paintMe();
  connect();
  await refresh();
  loadPacks();
}

let callSession = null;
let incomingCall = null;
let incomingEl = null;
let pendingIce = [];

function callBar(label) {
  const bar = el('div', 'call-bar');
  bar.style.cssText = 'position:fixed;left:50%;bottom:92px;transform:translateX(-50%);display:flex;gap:12px;align-items:center;padding:10px 14px;border-radius:14px;background:#171a21;border:1px solid #2a2e38;z-index:60;color:#e6e7ec;font-size:14px';
  const text = el('span', null, label);
  const stop = el('button', 'secondary small', 'Завершить');
  stop.type = 'button';
  stop.addEventListener('click', () => endCall(false));
  bar.append(text, stop);
  document.body.append(bar);
  return { bar, text };
}

async function startCall() {
  if (callSession || !state.activeId || !state.activeId.startsWith('d:')) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    toast('Нет доступа к микрофону');
    return;
  }
  try {
    const { call } = await api('/api/calls', { chatId: state.activeId });
    setupCall(call, 'caller', stream);
    callSession.ui = callBar('Звоним…');
  } catch (err) {
    stream.getTracks().forEach(track => track.stop());
    toast(err.message);
  }
}

function setupCall(call, role, stream) {
  const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  const audio = new Audio();
  audio.autoplay = true;
  pc.ontrack = event => { audio.srcObject = event.streams[0]; audio.play().catch(() => {}); };
  pc.onicecandidate = event => {
    if (event.candidate) api('/api/calls/' + call.id + '/signal', { type: 'ice', data: event.candidate }).catch(() => {});
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' && callSession && callSession.pc === pc) {
      toast('Связь прервалась');
      endCall(false);
    }
  };
  stream.getTracks().forEach(track => pc.addTrack(track, stream));
  pendingIce = [];
  callSession = { call, role, pc, stream, audio, timer: null, ui: null };
}

function startCallTimer() {
  if (!callSession || callSession.timer) return;
  const started = Date.now();
  callSession.timer = setInterval(() => {
    if (!callSession) return;
    const total = Math.floor((Date.now() - started) / 1000);
    const text = String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
    if (callSession.ui) callSession.ui.text.textContent = 'В звонке ' + text;
  }, 1000);
}

async function flushIce() {
  if (!callSession) return;
  const list = pendingIce;
  pendingIce = [];
  for (const data of list) {
    try { await callSession.pc.addIceCandidate(new RTCIceCandidate(data)); } catch {}
  }
}

async function endCall(remote) {
  if (!callSession) return;
  const session = callSession;
  callSession = null;
  clearInterval(session.timer);
  if (session.ui) session.ui.bar.remove();
  if (session.audio) session.audio.srcObject = null;
  session.stream.getTracks().forEach(track => track.stop());
  try { session.pc.close(); } catch {}
  if (!remote) {
    try { await api('/api/calls/' + session.call.id + '/end', {}); } catch {}
  }
}

async function acceptCall() {
  const call = incomingCall;
  incomingCall = null;
  if (incomingEl) { incomingEl.remove(); incomingEl = null; }
  if (!call || callSession) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    toast('Нет доступа к микрофону');
    api('/api/calls/' + call.id + '/decline', {}).catch(() => {});
    return;
  }
  setupCall(call, 'callee', stream);
  callSession.ui = callBar('Соединение…');
  try {
    await api('/api/calls/' + call.id + '/answer', {});
    startCallTimer();
  } catch (err) {
    toast(err.message);
    endCall(false);
  }
}

function incomingModal(call) {
  const modal = el('div', 'modal');
  const card = el('div', 'modal-card');
  card.append(el('h2', null, 'Входящий звонок'));
  card.append(el('div', 'modal-hint', call.fromName || 'Собеседник'));
  const accept = el('button', 'primary small', 'Принять');
  accept.type = 'button';
  const decline = el('button', 'secondary small', 'Отклонить');
  decline.type = 'button';
  accept.addEventListener('click', () => acceptCall());
  decline.addEventListener('click', () => {
    modal.remove();
    incomingEl = null;
    incomingCall = null;
    api('/api/calls/' + call.id + '/decline', {}).catch(() => {});
  });
  card.append(accept, decline);
  modal.append(card);
  document.body.append(modal);
  incomingEl = modal;
}

function connect() {
  if (state.es) state.es.close();
  const es = new EventSource('/api/events');
  state.es = es;

  es.addEventListener('presence', event => {
    try { state.online = new Set(JSON.parse(event.data).online); } catch { return; }
    renderChatList();
    renderHead();
  });

  es.addEventListener('message', event => {
    let message;
    try { message = JSON.parse(event.data); } catch { return; }
    receive(message);
  });

  es.addEventListener('refresh', () => { refresh().catch(() => {}); });

  es.addEventListener('call-incoming', event => {
    let call; try { call = JSON.parse(event.data); } catch { return; }
    if (callSession) { api('/api/calls/' + call.id + '/decline', {}).catch(() => {}); return; }
    incomingCall = call;
    incomingModal(call);
  });

  es.addEventListener('call-answered', async event => {
    let call; try { call = JSON.parse(event.data); } catch { return; }
    if (!callSession || callSession.role !== 'caller' || callSession.call.id !== call.id) return;
    try {
      const offer = await callSession.pc.createOffer();
      await callSession.pc.setLocalDescription(offer);
      await api('/api/calls/' + call.id + '/signal', { type: 'offer', data: offer });
      if (callSession.ui) callSession.ui.text.textContent = 'Соединение…';
      startCallTimer();
    } catch {
      endCall(false);
    }
  });

  es.addEventListener('call-signal', async event => {
    let msg; try { msg = JSON.parse(event.data); } catch { return; }
    if (!callSession || msg.id !== callSession.call.id) return;
    const pc = callSession.pc;
    try {
      if (msg.type === 'offer') {
        await pc.setRemoteDescription(new RTCSessionDescription(msg.data));
        await flushIce();
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await api('/api/calls/' + callSession.call.id + '/signal', { type: 'answer', data: answer });
      } else if (msg.type === 'answer') {
        await pc.setRemoteDescription(new RTCSessionDescription(msg.data));
        await flushIce();
      } else if (msg.type === 'ice' && msg.data) {
        if (pc.remoteDescription) await pc.addIceCandidate(new RTCIceCandidate(msg.data));
        else pendingIce.push(msg.data);
      }
    } catch (err) {
      toast('Ошибка звонка: ' + err.message);
      endCall(false);
    }
  });

  es.addEventListener('call-ended', () => {
    if (incomingEl) { incomingEl.remove(); incomingEl = null; incomingCall = null; }
    if (callSession) endCall(true);
  });
}

async function refresh() {
  const [chatsRes, usersRes] = await Promise.all([api('/api/chats'), api('/api/users')]);
  state.chats = chatsRes.chats;
  state.users = usersRes.users;
  state.online = new Set(usersRes.users.filter(u => u.online).map(u => u.id));
  const me = state.users.find(u => u.id === state.me.id);
  if (me) state.me = { ...state.me, ...me };
  paintMe();
  if (state.activeId && !state.chats.some(c => c.id === state.activeId)) {
    state.activeId = null;
    state.messages = [];
    closeChatPane();
  }
  renderChatList();
  if (state.activeId) renderHead();
}

function chatTitle(chat) {
  if (chat.type === 'group') return chat.title || chat.users.map(u => u.name).join(', ');
  const other = chat.users.find(u => u.id !== state.me.id);
  return other ? other.name : 'Личный чат';
}

function otherUser(chat) {
  return chat.type === 'direct' ? chat.users.find(u => u.id !== state.me.id) || null : null;
}

function chatAvatarName(chat) {
  const title = chatTitle(chat);
  return chat.type === 'group' ? title.split(/\s+/)[0] : title;
}

function chatIsOnline(chat) {
  if (chat.type === 'group') return chat.users.some(u => state.online.has(u.id));
  const other = otherUser(chat);
  return !!other && state.online.has(other.id);
}

function previewText(chat) {
  const last = chat.last;
  if (!last) return chat.type === 'group' ? 'Общий канал связи' : 'Чат создан';
  let body = last.text || '';
  if (!body && last.sticker) body = typeof last.sticker === 'string' ? last.sticker : 'Стикер';
  if (!body && last.file) body = last.file.type.startsWith('image/') ? 'Фото' : 'Файл';
  if (last.file && last.text) body += last.file.type.startsWith('image/') ? ' · фото' : ' · файл';
  const own = last.userId === state.me.id;
  const prefix = chat.type === 'group' && !own ? `${last.name}: ` : own ? 'Вы: ' : '';
  return prefix + body;
}

function renderChatList() {
  const box = $('chatList');
  box.innerHTML = '';
  const query = $('search').value.trim().toLowerCase();

  const list = state.chats
    .filter(c => !query || chatTitle(c).toLowerCase().includes(query))
    .sort((a, b) => {
      if (a.type === 'group' && b.type !== 'group') return -1;
      if (b.type === 'group' && a.type !== 'group') return 1;
      return (b.last ? b.last.ts : 0) - (a.last ? a.last.ts : 0);
    });

  if (!list.length) {
    box.append(el('div', 'chat-list-empty', query ? 'Ничего не найдено' : 'Пока ни одного чата. Нажмите «＋», чтобы найти друга.'));
    return;
  }

  for (const chat of list) {
    const title = chatTitle(chat);
    const online = chatIsOnline(chat);
    const item = el('div', 'chat-item');
    item.dataset.id = chat.id;
    if (chat.id === state.activeId) item.classList.add('active');
    if (chat.unread) item.classList.add('unread');

    item.append(avatarNode(avatarForChat(chat), online));

    const main = el('div', 'chat-item-main');
    const top = el('div', 'chat-item-top');
    top.append(el('div', 'chat-item-name', title));
    if (chat.last) top.append(el('div', 'chat-item-time', fmtListTime(chat.last.ts)));
    main.append(top);
    main.append(el('div', 'chat-item-last', previewText(chat)));
    item.append(main);

    if (chat.unread) item.append(el('div', 'badge', chat.unread > 99 ? '99+' : String(chat.unread)));

    item.addEventListener('click', () => openChat(chat.id));
    box.append(item);
  }
}

function renderHead() {
  const chat = state.chats.find(c => c.id === state.activeId);
  if (!chat) return;
  const title = chatTitle(chat);
  const person = otherUser(chat);
  $('chatTitle').textContent = title;
  const avatarId = person ? person.avatar : chat.avatar;
  const avatarOwner = person ? person.id : chat.id;
  paintAvatar($('chatAvatar'), title, avatarId, avatarOwner);
  renderPinned();
  $('chatHead').classList.toggle('clickable', !!person);
  $('callBtn').hidden = !person;

  let label;
  let online;
  if (chat.type === 'group') {
    const live = state.users.filter(u => state.online.has(u.id)).length;
    online = live > 0;
    label = `${live} из ${chat.users.length} на связи`;
  } else {
    online = chatIsOnline(chat);
    label = online ? 'в сети' : 'не в сети';
  }
  $('chatState').innerHTML = moonSvg(online) + '<span>' + label + '</span>';
}

async function openChat(id) {
  const chat = state.chats.find(c => c.id === id);
  if (!chat) return;
  state.activeId = id;
  state.messages = [];
  $('appScreen').classList.add('chat-open');
  $('emptyChat').hidden = true;
  $('chatHead').hidden = false;
  $('composer').hidden = false;
  $('stickerPanel').hidden = true;
  renderHead();
  renderChatList();

  const box = $('messages');
  box.innerHTML = '';
  box.append(el('div', 'messages-empty', 'Настраиваем канал связи…'));

  try {
    const { messages } = await api('/api/messages?chatId=' + encodeURIComponent(id));
    if (state.activeId !== id) return;
    state.messages = messages;
    renderMessages(true);
  } catch (err) {
    toast(err.message);
    return;
  }

  markRead(id);
  $('text').focus();
  closePendingFile();
}

function closeChatPane() {
  $('appScreen').classList.remove('chat-open');
  $('emptyChat').hidden = false;
  $('chatHead').hidden = true;
  $('composer').hidden = true;
  $('stickerPanel').hidden = true;
  $('messages').innerHTML = '';
}

function messageFileNode(file) {
  if (file.type.startsWith('audio/')) {
    const wrap = el('div', 'voice');
    const audio = document.createElement('audio');
    audio.src = '/api/file/' + file.id;
    audio.preload = 'metadata';
    audio.hidden = true;
    audio.style.display = 'none';
    const clock = value => Number.isFinite(value) && value > 0
      ? Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0')
      : '0:00';
    const play = el('button', 'voice-play', '▶');
    play.type = 'button';
    play.setAttribute('aria-label', 'Воспроизвести');
    const time = el('span', 'voice-time', '0:00');
    play.addEventListener('click', () => {
      if (audio.paused) {
        audio.play().catch(() => {});
        play.textContent = '⏸';
      } else {
        audio.pause();
        play.textContent = '▶';
      }
    });
    audio.addEventListener('loadedmetadata', () => {
      time.textContent = clock(audio.duration || 0);
    });
    audio.addEventListener('timeupdate', () => {
      time.textContent = clock(audio.currentTime);
    });
    audio.addEventListener('ended', () => {
      play.textContent = '▶';
      time.textContent = clock(audio.duration || 0);
    });
    wrap.append(play, time, audio);
    return wrap;
  }
  if (file.type.startsWith('image/')) {
    const img = el('img', 'msg-img');
    img.src = '/api/file/' + file.id;
    img.alt = file.name;
    img.loading = 'lazy';
    img.addEventListener('click', () => window.open(img.src, '_blank', 'noopener'));
    return img;
  }
  const link = el('a', 'file-chip');
  link.href = '/api/file/' + file.id;
  link.setAttribute('download', file.name);
  link.append(el('span', 'file-icon', '📄'));
  const info = el('span', 'file-info');
  info.append(el('div', 'file-name', file.name), el('div', 'file-size', fmtSize(file.size)));
  link.append(info);
  return link;
}

function renderPinned() {
  const chat = state.chats.find(c => c.id === state.activeId);
  const message = chat && chat.pinned ? state.messages.find(m => m.id === chat.pinned) : null;
  $('pinnedBar').hidden = !message;
  if (message) {
    $('pinnedText').textContent = 'Закреплено: ' + (message.text || (message.file ? 'файл' : message.sticker ? 'стикер' : 'сообщение'));
  }
}

function renderMessages(scrollToEnd) {
  const box = $('messages');
  box.innerHTML = '';
  renderPinned();
  const chat = state.chats.find(c => c.id === state.activeId);

  if (!state.messages.length) {
    box.append(el('div', 'messages-empty', 'Здесь пока тишина.\nНачните разговор первым.'));
    return;
  }

  let prevDay = null;
  let prevUser = null;

  for (const message of state.messages) {
    const day = dayKey(message.ts);
    if (day !== prevDay) {
      box.append(el('div', 'day', dayLabel(message.ts)));
      prevDay = day;
      prevUser = null;
    }

    const own = message.userId === state.me.id;
    const row = el('div', 'msg' + (own ? ' own' : '') + (!own && prevUser === message.userId ? ' cont' : ''));
    row.dataset.id = message.id;

    if (!own) {
      const author = state.users.find(u => u.id === message.userId)
        || { id: message.userId, name: message.name, avatar: null };
      row.append(avatarNode(author));
    }

    const bubble = el('div', 'bubble');
    if (!own && chat && chat.type === 'group') bubble.append(el('div', 'who', message.name));
    if (message.sticker) {
      bubble.classList.add('sticker-bubble');
      if (typeof message.sticker === 'string') {
        bubble.append(el('div', 'sticker', message.sticker));
      } else {
        const img = el('img', 'sticker-msg-img');
        img.src = '/api/sticker/' + message.sticker.id;
        img.alt = 'Стикер';
        img.loading = 'lazy';
        img.title = 'Открыть стикерпак';
        img.style.cursor = 'pointer';
        img.addEventListener('click', () => openStickerPack(message.sticker.id));
        bubble.append(img);
      }
    }
    if (message.text) {
      const text = el('div', 'text');
      text.textContent = message.text;
      bubble.append(text);
    }
    if (message.file) bubble.append(messageFileNode(message.file));
    bubble.append(el('div', 'time', fmtTime(message.ts)));
    row.append(bubble);
    box.append(row);
    prevUser = message.userId;
  }

  if (scrollToEnd) box.scrollTop = box.scrollHeight;
}

function markRead(chatId) {
  const chat = state.chats.find(c => c.id === chatId);
  if (chat) chat.unread = 0;
  clearTimeout(readTimers[chatId]);
  readTimers[chatId] = setTimeout(() => {
    api('/api/read', { chatId }).catch(() => {});
  }, 250);
  renderChatList();
}

function receive(message) {
  const chat = state.chats.find(c => c.id === message.chatId);
  if (!chat) { refresh().catch(() => {}); return; }

  chat.last = message;

  if (message.chatId === state.activeId) {
    if (!state.messages.some(m => m.id === message.id)) {
      const box = $('messages');
      const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 160;
      state.messages.push(message);
      renderMessages(nearBottom);
    }
    if (message.userId !== state.me.id) markRead(message.chatId);
  } else if (message.userId !== state.me.id) {
    chat.unread = (chat.unread || 0) + 1;
  }

  renderChatList();
}

/* ---------- отправка ---------- */

function autoGrow() {
  const area = $('text');
  area.style.height = 'auto';
  area.style.height = Math.min(area.scrollHeight, 160) + 'px';
}

function showPending() {
  const file = state.pendingFile;
  if (!file) { $('pending').hidden = true; return; }
  $('pending').hidden = false;
  $('pendingIcon').textContent = file.type.startsWith('image/') ? '📷' : '📄';
  $('pendingName').textContent = `${file.name} · ${fmtSize(file.size)}`;
}

function closePendingFile() {
  state.pendingFile = null;
  $('pending').hidden = true;
  $('fileInput').value = '';
}

function pickFile(file) {
  if (!file) return;
  if (file.size > 100 * 1024 * 1024) { toast('Файл больше 100 МБ — прикрепите файл поменьше'); return; }
  state.pendingFile = {
    name: file.name || 'файл',
    type: file.type || 'application/octet-stream',
    size: file.size,
    blob: file,
  };
  showPending();
}

async function sendMessage() {
  const text = $('text').value.trim();
  const file = state.pendingFile;
  if ((!text && !file) || !state.activeId) return;

  const button = $('sendBtn');
  button.disabled = true;
  try {
    const { message } = await api('/api/messages', {
      chatId: state.activeId,
      text,
      file: file ? { name: file.name, type: file.type, data: file.data } : null,
    });
    receive(message);
    $('text').value = '';
    autoGrow();
    closePendingFile();
  } catch (err) {
    toast(err.message);
  } finally {
    button.disabled = false;
    $('text').focus();
  }
}

async function openStickerPack(stickerId) {
  let pack;
  try {
    pack = (await api('/api/sticker/' + stickerId + '/pack')).pack;
  } catch (err) {
    toast(err.message);
    return;
  }
  const modal = el('div', 'modal');
  const card = el('div', 'modal-card');
  card.append(el('h2', null, pack.name));
  const grid = el('div', 'sticker-grid');
  grid.style.maxHeight = '50vh';
  grid.style.overflowY = 'auto';
  for (const sticker of pack.stickers) {
    const button = el('button', 'sticker-btn');
    button.type = 'button';
    const img = el('img', 'sticker-img-btn');
    img.src = '/api/sticker/' + sticker.id;
    img.alt = 'Стикер';
    button.append(img);
    button.addEventListener('click', () => { modal.remove(); sendSticker({ id: sticker.id }); });
    grid.append(button);
  }
  card.append(grid);
  if (!pack.isMine) {
    const add = el('button', 'secondary small', pack.added ? 'Пак добавлен' : 'Добавить пак');
    add.type = 'button';
    add.disabled = !!pack.added;
    add.addEventListener('click', async () => {
      try {
        await api('/api/sticker-packs/' + pack.id + '/add', {});
        add.textContent = 'Пак добавлен';
        add.disabled = true;
        state.packId = pack.id;
        await loadPacks();
        toast('Пак добавлен');
      } catch (err) {
        toast(err.message);
      }
    });
    card.append(add);
  }
  const close = el('button', 'link', 'Закрыть');
  close.type = 'button';
  close.addEventListener('click', () => modal.remove());
  card.append(close);
  modal.append(card);
  modal.addEventListener('click', event => { if (event.target === modal) modal.remove(); });
  document.body.append(modal);
}

async function sendSticker(sticker) {
  if (!state.activeId) return;
  try {
    const { message } = await api('/api/messages', { chatId: state.activeId, text: '', sticker });
    receive(message);
    $('stickerPanel').hidden = true;
  } catch (err) {
    toast(err.message);
  }
}

async function loadPacks() {
  try {
    const { packs } = await api('/api/sticker-packs');
    state.packs = packs;
    if (state.packId !== 'emoji' && !packs.some(pack => pack.id === state.packId)) state.packId = 'emoji';
    renderStickers();
  } catch {
    state.packs = [];
    renderStickers();
  }
}

function renderStickers() {
  const tabs = $('packTabs');
  const grid = $('stickerGrid');
  tabs.innerHTML = '';
  grid.innerHTML = '';

  const tab = (id, title) => {
    const button = el('button', 'pack-tab' + (state.packId === id ? ' active' : ''), title);
    button.type = 'button';
    button.addEventListener('click', () => { state.packId = id; renderStickers(); });
    return button;
  };

  tabs.append(tab('emoji', 'Луна'));
  for (const pack of state.packs) tabs.append(tab(pack.id, pack.name));

  const pack = state.packs.find(p => p.id === state.packId);
  if (!pack) {
    for (const sticker of STICKERS) {
      const button = el('button', 'sticker-btn', sticker);
      button.type = 'button';
      button.title = 'Отправить стикер ' + sticker;
      button.addEventListener('click', () => sendSticker(sticker));
      grid.append(button);
    }
  } else if (!pack.stickers.length) {
    grid.append(el('div', 'sticker-empty', 'Пак пуст. Добавьте стикеры кнопкой ниже — они увидят все друзья.'));
  } else {
    for (const sticker of pack.stickers) {
      const button = el('button', 'sticker-btn');
      button.type = 'button';
      button.title = 'Отправить стикер';
      const img = el('img', 'sticker-img-btn');
      img.src = '/api/sticker/' + sticker.id;
      img.alt = 'Стикер';
      img.loading = 'lazy';
      button.append(img);
      button.addEventListener('click', () => sendSticker({ id: sticker.id }));
      grid.append(button);
    }
  }

  $('addStickerBtn').hidden = !(pack && pack.isMine);
}

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
}

async function uploadSticker(file) {
  if (!file) return;
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { toast('Стикер: PNG, JPEG, WebP или GIF'); return; }
  if (file.size > 512 * 1024) { toast('Стикер больше 512 КБ'); return; }

  const pack = state.packs.find(p => p.id === state.packId);
  if (!pack) return;

  try {
    const data = await readFileBase64(file);
    const result = await api('/api/sticker-packs/' + pack.id + '/stickers', { type: file.type, data });
    state.packId = result.pack.id;
    await loadPacks();
    toast('Стикер добавлен');
  } catch (err) {
    toast(err.message);
  } finally {
    $('stickerInput').value = '';
  }
}

async function createPack() {
  const name = $('packName').value.trim();
  if (!name) { $('packError').textContent = 'Введите название'; return; }
  const button = $('packCreate');
  button.disabled = true;
  $('packError').textContent = '';
  try {
    const { pack } = await api('/api/sticker-packs', { name });
    $('packModal').hidden = true;
    state.packId = pack.id;
    await loadPacks();
  } catch (err) {
    $('packError').textContent = err.message;
  } finally {
    button.disabled = false;
  }
}

$('composer').addEventListener('submit', event => {
  event.preventDefault();
  sendMessage();
});

$('text').addEventListener('input', autoGrow);
$('text').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendMessage();
  }
});
$('text').addEventListener('paste', event => {
  const item = [...(event.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
  if (item) {
    event.preventDefault();
    pickFile(item.getAsFile());
  }
});

$('attachBtn').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', event => pickFile(event.target.files[0]));
$('pendingClear').addEventListener('click', closePendingFile);

  $('callBtn').addEventListener('click', startCall);
  $('stickerBtn').addEventListener('click', () => {
  const panel = $('stickerPanel');
  if (panel.hidden) loadPacks();
  panel.hidden = !panel.hidden;
});

$('newPackBtn').addEventListener('click', () => {
  $('packModal').hidden = false;
  $('packName').value = '';
  $('packError').textContent = '';
  $('packName').focus();
});
$('packCancel').addEventListener('click', () => { $('packModal').hidden = true; });
$('packModal').addEventListener('click', event => {
  if (event.target === $('packModal')) $('packModal').hidden = true;
});
$('packName').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); createPack(); }
});
$('packCreate').addEventListener('click', createPack);
$('addStickerBtn').addEventListener('click', () => $('stickerInput').click());
$('stickerInput').addEventListener('change', event => uploadSticker(event.target.files[0]));

$('chatPane').addEventListener('dragover', event => {
  if (!state.activeId) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
$('chatPane').addEventListener('drop', event => {
  if (!state.activeId) return;
  event.preventDefault();
  pickFile(event.dataTransfer.files[0]);
});

/* ---------- профиль ---------- */

function openProfile(userId) {
  const isMe = userId === state.me.id;
  const user = isMe ? state.me : state.users.find(u => u.id === userId);
  if (!user) return;

  profile.user = user;
  profile.isMe = isMe;

  $('profileName').textContent = user.name;
  paintAvatar($('profileAvatar'), user.name, user.avatar, user.id);
  const online = isMe || state.online.has(user.id);
  $('profileState').innerHTML = moonSvg(online) + '<span>' + (online ? 'в сети' : 'не в сети') + '</span>';

  $('profilePhone').textContent = isMe ? (user.phone || '') : '';
  $('profilePhone').hidden = !isMe;
  $('avatarBadge').hidden = !isMe;
  $('avatarBtn').dataset.editable = isMe ? '1' : '0';

  const bio = user.bio || '';
  $('profileBioText').textContent = bio || (isMe ? 'Расскажите о себе — это увидят друзья.' : 'Без описания');
  $('profileBioText').style.opacity = bio ? '1' : '.6';

  $('profileEdit').hidden = !isMe;
  if (isMe) {
    $('editName').value = user.name;
    $('editBio').value = user.bio || '';
    $('profileError').textContent = '';
  }

  $('profileModal').hidden = false;
}

function closeProfile() {
  $('profileModal').hidden = true;
  profile.user = null;
}

$('me').addEventListener('click', () => openProfile(state.me.id));

$('chatHead').addEventListener('click', event => {
  if (event.target.closest('#backBtn')) return;
  const chat = state.chats.find(c => c.id === state.activeId);
  const person = chat ? otherUser(chat) : null;
  if (person) openProfile(person.id);
});

$('profileClose').addEventListener('click', closeProfile);
$('profileModal').addEventListener('click', event => {
  if (event.target === $('profileModal')) closeProfile();
});

$('avatarBtn').addEventListener('click', () => {
  if (profile.isMe) $('avatarInput').click();
});

async function uploadAvatar(file) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { toast('Аватар: PNG, JPEG, WebP или GIF'); return; }
  if (file.size > 2 * 1024 * 1024) { toast('Аватар больше 2 МБ'); return; }

  try {
    const data = await readFileBase64(file);
    const { user } = await api('/api/profile', {
      name: state.me.name,
      bio: state.me.bio || '',
      avatar: { type: file.type, data },
    });
    state.me = user;
    paintMe();
    paintAvatar($('profileAvatar'), user.name, user.avatar, user.id);
    toast('Аватар обновлён');
    refresh().catch(() => {});
  } catch (err) {
    toast(err.message);
  } finally {
    $('avatarInput').value = '';
  }
}

$('avatarInput').addEventListener('change', event => {
  const file = event.target.files[0];
  if (file) uploadAvatar(file);
});

$('profileSave').addEventListener('click', async () => {
  const body = {
    name: $('editName').value.trim(),
    bio: $('editBio').value.trim(),
  };

  const button = $('profileSave');
  button.disabled = true;
  $('profileError').textContent = '';
  try {
    const { user } = await api('/api/profile', body);
    state.me = user;
    paintMe();
    closeProfile();
    await refresh();
    toast('Профиль обновлён');
  } catch (err) {
    $('profileError').textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

/* ---------- прочее ---------- */

$('search').addEventListener('input', renderChatList);

$('groupBtn').addEventListener('click', openGroupModal);
$('savedBtn').addEventListener('click', openSaved);
$('newChatBtn').addEventListener('click', () => {
  $('userModal').hidden = false;
  $('userSearch').value = '';
  renderUserList();
  $('userSearch').focus();
});

$('userSearch').addEventListener('input', renderUserList);
$('closeModal').addEventListener('click', () => { $('userModal').hidden = true; });
$('userModal').addEventListener('click', event => {
  if (event.target === $('userModal')) $('userModal').hidden = true;
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  $('userModal').hidden = true;
  $('profileModal').hidden = true;
  $('stickerPanel').hidden = true;
  $('packModal').hidden = true;
});

function renderUserList() {
  const box = $('userList');
  box.innerHTML = '';
  const query = $('userSearch').value.trim().toLowerCase();
  const others = state.users.filter(u => u.id !== state.me.id && (!query || u.name.toLowerCase().includes(query)));

  if (!others.length) {
    box.append(el('div', 'chat-list-empty', query
      ? 'Никого не нашли по этому позывному'
      : 'Пока больше никого нет. Отправьте друзьям ссылку — пусть зарегистрируются.'));
    return;
  }

  for (const user of others) {
    const online = state.online.has(user.id);
    const item = el('div', 'user-item' + (online ? '' : ' user-offline'));
    item.append(avatarNode(user, online));
    item.append(el('div', 'user-name', user.name));
    item.append(el('div', 'user-state', online ? 'в сети' : 'не в сети'));
    item.addEventListener('click', () => startChat(user));
    box.append(item);
  }
}

async function startChat(user) {
  try {
    const { chat } = await api('/api/chats', { userId: user.id });
    $('userModal').hidden = true;
    await refresh();
    await openChat(chat.id);
  } catch (err) {
    toast(err.message);
  }
}

$('backBtn').addEventListener('click', () => {
  state.activeId = null;
  state.messages = [];
  closeChatPane();
  renderChatList();
});

$('logoutBtn').addEventListener('click', async () => {
  try { await api('/api/logout', {}); } catch { /* всё равно выходим */ }
  location.reload();
});

window.addEventListener('focus', () => {
  if (state.activeId) markRead(state.activeId);
});

/* ---------- старт ---------- */

renderStickers();
setAuthMode('login');

(async () => {
  if (location.protocol === 'file:') {
    $('authError').textContent = 'Запустите start.bat и откройте http://localhost:3000 — иначе сервер недоступен.';
    $('authSubmit').disabled = true;
    return;
  }
  try {
    const { user } = await api('/api/me');
    await enterApp(user);
  } catch {
    setAuthMode('login');
  }
})();

/* ==================== настройки чатов и удобства ==================== */

const EXTRA_REACTIONS = ['❤️', '🔥', '🌙', '😄', '👍', '😮'];
const DRAFT_KEY = 'moonlight.drafts';

let drafts = {};
try { drafts = JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}') || {}; } catch { drafts = {}; }
const saveDrafts = () => localStorage.setItem(DRAFT_KEY, JSON.stringify(drafts));

let notifyOn = localStorage.getItem('moonlight.notify') === '1';
let settingsChat = null;

state.lastSeen = {};
state.replyTo = null;
state.editing = null;
state.archivedView = false;
state.searchHits = [];
state.pendingDown = 0;
state.typingInfo = null;
state.typingTimer = null;
state.typingSentAt = 0;

const prefsOf = chat => chat.prefs || { pinned: false, muted: false, archived: false, wallpaper: '' };
const chatById = id => state.chats.find(c => c.id === id);

function totalUnread() {
  return state.chats
    .filter(c => !prefsOf(c).archived && !prefsOf(c).muted)
    .reduce((sum, c) => sum + (c.unread || 0), 0);
}

function updateTitle() {
  const count = totalUnread();
  document.title = count ? `(${count}) MoonLight` : 'MoonLight — мессенджер';
}

function setDraft(chatId, text) {
  if (text) drafts[chatId] = text;
  else delete drafts[chatId];
  saveDrafts();
}

function restoreDraft(chatId) {
  if (!state.activeId) return;
  $('text').value = drafts[chatId] || '';
  autoGrow();
}

/* ---------- ответы и редактирование ---------- */

function replyToMessage(message) {
  state.replyTo = {
    id: message.id,
    name: message.name,
    text: (message.text || (message.file ? 'Файл' : message.sticker ? 'Стикер' : '')).slice(0, 120),
  };
  $('replyBar').hidden = false;
  $('replyLabel').textContent = 'Ответ · ' + message.name;
  $('replyText').textContent = state.replyTo.text || 'Сообщение';
  $('text').focus();
}

function cancelReply() {
  state.replyTo = null;
  $('replyBar').hidden = true;
}

function forwardMessage(message) {
  const modal = el('div', 'modal');
  const card = el('div', 'modal-card');
  card.append(el('h2', null, 'Переслать'));
  card.append(el('p', 'modal-hint', 'Выберите чат'));
  const list = el('div');
  list.style.maxHeight = '50vh';
  list.style.overflowY = 'auto';
  for (const chat of state.chats) {
    const btn = el('button', null, chat.title || (chat.type === 'direct' ? 'Личный чат' : 'Группа'));
    btn.style.cssText = 'display:block;width:100%;margin:6px 0;padding:10px 12px;border-radius:10px;background:rgba(255,255,255,.06);color:inherit;text-align:left;cursor:pointer;border:1px solid rgba(255,255,255,.1)';
    btn.addEventListener('click', async () => {
      try {
        await api('/api/messages/' + message.id + '/forward', { chatId: chat.id });
        modal.remove();
      } catch (err) {
        alert(err.message);
      }
    });
    list.append(btn);
  }
  card.append(list);
  const close = el('button', null, 'Отмена');
  close.style.cssText = 'margin-top:10px;padding:8px 12px;border-radius:10px;background:transparent;color:inherit;border:1px solid rgba(255,255,255,.2);cursor:pointer';
  close.addEventListener('click', () => modal.remove());
  card.append(close);
  modal.append(card);
  modal.addEventListener('click', event => { if (event.target === modal) modal.remove(); });
  document.body.append(modal);
}

function startEdit(message) {
  if (message.userId !== state.me.id || message.sticker) return;
  state.editing = { id: message.id };
  $('editBar').hidden = false;
  $('editPreview').textContent = (message.text || '').slice(0, 80);
  $('text').value = message.text || '';
  autoGrow();
  $('text').focus();
}

function cancelEdit() {
  if (!state.editing) return;
  state.editing = null;
  $('editBar').hidden = true;
  $('text').value = '';
  autoGrow();
}

async function submitEdit() {
  const text = $('text').value.trim();
  if (!text) { toast('Текст не может быть пустым'); return; }
  try {
    const { message } = await api('/api/messages/' + state.editing.id + '/edit', { text });
    cancelEdit();
    replaceMessage(message);
  } catch (err) {
    toast(err.message);
  }
}

function replaceMessage(message) {
  const index = state.messages.findIndex(m => m.id === message.id);
  if (index >= 0) state.messages[index] = message;
  const chat = chatById(message.chatId);
  if (chat && chat.last && chat.last.id === message.id) chat.last = message;
  if (message.chatId === state.activeId) renderMessages(false);
  renderChatList();
}

function removeMessage(id, chatId) {
  if (chatId === state.activeId) {
    state.messages = state.messages.filter(m => m.id !== id);
    const chat = chatById(chatId);
    if (chat) chat.last = state.messages.slice(-1)[0] || null;
    renderMessages(false);
  } else {
    refresh().catch(() => {});
  }
  renderChatList();
}

async function deleteMessage(message) {
  if (!confirm('Удалить сообщение?')) return;
  try {
    await api('/api/messages/' + message.id + '/delete', {});
    removeMessage(message.id, message.chatId);
  } catch (err) {
    toast(err.message);
  }
}

async function toggleReaction(message, emoji) {
  try {
    const { message: updated } = await api('/api/messages/' + message.id + '/reaction', { emoji });
    replaceMessage(updated);
  } catch (err) {
    toast(err.message);
  }
}

async function copyMessage(message) {
  try {
    await navigator.clipboard.writeText(message.text || '');
    toast('Скопировано');
  } catch {
    toast('Не удалось скопировать');
  }
}

function togglePicker(row, message) {
  const existing = row.querySelector('.reaction-picker');
  if (existing) { existing.remove(); return; }
  const picker = el('div', 'reaction-picker');
  for (const emoji of EXTRA_REACTIONS) {
    const button = el('button', null, emoji);
    button.type = 'button';
    button.addEventListener('click', event => {
      event.stopPropagation();
      picker.remove();
      toggleReaction(message, emoji);
    });
    picker.append(button);
  }
  row.append(picker);
}

function buildActions(message, row) {
  const bar = el('div', 'msg-actions');
  const add = (label, title, handler) => {
    const button = el('button', null, label);
    button.type = 'button';
    button.title = title;
    button.addEventListener('click', event => {
      event.stopPropagation();
      handler();
    });
    bar.append(button);
  };
  add('↩', 'Ответить', () => replyToMessage(message));
  add('➡️', 'Переслать', () => forwardMessage(message));
  if (message.text) {
    add('📋', 'Копировать', () => {
      navigator.clipboard.writeText(message.text)
        .then(() => toast('Скопировано'))
        .catch(() => {});
    });
  }
  const pinChat = state.chats.find(c => c.id === message.chatId);
  add('📌', pinChat && pinChat.pinned === message.id ? 'Открепить' : 'Закрепить', async () => {
    try {
      await api('/api/chats/' + message.chatId + '/pin', { messageId: message.id });
      await refresh();
    } catch (err) {
      toast(err.message);
    }
  });
  add('🔖', 'В закладки', async () => {
    try {
      const res = await api('/api/saved', { messageId: message.id });
      toast(res.saved ? 'Добавлено в закладки' : 'Убрано из закладок');
    } catch (err) {
      toast(err.message);
    }
  });
  if (message.edits && message.edits.length) {
    add('🕘', 'История правок', () => {
      const modal = el('div', 'modal');
      const card = el('div', 'modal-card');
      card.append(el('h2', null, 'История правок'));
      for (const edit of message.edits) {
        const row = el('div', 'modal-hint', new Date(edit.ts).toLocaleString('ru-RU') + ' — ' + (edit.text || 'пусто'));
        row.style.whiteSpace = 'pre-wrap';
        card.append(row);
      }
      card.append(el('div', 'modal-hint', 'Сейчас: ' + (message.text || 'пусто')));
      const close = el('button', 'link', 'Закрыть');
      close.type = 'button';
      close.addEventListener('click', () => modal.remove());
      card.append(close);
      modal.append(card);
      modal.addEventListener('click', event => { if (event.target === modal) modal.remove(); });
      document.body.append(modal);
    });
  }
  add('😊', 'Реакции', () => togglePicker(row, message));
  if (message.text) add('⧉', 'Копировать', () => copyMessage(message));
  if (message.userId === state.me.id && message.text) add('✎', 'Редактировать', () => startEdit(message));
  if (message.userId === state.me.id) add('🗑', 'Удалить', () => deleteMessage(message));
  return bar;
}

function decorateMessages() {
  for (const row of $('messages').querySelectorAll('.msg')) {
    const message = state.messages.find(m => m.id === row.dataset.id);
    if (!message) continue;
    const bubble = row.querySelector('.bubble');
    if (!bubble || bubble.dataset.decorated) continue;
    bubble.dataset.decorated = '1';

    if (message.reply) {
      const quote = el('div', 'reply-quote');
      quote.append(el('b', null, message.reply.name));
      quote.append(el('span', null, message.reply.text || 'Сообщение'));
      quote.title = 'Перейти к сообщению';
      quote.addEventListener('click', () => {
        const target = $('messages').querySelector(`.msg[data-id="${message.reply.id}"]`);
        if (target) {
          target.scrollIntoView({ block: 'center' });
          target.classList.add('flash');
          setTimeout(() => target.classList.remove('flash'), 1400);
        }
      });
      bubble.prepend(quote);
    }

    if (message.editedAt) {
      const time = bubble.querySelector('.time');
      if (time) time.append(el('span', 'edited', 'изм.'));
    }

    if (message.reactions && Object.keys(message.reactions).length) {
      const box = el('div', 'reactions');
      for (const [emoji, users] of Object.entries(message.reactions)) {
        const chip = el('button', 'reaction' + (users.includes(state.me.id) ? ' mine' : ''));
        chip.type = 'button';
        chip.append(el('span', null, emoji), el('span', null, String(users.length)));
        chip.addEventListener('click', event => {
          event.stopPropagation();
          toggleReaction(message, emoji);
        });
        box.append(chip);
      }
      const time = bubble.querySelector('.time');
      bubble.insertBefore(box, time || null);
    }

    row.append(buildActions(message, row));
  }
}

/* ---------- список чатов: закрепление, архив, черновики ---------- */

function decorateChatList() {
  const box = $('chatList');
  const archived = state.chats.filter(c => prefsOf(c).archived);

  for (const item of [...box.querySelectorAll('.chat-item')]) {
    const chat = chatById(item.dataset.id);
    if (!chat) continue;
    const prefs = prefsOf(chat);
    if (prefs.archived !== state.archivedView) { item.remove(); continue; }

    if (prefs.muted) {
      const badge = item.querySelector('.badge');
      if (badge) badge.remove();
    }
    if (prefs.pinned || prefs.muted) {
      const flags = el('div', 'chat-flags');
      if (prefs.pinned) flags.append(el('span', null, '📌'));
      if (prefs.muted) flags.append(el('span', null, '🔇'));
      const top = item.querySelector('.chat-item-top');
      if (top) top.append(flags);
    }
    if (drafts[chat.id]) {
      const last = item.querySelector('.chat-item-last');
      if (last) last.textContent = 'Черновик: ' + drafts[chat.id].slice(0, 60);
    }
  }

  const items = [...box.querySelectorAll('.chat-item')];
  items.sort((a, b) => {
    const pa = prefsOf(chatById(a.dataset.id));
    const pb = prefsOf(chatById(b.dataset.id));
    return (pb.pinned ? 1 : 0) - (pa.pinned ? 1 : 0);
  });
  for (const item of items) box.append(item);

  if (archived.length) {
    const row = el('div', 'archive-row');
    row.append(el('span', null, '🗄'));
    row.append(el('span', null, state.archivedView ? 'Назад к чатам' : `Архив · ${archived.length}`));
    row.addEventListener('click', () => {
      state.archivedView = !state.archivedView;
      renderChatList();
    });
    box.append(row);
  }

  if (state.searchHits.length) {
    box.append(el('div', 'chat-list-empty', 'Найденные сообщения'));
    for (const hit of state.searchHits) {
      const row = el('div', 'search-hit');
      row.append(el('div', 'search-hit-title', `${hit.chatTitle} · ${hit.name}`));
      row.append(el('div', 'search-hit-text', hit.text));
      row.append(el('div', 'search-hit-time', fmtListTime(hit.ts)));
      row.addEventListener('click', () => openSearchHit(hit));
      box.append(row);
    }
  }
}

async function openSearchHit(hit) {
  state.searchHits = [];
  await openChat(hit.chatId);
  setTimeout(() => {
    const node = $('messages').querySelector(`.msg[data-id="${hit.id}"]`);
    if (node) {
      node.scrollIntoView({ block: 'center' });
      node.classList.add('flash');
      setTimeout(() => node.classList.remove('flash'), 1500);
    }
  }, 400);
}

/* ---------- настройки чата ---------- */

function applyWallpaper() {
  const box = $('messages');
  for (const wall of ['aurora', 'nebula', 'grid', 'plain']) box.classList.remove('wall-' + wall);
  const chat = chatById(state.activeId);
  const wall = chat ? prefsOf(chat).wallpaper : '';
  if (wall) box.classList.add('wall-' + wall);
}

function openChatSettings(id) {
  const chat = chatById(id);
  if (!chat) return;
  settingsChat = chat;
  $('chatModalTitle').textContent = chatTitle(chat);
  renderChatSettings();
  renderMembers(chat);
  $('chatModal').hidden = false;
  if (chat.type === 'group' && chat.admin === state.me.id) {
    api('/api/users').then(data => {
      state.allUsers = data.users || [];
      if (settingsChat && settingsChat.id === chat.id) renderMembers(settingsChat);
    }).catch(() => {});
  }
}

function renderChatSettings() {
  if (!settingsChat) return;
  const prefs = prefsOf(settingsChat);
  $('pinChatState').textContent = prefs.pinned ? 'вкл' : 'выкл';
  $('muteChatState').textContent = prefs.muted ? 'вкл' : 'выкл';
  $('archiveChatState').textContent = prefs.archived ? 'вкл' : 'выкл';
  $('chatAvatarBtn').hidden = !(settingsChat.type === 'group' && settingsChat.admin === state.me.id);

  const picker = $('wallPicker');
  picker.innerHTML = '';
  for (const wall of ['', 'aurora', 'nebula', 'grid', 'plain']) {
    const dot = el('button', 'wall-dot' + (wall ? ' wall-' + wall : ' wall-plain') + (prefs.wallpaper === wall ? ' active' : ''));
    dot.type = 'button';
    dot.title = wall || 'Без обоев';
    dot.addEventListener('click', () => setPref({ wallpaper: wall }));
    picker.append(dot);
  }
}

async function setPref(patch) {
  if (!settingsChat) return;
  try {
    const { chat } = await api('/api/prefs', { chatId: settingsChat.id, ...patch });
    const target = chatById(chat.id);
    if (target) Object.assign(target, chat);
    settingsChat = target || chat;
    applyWallpaper();
    renderChatList();
    renderHead();
    if (patch.clear !== true) renderChatSettings();
  } catch (err) {
    toast(err.message);
  }
}

function renderMembers(chat) {
  const box = $('chatMembers');
  box.innerHTML = '';
  const isAdmin = chat.type === 'group' && chat.admin === state.me.id;
  for (const user of chat.users) {
    const online = state.online.has(user.id);
    const row = el('div', 'member-row');
    row.append(avatarNode(user, online));
    row.append(el('div', 'member-name', user.name));
    const seen = state.lastSeen[user.id];
    row.append(el('div', 'member-state', online ? 'в сети' : seen ? 'был(а) ' + fmtListTime(seen) : 'не в сети'));
    row.addEventListener('click', () => {
      $('chatModal').hidden = true;
      openProfile(user.id);
    });
    if (isAdmin && user.id !== chat.admin) {
      const remove = el('button', null, '✕');
      remove.type = 'button';
      remove.title = 'Удалить из группы';
      remove.style.cssText = 'margin-left:auto;background:transparent;border:0;color:#ff8a9b;cursor:pointer;font-size:14px';
      remove.addEventListener('click', async event => {
        event.stopPropagation();
        try {
          await api('/api/chats/' + chat.id + '/members', { userId: user.id, action: 'remove' });
          await refresh();
          openChatSettings(chat.id);
        } catch (err) {
          toast(err.message);
        }
      });
      row.append(remove);
    }
    box.append(row);
  }
  if (!isAdmin) return;
  const candidates = (state.allUsers || []).filter(u => !chat.users.some(x => x.id === u.id));
  if (!candidates.length) return;
  const addRow = el('div', 'member-row');
  const select = document.createElement('select');
  select.style.cssText = 'flex:1;padding:6px;border-radius:8px;background:rgba(255,255,255,.06);color:inherit';
  for (const candidate of candidates) {
    const option = document.createElement('option');
    option.value = candidate.id;
    option.textContent = candidate.name;
    select.append(option);
  }
  const add = el('button', 'secondary small', 'Добавить');
  add.type = 'button';
  add.addEventListener('click', async () => {
    try {
      await api('/api/chats/' + chat.id + '/members', { userId: select.value, action: 'add' });
      await refresh();
      openChatSettings(chat.id);
    } catch (err) {
      toast(err.message);
    }
  });
  addRow.append(select, add);
  box.append(addRow);
}

/* ---------- шрифт и уведомления ---------- */

function applyFont(size) {
  document.body.classList.remove('font-small', 'font-normal', 'font-large');
  if (size !== 'normal') document.body.classList.add('font-' + size);
  localStorage.setItem('moonlight.font', size);
  document.querySelectorAll('#fontSizes button').forEach(button => {
    button.classList.toggle('active', button.dataset.size === size);
  });
}

function renderNotifyState() {
  $('notifyState').textContent = notifyOn ? 'вкл' : 'выкл';
}

function notifyAbout(message) {
  if (!notifyOn || !document.hidden || message.userId === state.me.id) return;
  if (Notification.permission !== 'granted') return;
  const chat = chatById(message.chatId);
  if (!chat || prefsOf(chat).muted) return;
  const body = message.text || (message.sticker ? 'Стикер' : message.file ? 'Файл' : 'Сообщение');
  try {
    new Notification(message.name, { body: body.slice(0, 120) });
  } catch { /* уведомления недоступны */ }
}

/* ---------- кнопка вниз ---------- */

function updateScrollButton() {
  const box = $('messages');
  const far = box.scrollHeight - box.scrollTop - box.clientHeight > 240;
  const button = $('scrollDown');
  if (!state.activeId || (!far && !state.pendingDown)) {
    button.hidden = true;
    return;
  }
  button.hidden = false;
  $('scrollCount').textContent = state.pendingDown ? String(state.pendingDown) : '';
}

/* ---------- обёртки над базовыми функциями ---------- */

const baseRenderChatList = renderChatList;
renderChatList = function () {
  baseRenderChatList();
  decorateChatList();
  updateTitle();
};

const baseRenderHead = renderHead;
renderHead = function () {
  baseRenderHead();
  const chat = chatById(state.activeId);
  if (!chat) return;
  if (state.typingInfo && state.typingInfo.chatId === chat.id) {
    $('chatState').innerHTML = '<span>печатает…</span>';
    return;
  }
  if (chat.type === 'direct' && !chatIsOnline(chat)) {
    const other = otherUser(chat);
    const seen = other && state.lastSeen[other.id];
    if (seen) $('chatState').innerHTML = moonSvg(false) + `<span>был(а) в ${fmtListTime(seen)}</span>`;
  }
};

const baseRenderMessages = renderMessages;
renderMessages = function (scrollToEnd) {
  const box = $('messages');
  const previous = box.scrollTop;
  baseRenderMessages(scrollToEnd);
  if (!scrollToEnd && previous) box.scrollTop = previous;
  decorateMessages();
  updateScrollButton();
};

const baseOpenChat = openChat;
openChat = async function (id) {
  cancelReply();
  cancelEdit();
  await baseOpenChat(id);
  state.typingInfo = null;
  state.pendingDown = 0;
  applyWallpaper();
  restoreDraft(id);
  renderHead();
  updateScrollButton();
};

const baseRefresh = refresh;
refresh = async function () {
  await baseRefresh();
  for (const user of state.users) {
    state.lastSeen[user.id] = user.lastSeen || state.lastSeen[user.id] || null;
  }
};

const baseReceive = receive;
receive = function (message) {
  const box = $('messages');
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  baseReceive(message);
  if (message.chatId === state.activeId && !nearBottom && message.userId !== state.me.id) {
    state.pendingDown += 1;
    updateScrollButton();
  }
  notifyAbout(message);
};

async function uploadFile(blob, text, chatId, replyTo) {
  const res = await fetch('/api/upload?chatId=' + encodeURIComponent(chatId), {
    method: 'POST',
    headers: {
      'x-file-name': encodeURIComponent(blob.name || 'файл'),
      'x-file-type': blob.type || 'application/octet-stream',
      'x-text': encodeURIComponent(text || ''),
      'x-reply-to': replyTo || '',
    },
    body: blob,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Не удалось загрузить файл');
  return data.message;
}

sendMessage = async function () {
  if (!state.activeId) return;
  if (state.editing) return submitEdit();

  const text = $('text').value.trim();
  const file = state.pendingFile;
  if (!text && !file) return;

  const button = $('sendBtn');
  button.disabled = true;
  try {
    let message;
    if (file && file.blob) {
      message = await uploadFile(file.blob, text, state.activeId, state.replyTo ? state.replyTo.id : '');
    } else {
      const payload = { chatId: state.activeId, text };
      if (state.replyTo) payload.replyTo = state.replyTo.id;
      message = (await api('/api/messages', payload)).message;
    }
    setDraft(state.activeId, '');
    receive(message);
    $('text').value = '';
    autoGrow();
    closePendingFile();
    cancelReply();
  } catch (err) {
    toast(err.message);
  } finally {
    button.disabled = false;
    $('text').focus();
  }
};

const baseConnect = connect;
connect = function () {
  baseConnect();
  const es = state.es;
  if (!es) return;

  es.addEventListener('message-updated', event => {
    try { replaceMessage(JSON.parse(event.data)); } catch { /* пусто */ }
  });
  es.addEventListener('message-deleted', event => {
    try {
      const data = JSON.parse(event.data);
      removeMessage(data.id, data.chatId);
    } catch { /* пусто */ }
  });
  es.addEventListener('typing', event => {
    try {
      const data = JSON.parse(event.data);
      if (data.chatId !== state.activeId) return;
      state.typingInfo = data;
      renderHead();
      clearTimeout(state.typingTimer);
      state.typingTimer = setTimeout(() => {
        state.typingInfo = null;
        renderHead();
      }, 3000);
    } catch { /* пусто */ }
  });
  es.addEventListener('presence', event => {
    try {
      const data = JSON.parse(event.data);
      if (data.lastSeen) {
        for (const [id, ts] of Object.entries(data.lastSeen)) state.lastSeen[id] = ts;
      }
      renderHead();
    } catch { /* пусто */ }
  });
};

const baseOpenProfile = openProfile;
openProfile = function (userId) {
  baseOpenProfile(userId);
  const user = userId === state.me.id ? state.me : state.users.find(u => u.id === userId);
  if (!user || userId === state.me.id || state.online.has(userId)) return;
  const seen = state.lastSeen[userId];
  if (seen) $('profileState').innerHTML = moonSvg(false) + `<span>был(а) в ${fmtListTime(seen)}</span>`;
};

/* ---------- обработчики ---------- */

$('chatMenuBtn').addEventListener('click', event => {
  event.stopPropagation();
  if (state.activeId) openChatSettings(state.activeId);
});

$('settingsBtn').addEventListener('click', event => {
  event.stopPropagation();
  $('settingsModal').hidden = false;
});

$('chatModalClose').addEventListener('click', () => {
  $('chatModal').hidden = true;
  settingsChat = null;
});
$('chatModal').addEventListener('click', event => {
  if (event.target === $('chatModal')) {
    $('chatModal').hidden = true;
    settingsChat = null;
  }
});
$('settingsClose').addEventListener('click', () => { $('settingsModal').hidden = true; });
$('settingsModal').addEventListener('click', event => {
  if (event.target === $('settingsModal')) $('settingsModal').hidden = true;
});

$('chatAvatarBtn').addEventListener('click', () => $('chatAvatarInput').click());
$('chatAvatarInput').addEventListener('change', async event => {
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (!file || !settingsChat) return;
  if (file.size > 2 * 1024 * 1024) {
    toast('Аватар больше 2 МБ');
    return;
  }
  const data = await new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
  try {
    await api('/api/chat-avatar', { chatId: settingsChat.id, type: file.type, data });
    await refresh();
    openChatSettings(settingsChat.id);
  } catch (err) {
    toast(err.message);
  }
});

$('pinChatBtn').addEventListener('click', () => setPref({ pinned: !prefsOf(settingsChat).pinned }));
$('muteChatBtn').addEventListener('click', () => setPref({ muted: !prefsOf(settingsChat).muted }));
$('archiveChatBtn').addEventListener('click', () => setPref({ archived: !prefsOf(settingsChat).archived }));

$('clearChatBtn').addEventListener('click', async () => {
  if (!settingsChat) return;
  if (!confirm('Очистить историю? Сообщения скроются только у вас.')) return;
  const chat = settingsChat;
  try {
    const { chat: updated } = await api('/api/prefs', { chatId: chat.id, clear: true });
    Object.assign(chat, updated);
    if (chat.id === state.activeId) {
      state.messages = [];
      renderMessages();
    }
    $('chatModal').hidden = true;
    toast('История очищена');
    renderChatList();
  } catch (err) {
    toast(err.message);
  }
});

$('deleteChatBtn').addEventListener('click', async () => {
  if (!settingsChat) return;
  if (!confirm('Удалить чат? Он вернётся, если придёт новое сообщение.')) return;
  const id = settingsChat.id;
  try {
    await api('/api/prefs', { chatId: id, hidden: true });
    state.chats = state.chats.filter(c => c.id !== id);
    $('chatModal').hidden = true;
    settingsChat = null;
    if (state.activeId === id) {
      state.activeId = null;
      state.messages = [];
      closeChatPane();
    }
    renderChatList();
  } catch (err) {
    toast(err.message);
  }
});

$('fontSizes').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (button) applyFont(button.dataset.size);
});

$('notifyBtn').addEventListener('click', async () => {
  if (notifyOn) {
    notifyOn = false;
    localStorage.setItem('moonlight.notify', '0');
    renderNotifyState();
    return;
  }
  if (!('Notification' in window)) { toast('Браузер не поддерживает уведомления'); return; }
  let permission = Notification.permission;
  if (permission !== 'granted') permission = await Notification.requestPermission();
  if (permission === 'granted') {
    notifyOn = true;
    localStorage.setItem('moonlight.notify', '1');
    renderNotifyState();
    toast('Уведомления включены');
  } else {
    toast('Разрешение на уведомления не выдано');
  }
});

async function openGroupModal() {
  const modal = el('div', 'modal');
  const card = el('div', 'modal-card');
  card.append(el('h2', null, 'Новая группа'));
  const title = document.createElement('input');
  title.className = 'search';
  title.placeholder = 'Название группы';
  title.maxLength = 40;
  card.append(title);
  const box = el('div', 'user-list');
  box.style.maxHeight = '40vh';
  box.style.overflowY = 'auto';
  card.append(box);
  const create = el('button', 'primary', 'Создать группу');
  create.type = 'button';
  create.style.marginTop = '10px';
  card.append(create);
  const cancel = el('button', 'link', 'Отмена');
  cancel.type = 'button';
  card.append(cancel);
  modal.append(card);
  document.body.append(modal);

  const checked = new Set();
  try {
    const data = await api('/api/users');
    for (const person of data.users || []) {
      if (person.id === state.me.id) continue;
      const row = el('label');
      row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:8px;border-radius:8px;cursor:pointer';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.addEventListener('change', () => {
        if (cb.checked) checked.add(person.id);
        else checked.delete(person.id);
      });
      row.append(cb, el('span', null, person.name));
      box.append(row);
    }
  } catch (err) {
    alert(err.message);
  }

  cancel.addEventListener('click', () => modal.remove());
  create.addEventListener('click', async () => {
    try {
      const result = await api('/api/chats', { title: title.value.trim(), memberIds: [...checked] });
      modal.remove();
      await refresh();
      if (result.chat) openChat(result.chat.id);
    } catch (err) {
      alert(err.message);
    }
  });
}

async function openSaved() {
  const modal = el('div', 'modal');
  const card = el('div', 'modal-card');
  card.append(el('h2', null, 'Закладки'));
  const list = el('div', 'user-list');
  card.append(list);
  const close = el('button', 'link', 'Закрыть');
  close.type = 'button';
  close.addEventListener('click', () => modal.remove());
  card.append(close);
  modal.append(card);
  modal.addEventListener('click', event => { if (event.target === modal) modal.remove(); });
  document.body.append(modal);
  try {
    const data = await api('/api/saved');
    if (!data.saved.length) {
      list.append(el('p', 'modal-hint', 'Пока пусто. В меню сообщения выберите «В закладки».'));
    }
    for (const item of data.saved) {
      const btn = el('button', 'user-item', item.name + ': ' + (item.text || 'сообщение'));
      btn.type = 'button';
      btn.style.width = '100%';
      btn.style.textAlign = 'left';
      btn.addEventListener('click', async () => {
        modal.remove();
        await openChat(item.chatId);
        setTimeout(() => {
          const node = $('messages').querySelector('.msg[data-id="' + item.id + '"]');
          if (node) {
            node.scrollIntoView({ block: 'center', behavior: 'smooth' });
            node.classList.add('flash');
            setTimeout(() => node.classList.remove('flash'), 1200);
          }
        }, 400);
      });
      list.append(btn);
    }
  } catch (err) {
    toast(err.message);
  }
}

let voiceRecorder = null;
let voiceChunks = [];
let voiceStopTimer = null;

$('voiceBtn').addEventListener('click', async () => {
  if (voiceRecorder && voiceRecorder.state === 'recording') {
    voiceRecorder.stop();
    return;
  }
  if (!state.activeId) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    alert('Микрофон недоступен');
    return;
  }
  voiceChunks = [];
  const chatId = state.activeId;
  voiceRecorder = new MediaRecorder(stream);
  voiceRecorder.ondataavailable = event => {
    if (event.data.size) voiceChunks.push(event.data);
  };
  voiceRecorder.onstop = async () => {
    clearTimeout(voiceStopTimer);
    stream.getTracks().forEach(track => track.stop());
    $('voiceBtn').classList.remove('recording');
    const blob = new Blob(voiceChunks, { type: voiceRecorder.mimeType || 'audio/webm' });
    voiceRecorder = null;
    if (blob.size > 6 * 1024 * 1024) {
      alert('Запись больше 6 МБ');
      return;
    }
    const data = await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.readAsDataURL(blob);
    });
    try {
      await api('/api/messages', { chatId, file: { name: 'voice.webm', type: blob.type, data } });
    } catch (err) {
      alert(err.message);
    }
  };
  voiceRecorder.start();
  $('voiceBtn').classList.add('recording');
  voiceStopTimer = setTimeout(() => {
    if (voiceRecorder) voiceRecorder.stop();
  }, 60000);
});

$('pinnedText').addEventListener('click', () => {
  const chat = state.chats.find(c => c.id === state.activeId);
  if (!chat || !chat.pinned) return;
  const node = $('messages').querySelector('.msg[data-id="' + chat.pinned + '"]');
  if (node) {
    node.scrollIntoView({ block: 'center', behavior: 'smooth' });
    node.classList.add('flash');
    setTimeout(() => node.classList.remove('flash'), 1200);
  }
});

$('unpinBtn').addEventListener('click', async () => {
  const chat = state.chats.find(c => c.id === state.activeId);
  if (!chat || !chat.pinned) return;
  try {
    await api('/api/chats/' + chat.id + '/pin', { messageId: chat.pinned });
    await refresh();
  } catch (err) {
    toast(err.message);
  }
});

$('replyCancel').addEventListener('click', cancelReply);
$('editCancel').addEventListener('click', cancelEdit);

$('scrollDown').addEventListener('click', () => {
  const box = $('messages');
  box.scrollTop = box.scrollHeight;
  state.pendingDown = 0;
  updateScrollButton();
});
$('messages').addEventListener('scroll', updateScrollButton);

$('text').addEventListener('input', () => {
  if (!state.activeId) return;
  setDraft(state.activeId, $('text').value);
  const now = Date.now();
  if (now - state.typingSentAt > 2500) {
    state.typingSentAt = now;
    api('/api/typing', { chatId: state.activeId }).catch(() => {});
  }
});

let searchTimer = null;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  const query = $('search').value.trim();
  if (query.length < 2) {
    state.searchHits = [];
    renderChatList();
    return;
  }
  searchTimer = setTimeout(async () => {
    try {
      const { results } = await api('/api/search?q=' + encodeURIComponent(query));
      state.searchHits = results || [];
    } catch {
      state.searchHits = [];
    }
    renderChatList();
  }, 300);
});

document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    $('search').focus();
    $('search').select();
  }
  if (event.key === 'Escape') {
    cancelReply();
    cancelEdit();
    $('chatModal').hidden = true;
    $('settingsModal').hidden = true;
  }
});

applyFont(localStorage.getItem('moonlight.font') || 'normal');
renderNotifyState();


