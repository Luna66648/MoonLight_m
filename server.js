'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { exec } = require('child_process');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const UPLOADS = path.join(DATA, 'uploads');
const DB_FILE = path.join(DATA, 'db.json');
const PORT = Number(process.env.PORT) || 3000;

const MAX_BODY = 9 * 1024 * 1024;
const MAX_FILE = 6 * 1024 * 1024;
const MAX_UPLOAD = 100 * 1024 * 1024;
const MAX_STICKER_SIZE = 512 * 1024;
const MAX_PACKS_PER_USER = 10;
const MAX_STICKERS_PER_PACK = 30;
const SESSION_TTL = 30 * 24 * 3600 * 1000;

fs.mkdirSync(UPLOADS, { recursive: true });
let db = { users: [], chats: [], messages: [], files: {}, avatars: {}, sessions: {}, reads: {}, stickerPacks: [], prefs: {} };

const storage = require('./storage');
const save = () => {
  if (storage.enabled()) return storage.save(db);
  fs.writeFileSync(DB_FILE, JSON.stringify(db));
};

async function initData() {
  let loaded = null;
  try {
    loaded = await storage.load();
  } catch (e) {
    console.error('DB init failed: ' + e.message);
  }
  if (loaded) {
    db = Object.assign(db, loaded);
  } else {
    try {
      db = Object.assign(db, JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
    } catch { /* первый запуск */ }
    if (storage.enabled() && db.users.length) await storage.saveNow(db);
  }
  db.avatars = db.avatars || {};
  db.stickerPacks = db.stickerPacks || [];
  db.prefs = db.prefs || {};
  db.tg = db.tg || {};
  db.saved = db.saved || {};

  if (!db.chats.some(c => c.id === 'common')) {
    db.chats.push({ id: 'common', type: 'group', title: 'Общий чат', members: null, createdAt: Date.now() });
    save();
  }
}
for (const [token, session] of Object.entries(db.sessions)) {
  if (!session || session.exp < Date.now()) delete db.sessions[token];
}

const newId = () => crypto.randomBytes(16).toString('hex');
const hashPass = (pass, salt) => crypto.scryptSync(pass, salt, 64).toString('hex');

const STICKERS = new Set(['🌙', '🌕', '🌗', '🌑', '⭐', '✨', '🌟', '💫', '🚀', '🛸', '🌌', '🪐', '☄️', '👽', '🌠', '🔥']);
const REACTIONS = new Set(['❤️', '🔥', '🌙', '😄', '👍', '😮']);
const WALLPAPERS = new Set(['aurora', 'nebula', 'grid', 'plain']);

const CODE_TTL = 5 * 60 * 1000;
const CODE_COOLDOWN = 60 * 1000;
const MAX_CODE_TRIES = 5;
const SMSRU_KEY = process.env.SMSRU_API_KEY || '';
const SMS_PROVIDER = process.env.SMS_PROVIDER || (SMSRU_KEY ? 'smsru' : '');
const smsConfigured = SMS_PROVIDER === 'smsru' && !!SMSRU_KEY;
const pendingRegs = new Map();

function genCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

function sameCode(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

async function sendSms(phone, text) {
  if (!smsConfigured) {
    console.log(`[SMS демо] ${phone}: ${text}`);
    // дублируем в файл: окно консоли в Windows часто кодирует кириллицу нечитаемо
    fs.appendFileSync(path.join(DATA, 'sms.log'), `${new Date().toISOString()} ${phone} ${text}\n`);
    return;
  }
  const url = new URL('https://sms.ru/sms/send');
  url.searchParams.set('api_id', SMSRU_KEY);
  url.searchParams.set('to', phone.replace('+', ''));
  url.searchParams.set('msg', text);
  url.searchParams.set('json', '1');
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.status !== 'OK') {
    throw new Error('SMS-провайдер: ' + (data.status_text || response.status));
  }
}

const TG_TOKEN = process.env.TG_BOT_TOKEN || '';
const TG_API = TG_TOKEN ? `https://api.telegram.org/bot${TG_TOKEN}` : '';
const tgLinks = new Map();
const calls = new Map();
let tgBotName = '';
let tgOffset = 0;
let tgPolling = false;

async function tgSend(chatId, text) {
  if (!TG_API) return;
  const response = await fetch(`${TG_API}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await response.json().catch(() => ({}));
  if (!data.ok) throw new Error('Telegram: ' + (data.description || response.status));
}

async function deliverCode(phone, code) {
  const text = `MoonLight: код подтверждения ${code}`;
  const chatId = TG_TOKEN ? db.tg[phone] : null;
  if (chatId) {
    try {
      await tgSend(chatId, text);
      return { via: 'telegram' };
    } catch (e) {
      console.error(e.message);
    }
  }
  if (TG_TOKEN && tgBotName && !chatId) {
    const token = crypto.randomBytes(16).toString('hex');
    tgLinks.set(token, { phone, exp: Date.now() + CODE_TTL });
    return { via: 'link', tgLink: `https://t.me/${tgBotName}?start=${token}` };
  }
  await sendSms(phone, text);
  return { via: smsConfigured ? 'sms' : 'demo' };
}

async function pollTelegram() {
  if (!TG_API || tgPolling) return;
  tgPolling = true;
  try {
    const response = await fetch(`${TG_API}/getUpdates?timeout=0&offset=${tgOffset}`, { signal: AbortSignal.timeout(15000) });
    const data = await response.json();
    for (const update of data.result || []) {
      tgOffset = update.update_id + 1;
      const msg = update.message;
      const match = msg && typeof msg.text === 'string' && msg.text.match(/^\/start\s+([a-f0-9]{32})$/);
      if (!match) continue;
      const chatId = msg.chat.id;
      const link = tgLinks.get(match[1]);
      tgLinks.delete(match[1]);
      if (!link || link.exp < Date.now()) {
        await tgSend(chatId, 'Ссылка устарела. Запросите код на сайте MoonLight заново.').catch(() => {});
        continue;
      }
      db.tg[link.phone] = chatId;
      save();
      const pending = pendingRegs.get(link.phone);
      const text = pending
        ? `MoonLight: код подтверждения ${pending.code}`
        : 'Номер привязан. Вернитесь на сайт MoonLight и запросите код.';
      await tgSend(chatId, text).catch(() => {});
    }
  } catch { /* сеть недоступна — повторим позже */ }
  finally {
    tgPolling = false;
  }
}

async function initTelegram() {
  if (!TG_TOKEN) return;
  try {
    const response = await fetch(`${TG_API}/getMe`, { signal: AbortSignal.timeout(10000) });
    const data = await response.json();
    if (!data.ok) throw new Error(data.description || response.status);
    tgBotName = data.result.username;
    console.log('Telegram bot: @' + tgBotName);
    setInterval(pollTelegram, 3000);
  } catch (e) {
    console.error('Telegram bot unavailable: ' + e.message);
  }
}

const AVATAR_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function normalizePhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 10) return '+7' + digits;
  if (digits.length === 11 && (digits[0] === '7' || digits[0] === '8')) return '+7' + digits.slice(1);
  if (digits.length >= 11 && digits.length <= 15) return '+' + digits;
  return null;
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
const bad = (res, code, msg) => json(res, code, { error: msg });

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('Сообщение слишком большое'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { reject(Object.assign(new Error('Некорректный JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function cookieMap(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function authUser(req) {
  const token = cookieMap(req).sid;
  if (!token) return null;
  const session = db.sessions[token];
  if (!session || session.exp < Date.now()) return null;
  return db.users.find(u => u.id === session.uid) || null;
}

function startSession(user, res) {
  const token = newId() + newId();
  db.sessions[token] = { uid: user.id, exp: Date.now() + SESSION_TTL };
  save();
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(SESSION_TTL / 1000)}`);
}

const streams = new Set();
const onlineSet = () => new Set([...streams].map(s => s.uid));
const presencePayload = () => ({
  online: [...onlineSet()],
  lastSeen: Object.fromEntries(db.users.map(u => [u.id, u.lastSeen || null])),
});
function emit(event, data, filter) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of streams) {
    if (!filter || filter(client)) client.res.write(payload);
  }
}

const findChat = id => db.chats.find(c => c.id === id);
const isCommonChat = chat => chat.id === 'common';
const chatMembers = chat => isCommonChat(chat) ? db.users.map(u => u.id) : (chat.members || []);
const isMember = (chat, user) => chatMembers(chat).includes(user.id);
function publicUser(u, self) {
  const avatar = db.avatars[u.id];
  return {
    id: u.id,
    name: u.name,
    bio: u.bio || '',
    avatar: avatar ? avatar.id : null,
    lastSeen: u.lastSeen || null,
    ...(self ? { phone: u.phone || '' } : {}),
  };
}

function chatPrefs(userId) {
  const prefs = db.prefs[userId] || {};
  return {
    pinned: prefs.pinned || {},
    muted: prefs.muted || {},
    archived: prefs.archived || {},
    walls: prefs.walls || {},
    cleared: prefs.cleared || {},
    hidden: prefs.hidden || {},
  };
}

function publicChat(chat, user) {
  const users = db.users.filter(u => chatMembers(chat).includes(u.id)).map(u => publicUser(u));
  const prefs = chatPrefs(user.id);
  const cleared = prefs.cleared[chat.id] || 0;
  const hiddenAt = prefs.hidden[chat.id] || 0;
  const visible = db.messages.filter(m => m.chatId === chat.id && m.ts > cleared);
  const last = visible[visible.length - 1] || null;
  const readAt = Math.max(db.reads[`${user.id}:${chat.id}`] || 0, cleared);
  const unread = visible.filter(m => m.ts > readAt && m.userId !== user.id).length;
  return {
    id: chat.id,
    type: chat.type,
    title: chat.title || null,
    admin: chat.admin || null,
    avatar: (db.avatars[chat.id] || {}).id || null,
    pinned: chat.pinned || null,
    users,
    last,
    unread,
    hiddenAt,
    prefs: {
      pinned: !!prefs.pinned[chat.id],
      muted: !!prefs.muted[chat.id],
      archived: !!prefs.archived[chat.id],
      wallpaper: prefs.walls[chat.id] || '',
    },
  };
}

function findSticker(id) {
  for (const pack of db.stickerPacks) {
    const sticker = pack.stickers.find(s => s.id === id);
    if (sticker) return sticker;
  }
  return null;
}

function packView(pack, user) {
  const added = ((db.prefs[user.id] || {}).stickers || {})[pack.id];
  return {
    id: pack.id,
    name: pack.name,
    ownerId: pack.ownerId,
    isMine: pack.ownerId === user.id,
    added: pack.ownerId === user.id || !!added,
    stickers: pack.stickers.map(s => ({ id: s.id, type: s.type })),
  };
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (p === '/api/register' || p === '/api/register/code' || p === '/api/register/verify' || p === '/api/login') {
    if (method !== 'POST') return bad(res, 405, 'Только POST');
    const body = await readBody(req);
    const password = String(body.password || '');

    if (p === '/api/register') {
      const name = String(body.name || '').trim();
      const phone = normalizePhone(body.phone);
      if (name.length < 2 || name.length > 24) return bad(res, 400, 'Позывной: от 2 до 24 символов');
      if (!/^[\p{L}\p{N} _.@-]+$/u.test(name)) return bad(res, 400, 'В позывном только буквы, цифры, пробел и _.@-');
      if (!phone) return bad(res, 400, 'Телефон: 10–15 цифр, например +7 900 000-00-00');
      if (password.length < 6) return bad(res, 400, 'Код доступа: минимум 6 символов');
      if (db.users.some(u => u.name.toLowerCase() === name.toLowerCase())) return bad(res, 409, 'Этот позывной уже занят');
      if (db.users.some(u => u.phone === phone)) return bad(res, 409, 'Этот номер уже зарегистрирован');

      const salt = crypto.randomBytes(16).toString('hex');
      const code = genCode();
      pendingRegs.set(phone, {
        name, phone, salt,
        hash: hashPass(password, salt),
        code,
        exp: Date.now() + CODE_TTL,
        sentAt: Date.now(),
        tries: 0,
      });

      let delivery;
      try {
        delivery = await deliverCode(phone, code);
      } catch (e) {
        pendingRegs.delete(phone);
        console.error(e);
        return bad(res, 502, 'Не удалось отправить код. Попробуйте позже');
      }
      return json(res, 200, {
        pending: true,
        phone,
        demo: delivery.via === 'demo',
        demoCode: delivery.via === 'demo' ? code : undefined,
        tgLink: delivery.tgLink,
        via: delivery.via,
        retryIn: CODE_COOLDOWN / 1000,
      });
    }

    if (p === '/api/register/code') {
      const phone = normalizePhone(body.phone);
      const pending = phone ? pendingRegs.get(phone) : null;
      if (!pending) return bad(res, 410, 'Регистрация устарела — начните заново');
      const wait = CODE_COOLDOWN - (Date.now() - pending.sentAt);
      if (wait > 0) return bad(res, 429, `Повторно можно через ${Math.ceil(wait / 1000)} с`);

      pending.code = genCode();
      pending.exp = Date.now() + CODE_TTL;
      pending.sentAt = Date.now();
      pending.tries = 0;
      let delivery;
      try {
        delivery = await deliverCode(phone, pending.code);
      } catch (e) {
        console.error(e);
        return bad(res, 502, 'Не удалось отправить код. Попробуйте позже');
      }
      return json(res, 200, {
        pending: true,
        phone,
        demo: delivery.via === 'demo',
        demoCode: delivery.via === 'demo' ? pending.code : undefined,
        tgLink: delivery.tgLink,
        via: delivery.via,
        retryIn: CODE_COOLDOWN / 1000,
      });
    }

    if (p === '/api/register/verify') {
      const phone = normalizePhone(body.phone);
      const code = String(body.code || '').replace(/\D/g, '');
      const pending = phone ? pendingRegs.get(phone) : null;
      if (!pending) return bad(res, 410, 'Код устарел — начните регистрацию заново');
      if (pending.exp < Date.now()) {
        pendingRegs.delete(phone);
        return bad(res, 410, 'Код истёк — начните регистрацию заново');
      }
      if (pending.tries >= MAX_CODE_TRIES) {
        pendingRegs.delete(phone);
        return bad(res, 429, 'Слишком много попыток — начните регистрацию заново');
      }
      pending.tries += 1;
      if (!sameCode(pending.code, code)) {
        return bad(res, 400, `Неверный код. Осталось попыток: ${MAX_CODE_TRIES - pending.tries}`);
      }
      if (db.users.some(u => u.phone === phone)) {
        pendingRegs.delete(phone);
        return bad(res, 409, 'Этот номер уже зарегистрирован');
      }
      if (db.users.some(u => u.name.toLowerCase() === pending.name.toLowerCase())) {
        pendingRegs.delete(phone);
        return bad(res, 409, 'Этот позывной уже занят');
      }

      const user = {
        id: newId(),
        name: pending.name,
        phone,
        bio: '',
        salt: pending.salt,
        hash: pending.hash,
        createdAt: Date.now(),
      };
      db.users.push(user);
      pendingRegs.delete(phone);
      save();
      startSession(user, res);
      emit('refresh', {});
      return json(res, 200, { user: publicUser(user, true) });
    }

    const identifier = String(body.login || body.name || '').trim();
    if (!identifier) return bad(res, 400, 'Укажите телефон или позывной');
    const phone = normalizePhone(identifier);
    const user = phone
      ? db.users.find(u => u.phone === phone)
      : db.users.find(u => u.name.toLowerCase() === identifier.toLowerCase());
    let ok = false;
    if (user) {
      try { ok = crypto.timingSafeEqual(Buffer.from(user.hash, 'hex'), Buffer.from(hashPass(password, user.salt), 'hex')); }
      catch { ok = false; }
    }
    if (!ok) return bad(res, 401, 'Неверный номер/позывной или код доступа');
    startSession(user, res);
    return json(res, 200, { user: publicUser(user, true) });
  }

  const user = authUser(req);
  if (!user) return bad(res, 401, 'Нужен вход');

  if (p === '/api/logout' && method === 'POST') {
    delete db.sessions[cookieMap(req).sid];
    save();
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    emit('presence', presencePayload());
    return json(res, 200, { ok: true });
  }

  if (p === '/api/me') return json(res, 200, { user: publicUser(user, true) });

  if (p === '/api/profile' && method === 'POST') {
    const body = await readBody(req);
    if (body.name !== undefined) {
      const name = String(body.name || '').trim();
      if (name.length < 2 || name.length > 24) return bad(res, 400, 'Позывной: от 2 до 24 символов');
      if (!/^[\p{L}\p{N} _.@-]+$/u.test(name)) return bad(res, 400, 'В позывном только буквы, цифры, пробел и _.@-');
      if (db.users.some(u => u.id !== user.id && u.name.toLowerCase() === name.toLowerCase())) return bad(res, 409, 'Этот позывной уже занят');
      user.name = name;
    }
    if (body.bio !== undefined) user.bio = String(body.bio || '').trim().slice(0, 140);

    if (body.avatar && body.avatar.data) {
      const type = String(body.avatar.type || '');
      if (!AVATAR_TYPES.has(type)) return bad(res, 400, 'Аватар — только PNG, JPEG, WebP или GIF');
      const raw = String(body.avatar.data);
      if (raw.length > 3 * 1024 * 1024) return bad(res, 413, 'Аватар больше 2 МБ');
      const buf = Buffer.from(raw, 'base64');
      if (!buf.length) return bad(res, 400, 'Пустой файл');
      if (buf.length > 2 * 1024 * 1024) return bad(res, 413, 'Аватар больше 2 МБ');
      const aid = newId();
      fs.writeFileSync(path.join(UPLOADS, aid), buf);
      const old = db.avatars[user.id];
      db.avatars[user.id] = { id: aid, type, size: buf.length };
      if (old) { try { fs.unlinkSync(path.join(UPLOADS, old.id)); } catch { /* уже нет */ } }
    }

    save();
    emit('refresh', {});
    return json(res, 200, { user: publicUser(user, true) });
  }

  if (p === '/api/chat-avatar' && method === 'POST') {
    const body = await readBody(req);
    const chat = findChat(String(body.chatId || ''));
    if (!chat) return bad(res, 404, 'Чат не найден');
    if (chat.admin !== user.id) return bad(res, 403, 'Только админ группы');
    const type = String(body.type || '');
    if (!AVATAR_TYPES.has(type)) return bad(res, 400, 'Только PNG, JPEG, WebP или GIF');
    const raw = String(body.data || '');
    if (raw.length > 3 * 1024 * 1024) return bad(res, 413, 'Аватар больше 2 МБ');
    const buf = Buffer.from(raw, 'base64');
    if (!buf.length) return bad(res, 400, 'Пустой файл');
    if (buf.length > 2 * 1024 * 1024) return bad(res, 413, 'Аватар больше 2 МБ');
    const aid = newId();
    fs.writeFileSync(path.join(UPLOADS, aid), buf);
    const old = db.avatars[chat.id];
    db.avatars[chat.id] = { id: aid, type, size: buf.length };
    if (old) {
      try { fs.unlinkSync(path.join(UPLOADS, old.id)); } catch { /* уже нет */ }
    }
    save();
    emit('refresh', {}, c => chatMembers(chat).includes(c.uid));
    return json(res, 200, { chat: publicChat(chat, user) });
  }

  const avatarMatch = p.match(/^\/api\/avatar\/([a-f0-9]{32})$/);
  if (avatarMatch) {
    const ownerId = Object.keys(db.avatars).find(uid => db.avatars[uid].id === avatarMatch[1]);
    if (!ownerId) return bad(res, 404, 'Аватар не найден');
    const meta = db.avatars[ownerId];
    const file = path.join(UPLOADS, meta.id);
    if (!fs.existsSync(file)) return bad(res, 404, 'Аватар не найден');
    res.writeHead(200, {
      'Content-Type': meta.type,
      'Content-Length': meta.size,
      'Cache-Control': 'private, max-age=86400',
    });
    return fs.createReadStream(file).pipe(res);
  }

  if (p === '/api/users') {
    const online = onlineSet();
    return json(res, 200, { users: db.users.map(u => ({ ...publicUser(u), online: online.has(u.id) })) });
  }

  if (p === '/api/calls' && method === 'POST') {
    const body = await readBody(req);
    const chat = findChat(String(body.chatId || ''));
    if (!chat || !isMember(chat, user)) return bad(res, 403, 'Нет доступа');
    if (chat.type !== 'direct') return bad(res, 400, 'Звонки только в личных чатах');
    const peer = chatMembers(chat).find(id => id !== user.id);
    if (!peer) return bad(res, 400, 'Некому звонить');
    if ([...calls.values()].some(c => c.chatId === chat.id)) return bad(res, 409, 'В этом чате уже идёт звонок');
    const call = { id: newId(), chatId: chat.id, from: user.id, fromName: user.name, to: peer, state: 'ringing', startedAt: Date.now() };
    calls.set(call.id, call);
    emit('call-incoming', call, c => c.uid === peer);
    return json(res, 200, { call });
  }

  const callMatch = p.match(/^\/api\/calls\/([a-f0-9]{32})(?:\/(answer|decline|end|signal))?$/);
  if (callMatch) {
    const call = calls.get(callMatch[1]);
    if (!call) return bad(res, 404, 'Звонок не найден');
    if (call.from !== user.id && call.to !== user.id) return bad(res, 403, 'Нет доступа');
    const action = callMatch[2] || '';
    if (!action && method === 'GET') return json(res, 200, { call });
    if (action === 'answer' && method === 'POST') {
      if (call.to !== user.id) return bad(res, 403, 'Отвечает только получатель');
      if (call.state !== 'ringing') return bad(res, 409, 'Звонок уже обработан');
      call.state = 'active';
      emit('call-answered', call, c => c.uid === call.from);
      return json(res, 200, { call });
    }
    if (action === 'decline' && method === 'POST') {
      if (call.to !== user.id) return bad(res, 403, 'Отклонить может только получатель');
      calls.delete(call.id);
      emit('call-ended', { id: call.id, reason: 'declined' }, c => c.uid === call.from);
      return json(res, 200, { ok: true });
    }
    if (action === 'end' && method === 'POST') {
      calls.delete(call.id);
      emit('call-ended', { id: call.id, reason: 'ended' }, c => c.uid === call.from || c.uid === call.to);
      return json(res, 200, { ok: true });
    }
    if (action === 'signal' && method === 'POST') {
      const body = await readBody(req);
      const peer = call.from === user.id ? call.to : call.from;
      emit('call-signal', { id: call.id, from: user.id, type: String(body.type || ''), data: body.data }, c => c.uid === peer);
      return json(res, 200, { ok: true });
    }
    return bad(res, 405, 'Метод не поддерживается');
  }

  if (p === '/api/sticker-packs' && method === 'GET') {
    const added = (db.prefs[user.id] || {}).stickers || {};
    const packs = db.stickerPacks.filter(pack => pack.ownerId === user.id || added[pack.id]);
    return json(res, 200, { packs: packs.map(pack => packView(pack, user)) });
  }

  if (p === '/api/sticker-packs' && method === 'POST') {
    const body = await readBody(req);
    const name = String(body.name || '').trim().slice(0, 32);
    if (!name) return bad(res, 400, 'Название пака: 1–32 символа');
    if (db.stickerPacks.filter(pack => pack.ownerId === user.id).length >= MAX_PACKS_PER_USER) {
      return bad(res, 400, `Не больше ${MAX_PACKS_PER_USER} паков на пользователя`);
    }
    const pack = { id: newId(), name, ownerId: user.id, createdAt: Date.now(), stickers: [] };
    db.stickerPacks.push(pack);
    save();
    return json(res, 200, { pack: packView(pack, user) });
  }

  const packStickerMatch = p.match(/^\/api\/sticker-packs\/([a-f0-9]{32})\/stickers$/);
  if (packStickerMatch && method === 'POST') {
    const pack = db.stickerPacks.find(x => x.id === packStickerMatch[1]);
    if (!pack) return bad(res, 404, 'Пак не найден');
    if (pack.ownerId !== user.id) return bad(res, 403, 'Это чужой пак');
    if (pack.stickers.length >= MAX_STICKERS_PER_PACK) {
      return bad(res, 400, `В паке уже ${MAX_STICKERS_PER_PACK} стикеров`);
    }

    const body = await readBody(req);
    const type = String(body.type || '');
    if (!AVATAR_TYPES.has(type)) return bad(res, 400, 'Стикер: PNG, JPEG, WebP или GIF');
    const raw = String(body.data || '');
    if (raw.length > MAX_STICKER_SIZE * 1.4) return bad(res, 413, 'Стикер больше 512 КБ');
    const buf = Buffer.from(raw, 'base64');
    if (!buf.length) return bad(res, 400, 'Пустой файл');
    if (buf.length > MAX_STICKER_SIZE) return bad(res, 413, 'Стикер больше 512 КБ');

    const sticker = { id: newId(), type, size: buf.length };
    fs.writeFileSync(path.join(UPLOADS, sticker.id), buf);
    pack.stickers.push(sticker);
    save();
    return json(res, 200, { pack: packView(pack, user) });
  }

  const packAddMatch = p.match(/^\/api\/sticker-packs\/([a-f0-9]{32})\/add$/);
  if (packAddMatch && method === 'POST') {
    const pack = db.stickerPacks.find(x => x.id === packAddMatch[1]);
    if (!pack) return bad(res, 404, 'Пак не найден');
    db.prefs[user.id] = db.prefs[user.id] || {};
    db.prefs[user.id].stickers = db.prefs[user.id].stickers || {};
    db.prefs[user.id].stickers[pack.id] = true;
    save();
    return json(res, 200, { pack: packView(pack, user) });
  }

  const stickerPackMatch = p.match(/^\/api\/sticker\/([a-f0-9]{32})\/pack$/);
  if (stickerPackMatch && method === 'GET') {
    const pack = db.stickerPacks.find(x => x.stickers.some(s => s.id === stickerPackMatch[1]));
    if (!pack) return bad(res, 404, 'Пак не найден');
    return json(res, 200, { pack: packView(pack, user) });
  }

  const stickerMatch = p.match(/^\/api\/sticker\/([a-f0-9]{32})$/);
  if (stickerMatch) {
    const sticker = findSticker(stickerMatch[1]);
    if (!sticker) return bad(res, 404, 'Стикер не найден');
    const file = path.join(UPLOADS, sticker.id);
    if (!fs.existsSync(file)) return bad(res, 404, 'Стикер не найден');
    res.writeHead(200, {
      'Content-Type': sticker.type,
      'Content-Length': sticker.size,
      'Cache-Control': 'private, max-age=86400',
    });
    return fs.createReadStream(file).pipe(res);
  }

  if (p === '/api/chats' && method === 'GET') {
    const chats = db.chats
      .filter(c => isMember(c, user))
      .map(c => publicChat(c, user))
      .filter(c => !c.hiddenAt || (c.last && c.last.ts > c.hiddenAt));
    return json(res, 200, { chats });
  }

  if (p === '/api/chats' && method === 'POST') {
    const body = await readBody(req);
    const title = String(body.title || '').trim();
    if (title) {
      if (title.length < 2 || title.length > 40) return bad(res, 400, 'Название группы: 2–40 символов');
      const requested = Array.isArray(body.memberIds) ? body.memberIds.map(String) : [];
      const members = [...new Set([user.id, ...requested])].filter(id => db.users.some(u => u.id === id));
      if (members.length < 2) return bad(res, 400, 'Добавьте хотя бы одного участника');
      const chat = { id: 'g:' + newId(), type: 'group', title, members, admin: user.id, createdAt: Date.now() };
      db.chats.push(chat);
      save();
      const ids = new Set(members);
      emit('refresh', {}, c => ids.has(c.uid));
      return json(res, 201, { chat: publicChat(chat, user) });
    }
    const other = db.users.find(u => u.id === String(body.userId || ''));
    if (!other) return bad(res, 404, 'Пользователь не найден');
    if (other.id === user.id) return bad(res, 400, 'Нельзя начать чат с самим собой');
    const id = 'd:' + [user.id, other.id].sort().join(':');
    let chat = findChat(id);
    if (!chat) {
      chat = { id, type: 'direct', members: [user.id, other.id].sort(), createdAt: Date.now() };
      db.chats.push(chat);
      save();
      emit('refresh', {}, c => c.uid === user.id || c.uid === other.id);
    }
    return json(res, 200, { chat: publicChat(chat, user) });
  }

  const groupChat = p.match(/^\/api\/chats\/(g:[a-f0-9]{32})$/);
  if (groupChat && method === 'PATCH') {
    const chat = findChat(groupChat[1]);
    if (!chat) return bad(res, 404, 'Чат не найден');
    if (chat.admin !== user.id) return bad(res, 403, 'Только админ группы');
    const body = await readBody(req);
    const title = String(body.title || '').trim();
    if (title.length < 2 || title.length > 40) return bad(res, 400, 'Название: 2–40 символов');
    chat.title = title;
    save();
    emit('refresh', {}, c => chatMembers(chat).includes(c.uid));
    return json(res, 200, { chat: publicChat(chat, user) });
  }

  const groupMembers = p.match(/^\/api\/chats\/(g:[a-f0-9]{32})\/members$/);
  if (groupMembers && method === 'POST') {
    const chat = findChat(groupMembers[1]);
    if (!chat) return bad(res, 404, 'Чат не найден');
    if (chat.admin !== user.id) return bad(res, 403, 'Только админ группы');
    const body = await readBody(req);
    const target = db.users.find(u => u.id === String(body.userId || ''));
    if (!target) return bad(res, 404, 'Пользователь не найден');
    if (body.action === 'remove') {
      if (target.id === chat.admin) return bad(res, 400, 'Нельзя удалить админа');
      chat.members = chat.members.filter(id => id !== target.id);
    } else if (!chat.members.includes(target.id)) {
      chat.members.push(target.id);
    }
    save();
    const ids = new Set(chatMembers(chat));
    ids.add(target.id);
    emit('refresh', {}, c => ids.has(c.uid));
    return json(res, 200, { chat: publicChat(chat, user) });
  }

  const pinMatch = p.match(/^\/api\/chats\/([^/]+)\/pin$/);
  if (pinMatch && method === 'POST') {
    const chat = findChat(pinMatch[1]);
    if (!chat) return bad(res, 404, 'Чат не найден');
    if (!isMember(chat, user)) return bad(res, 403, 'Нет доступа к чату');
    const body = await readBody(req);
    const messageId = String(body.messageId || '');
    const message = db.messages.find(m => m.id === messageId && m.chatId === chat.id);
    if (!message) return bad(res, 404, 'Сообщение не найдено');
    chat.pinned = chat.pinned === messageId ? null : messageId;
    save();
    const ids = new Set(chatMembers(chat));
    emit('refresh', {}, c => ids.has(c.uid));
    return json(res, 200, { pinned: chat.pinned });
  }

  if (p === '/api/saved' && method === 'GET') {
    const ids = db.saved[user.id] || [];
    const items = [];
    for (const id of ids) {
      const message = db.messages.find(m => m.id === id);
      if (!message) continue;
      const chat = findChat(message.chatId);
      if (!chat || !isMember(chat, user)) continue;
      items.push({
        id: message.id,
        chatId: message.chatId,
        chatTitle: chat.title || 'Чат',
        name: message.name,
        text: message.text || (message.file ? 'Файл' : message.sticker ? 'Стикер' : ''),
        ts: message.ts,
      });
    }
    items.sort((a, b) => b.ts - a.ts);
    return json(res, 200, { saved: items });
  }

  if (p === '/api/saved' && method === 'POST') {
    const body = await readBody(req);
    const message = db.messages.find(m => m.id === String(body.messageId || ''));
    if (!message) return bad(res, 404, 'Сообщение не найдено');
    const chat = findChat(message.chatId);
    if (!chat || !isMember(chat, user)) return bad(res, 403, 'Нет доступа');
    const list = db.saved[user.id] = db.saved[user.id] || [];
    const at = list.indexOf(message.id);
    if (at >= 0) list.splice(at, 1);
    else list.unshift(message.id);
    save();
    return json(res, 200, { saved: at < 0 });
  }

  if (p === '/api/prefs' && method === 'POST') {
    const body = await readBody(req);
    const chat = findChat(String(body.chatId || ''));
    if (!chat) return bad(res, 404, 'Чат не найден');
    if (!isMember(chat, user)) return bad(res, 403, 'Нет доступа к чату');

    const stored = db.prefs[user.id] = db.prefs[user.id] || {};
    for (const key of ['pinned', 'muted', 'archived', 'walls', 'cleared', 'hidden']) {
      stored[key] = stored[key] || {};
    }

    const toggle = (field, value) => {
      if (typeof value !== 'boolean') return;
      if (value) stored[field][chat.id] = Date.now();
      else delete stored[field][chat.id];
    };

    toggle('pinned', body.pinned);
    toggle('muted', body.muted);
    toggle('archived', body.archived);
    toggle('hidden', body.hidden);

    if (typeof body.wallpaper === 'string') {
      if (body.wallpaper && !WALLPAPERS.has(body.wallpaper)) return bad(res, 400, 'Неизвестные обои');
      if (body.wallpaper) stored.walls[chat.id] = body.wallpaper;
      else delete stored.walls[chat.id];
    }

    if (body.clear === true) {
      stored.cleared[chat.id] = Date.now();
      db.reads[`${user.id}:${chat.id}`] = Date.now();
    }

    save();
    return json(res, 200, { chat: publicChat(chat, user) });
  }

  if (p === '/api/search' && method === 'GET') {
    const query = String(url.searchParams.get('q') || '').trim().toLowerCase();
    if (query.length < 2) return json(res, 200, { results: [] });
    const results = [];
    for (const message of db.messages) {
      if (!message.text || !message.text.toLowerCase().includes(query)) continue;
      const chat = findChat(message.chatId);
      if (!chat || !isMember(chat, user)) continue;
      const cleared = chatPrefs(user.id).cleared[chat.id] || 0;
      if (message.ts <= cleared) continue;
      let title = chat.title || 'Общий чат';
      if (chat.type === 'direct') {
        const other = db.users.find(u => u.id === chat.members.find(id => id !== user.id));
        title = other ? other.name : 'Личный чат';
      }
      results.push({
        id: message.id,
        chatId: chat.id,
        chatTitle: title,
        name: message.name,
        text: message.text.slice(0, 200),
        ts: message.ts,
      });
    }
    return json(res, 200, { results: results.sort((a, b) => b.ts - a.ts).slice(0, 30) });
  }

  if (p === '/api/messages' && method === 'GET') {
    const chatId = url.searchParams.get('chatId') || '';
    const chat = findChat(chatId);
    if (!chat) return bad(res, 404, 'Чат не найден');
    if (!isMember(chat, user)) return bad(res, 403, 'Нет доступа к чату');
    const cleared = chatPrefs(user.id).cleared[chatId] || 0;
    const messages = db.messages.filter(m => m.chatId === chatId && m.ts > cleared).slice(-300);
    return json(res, 200, { messages });
  }

  if (p === '/api/messages' && method === 'POST') {
    const body = await readBody(req);
    const chatId = String(body.chatId || '');
    const chat = findChat(chatId);
    if (!chat) return bad(res, 404, 'Чат не найден');
    if (!isMember(chat, user)) return bad(res, 403, 'Нет доступа к чату');

    const text = String(body.text || '').trim().slice(0, 4000);
    let sticker = null;
    if (typeof body.sticker === 'string' && STICKERS.has(body.sticker)) {
      sticker = body.sticker;
    } else if (body.sticker && typeof body.sticker === 'object' && body.sticker.id) {
      const found = findSticker(String(body.sticker.id));
      if (!found) return bad(res, 400, 'Стикер не найден');
      sticker = { id: found.id, type: found.type };
    }
    let file = null;
    if (body.file && body.file.data) {
      const name = String(body.file.name || 'файл').slice(0, 120);
      const type = String(body.file.type || 'application/octet-stream').slice(0, 100);
      const raw = String(body.file.data);
      if (raw.length > MAX_FILE * 1.4) return bad(res, 413, 'Файл больше 6 МБ');
      const buf = Buffer.from(raw, 'base64');
      if (!buf.length) return bad(res, 400, 'Пустой файл');
      if (buf.length > MAX_FILE) return bad(res, 413, 'Файл больше 6 МБ');
      const fid = newId();
      fs.writeFileSync(path.join(UPLOADS, fid), buf);
      db.files[fid] = { name, type, size: buf.length, chatId };
      file = { id: fid, name, type, size: buf.length };
    }
    if (!text && !file && !sticker) return bad(res, 400, 'Пустое сообщение');

    let reply = null;
    if (body.replyTo) {
      const source = db.messages.find(m => m.id === String(body.replyTo) && m.chatId === chatId);
      if (source) {
        const snippet = source.text || (source.file ? 'Файл' : source.sticker ? 'Стикер' : '');
        reply = {
          id: source.id,
          userId: source.userId,
          name: source.name,
          text: snippet.slice(0, 120),
        };
      }
    }

    const msg = { id: newId(), chatId, userId: user.id, name: user.name, text, sticker: sticker || null, file, reply, ts: Date.now() };
    db.messages.push(msg);
    save();

    const memberIds = new Set(chatMembers(chat));
    emit('message', msg, c => memberIds.has(c.uid));
    return json(res, 200, { message: msg });
  }

  if (p === '/api/upload' && method === 'POST') {
    const chatId = url.searchParams.get('chatId') || '';
    const chat = findChat(chatId);
    if (!chat || !isMember(chat, user)) return bad(res, 403, 'Нет доступа');
    let name = 'файл';
    let text = '';
    try { name = decodeURIComponent(String(req.headers['x-file-name'] || 'файл')); } catch {}
    try { text = decodeURIComponent(String(req.headers['x-text'] || '')); } catch {}
    name = name.slice(0, 120);
    text = text.slice(0, 4000);
    const type = String(req.headers['x-file-type'] || 'application/octet-stream').slice(0, 100);
    const fid = newId();
    const filePath = path.join(UPLOADS, fid);
    let size = 0;
    let tooBig = false;
    try {
      await new Promise((resolve, reject) => {
        const out = fs.createWriteStream(filePath);
        req.on('data', chunk => {
          size += chunk.length;
          if (size > MAX_UPLOAD && !tooBig) {
            tooBig = true;
            req.destroy();
            reject(new Error('too big'));
          }
        });
        req.on('error', reject);
        out.on('error', reject);
        out.on('finish', resolve);
        req.pipe(out);
      });
    } catch {
      try { fs.unlinkSync(filePath); } catch {}
      return bad(res, 413, 'Файл больше 100 МБ');
    }
    if (!size) {
      try { fs.unlinkSync(filePath); } catch {}
      return bad(res, 400, 'Пустой файл');
    }
    db.files[fid] = { name, type, size, chatId };
    let reply = null;
    const replyTo = String(req.headers['x-reply-to'] || '');
    if (replyTo) {
      const source = db.messages.find(m => m.id === replyTo && m.chatId === chatId);
      if (source) {
        const snippet = source.text || (source.file ? 'Файл' : source.sticker ? 'Стикер' : '');
        reply = { id: source.id, userId: source.userId, name: source.name, text: snippet.slice(0, 120) };
      }
    }
    const msg = { id: newId(), chatId, userId: user.id, name: user.name, text, sticker: null, file: { id: fid, name, type, size }, reply, ts: Date.now() };
    db.messages.push(msg);
    save();
    emit('message', msg, c => chatMembers(chat).includes(c.uid));
    return json(res, 200, { message: msg });
  }
  const forwardMatch = p.match(/^\/api\/messages\/([a-f0-9]{32})\/forward$/);
  if (forwardMatch && method === 'POST') {
    const source = db.messages.find(m => m.id === forwardMatch[1]);
    if (!source) return bad(res, 404, 'Сообщение не найдено');
    const sourceChat = findChat(source.chatId);
    if (!sourceChat || !isMember(sourceChat, user)) return bad(res, 403, 'Нет доступа');
    const body = await readBody(req);
    const target = findChat(String(body.chatId || ''));
    if (!target) return bad(res, 404, 'Чат не найден');
    if (!isMember(target, user)) return bad(res, 403, 'Нет доступа к чату');

    const msg = {
      id: newId(),
      chatId: target.id,
      userId: user.id,
      name: user.name,
      text: source.text || '',
      sticker: source.sticker || null,
      file: source.file || null,
      reply: null,
      fwd: { name: source.name, text: (source.text || '').slice(0, 120) },
      ts: Date.now(),
    };
    db.messages.push(msg);
    save();
    const memberIds = new Set(chatMembers(target));
    emit('message', msg, c => memberIds.has(c.uid));
    return json(res, 200, { message: msg });
  }

  const messageAction = p.match(/^\/api\/messages\/([a-f0-9]{32})\/(reaction|edit|delete)$/);
  if (messageAction && method === 'POST') {
    const message = db.messages.find(m => m.id === messageAction[1]);
    if (!message) return bad(res, 404, 'Сообщение не найдено');
    const chat = findChat(message.chatId);
    if (!chat || !isMember(chat, user)) return bad(res, 403, 'Нет доступа');
    const memberIds = new Set(chatMembers(chat));
    const body = await readBody(req);

    if (messageAction[2] === 'reaction') {
      const emoji = String(body.emoji || '');
      if (!REACTIONS.has(emoji)) return bad(res, 400, 'Неизвестная реакция');
      message.reactions = message.reactions || {};
      const list = message.reactions[emoji] || [];
      const index = list.indexOf(user.id);
      if (index >= 0) list.splice(index, 1);
      else list.push(user.id);
      if (list.length) message.reactions[emoji] = list;
      else delete message.reactions[emoji];
      save();
      emit('message-updated', message, c => memberIds.has(c.uid));
      return json(res, 200, { message });
    }

    if (messageAction[2] === 'edit') {
      if (message.userId !== user.id) return bad(res, 403, 'Можно редактировать только свои сообщения');
      if (message.sticker) return bad(res, 400, 'Стикер нельзя отредактировать');
      const text = String(body.text || '').trim().slice(0, 4000);
      if (!text) return bad(res, 400, 'Текст не может быть пустым');
      message.edits = message.edits || [];
      message.edits.push({ text: message.text, ts: Date.now() });
      if (message.edits.length > 10) message.edits.shift();
      message.text = text;
      message.editedAt = Date.now();
      save();
      emit('message-updated', message, c => memberIds.has(c.uid));
      return json(res, 200, { message });
    }

    if (message.userId !== user.id) return bad(res, 403, 'Можно удалять только свои сообщения');
    db.messages = db.messages.filter(m => m.id !== message.id);
    save();
    emit('message-deleted', { id: message.id, chatId: message.chatId }, c => memberIds.has(c.uid));
    return json(res, 200, { ok: true });
  }

  if (p === '/api/typing' && method === 'POST') {
    const body = await readBody(req);
    const chat = findChat(String(body.chatId || ''));
    if (!chat || !isMember(chat, user)) return bad(res, 403, 'Нет доступа');
    const memberIds = new Set(chatMembers(chat));
    emit('typing', { chatId: chat.id, userId: user.id, name: user.name }, c => memberIds.has(c.uid) && c.uid !== user.id);
    return json(res, 200, { ok: true });
  }

  if (p === '/api/read' && method === 'POST') {
    const body = await readBody(req);
    const chat = findChat(String(body.chatId || ''));
    if (!chat) return bad(res, 404, 'Чат не найден');
    if (!isMember(chat, user)) return bad(res, 403, 'Нет доступа к чату');
    db.reads[`${user.id}:${chat.id}`] = Date.now();
    save();
    return json(res, 200, { ok: true });
  }

  const fileMatch = p.match(/^\/api\/file\/([a-f0-9]{32})$/);
  if (fileMatch) {
    const meta = db.files[fileMatch[1]];
    if (!meta) return bad(res, 404, 'Файл не найден');
    const chat = findChat(meta.chatId);
    if (!chat || !isMember(chat, user)) return bad(res, 403, 'Нет доступа');
    const file = path.join(UPLOADS, fileMatch[1]);
    if (!fs.existsSync(file)) return bad(res, 404, 'Файл не найден');
    const asciiName = meta.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    const disp = meta.type.startsWith('image/') ? 'inline' : 'attachment';
    res.writeHead(200, {
      'Content-Type': meta.type,
      'Content-Length': meta.size,
      'Content-Disposition': `${disp}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
      'Cache-Control': 'private, max-age=86400',
    });
    return fs.createReadStream(file).pipe(res);
  }

  if (p === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    const client = { res, uid: user.id };
    streams.add(client);
    res.write(`event: presence\ndata: ${JSON.stringify(presencePayload())}\n\n`);
    emit('presence', presencePayload());
    req.on('close', () => {
      streams.delete(client);
      const account = db.users.find(u => u.id === user.id);
      if (account) { account.lastSeen = Date.now(); save(); }
      emit('presence', presencePayload());
    });
    return;
  }

  return bad(res, 404, 'Неизвестный метод API');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname);
  const file = path.resolve(PUBLIC, '.' + path.normalize('/' + rel));
  if (file !== PUBLIC && !file.startsWith(PUBLIC + path.sep)) return bad(res, 403, 'Запрещено');
  fs.readFile(file, (e, buf) => {
    if (e) return bad(res, 404, 'Страница не найдена');
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  try {
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return bad(res, 405, 'Метод не поддерживается');
    return serveStatic(req, res, url.pathname);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) bad(res, e.status || 500, e.status ? e.message : 'Внутренняя ошибка сервера');
  }
});

setInterval(() => {
  for (const client of streams) {
    try { client.res.write(': ping\n\n'); } catch { /* поток закрыт */ }
  }
}, 25000).unref();

initTelegram();

initData().then(() => {
server.listen(PORT, '0.0.0.0', () => {
  const url = `http://localhost:${PORT}`;
  console.log(`MoonLight started: ${url}`);
  if (process.env.OPEN_BROWSER === '1') {
    const cmd = process.platform === 'win32'
      ? `start "" "${url}"`
      : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd, () => {});
  }
  if (!smsConfigured) {
    console.log('No SMS provider: confirmation codes go to this window and data/sms.log');
    console.log('For real SMS set SMSRU_API_KEY before starting the server.');
  }
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) console.log(`  в локальной сети: http://${net.address}:${PORT}`);
    }
  }
});
}).catch(e => {
  console.error('Start failed: ' + e.message);
  process.exit(1);
});
