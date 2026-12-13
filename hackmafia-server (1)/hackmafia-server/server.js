'use strict';
/**
 * 해커 마피아 서버
 *  1) 게임 상태는 서버만 가진다. 브라우저는 "요청"만 보내고 서버가 검사한다.
 *  2) 브라우저에는 그 사람이 볼 수 있는 정보만 보낸다.
 *  3) 시간은 서버가 잰다. 시간이 끝나면 서버가 단계를 넘긴다.
 * 규칙 계산은 game.js, 직군 정의는 roles.js, 이 파일은 방 / 연결 / 타이머 / 전달만 맡는다.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const E = require('./game');
const { ROLES } = require('./roles');

const PORT = process.env.PORT || 3000;
const GRACE_MS = process.env.GRACE_MS !== undefined ? +process.env.GRACE_MS : 20000;   // 끊긴 뒤 이 시간 안에 안 돌아오면 탈락
const MIN_PLAYERS = +process.env.MIN_PLAYERS || 4;
const MAX_PLAYERS = 20;
const UNLIMITED = 185;                                                             // 방 설정에서 밤 시간이 이 값이면 무제한

const now = () => Date.now();
const cleanName = (v) => String(v || '').replace(/[^0-9A-Za-z_가-힣]/g, '').slice(0, 10);
const cleanRoom = (v) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, 16);
const cleanText = (v) => String(v || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 80);
const hashPw = (pw, salt) => crypto.scryptSync(String(pw || ''), salt, 32).toString('hex');
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/* ---------- 방 ---------- */
const rooms = new Map();

function newMember(id, ws) { return { id, ws, connected: true, token: crypto.randomBytes(16).toString('hex'), grace: null }; }
function newRoom(name, pw, cfg, host) {
  const salt = crypto.randomBytes(8).toString('hex');
  return { name, salt, pwHash: hashPw(pw, salt), cfg: E.sanitizeCfg(cfg), host: host.id, phase: 'lobby', sub: null, deadline: 0,
    timer: null, members: new Map([[host.id, host]]), G: null };
}
function sendTo(m, obj) { if (m && m.ws && m.ws.readyState === 1) m.ws.send(JSON.stringify(obj)); }
function broadcast(room, obj) { for (const m of room.members.values()) sendTo(m, obj); }
const gp = (room, id) => (room.G ? E.P(room.G, id) : null);
const connectedCount = (room) => [...room.members.values()].filter((m) => m.connected).length;

/* ---------- 전달 (엔진이 쌓은 알림을 대상에게만 보낸다) ---------- */
function flush(room) {
  const G = room.G; if (!G) return;
  const out = G.out.splice(0);
  for (const e of out) {
    const msg = e.kind === 'inbox' ? { t: 'inbox', day: e.day, text: e.text } : { t: 'chat', ch: e.ch, sys: true, text: e.text };
    if (e.to === '*') broadcast(room, msg);
    else if (e.to === 'dead') { for (const m of room.members.values()) { const p = gp(room, m.id); if (p && (!p.alive || p.role === 'proxy')) sendTo(m, msg); } }
    else sendTo(room.members.get(e.to), msg);
  }
}
function viewFor(room, m) {
  const base = { t: 'state', room: room.name, host: room.host, you: m.id, phase: room.phase, sub: room.sub, deadline: room.deadline,
    serverNow: now(), cfg: room.cfg, day: room.G ? room.G.day : 0 };
  if (room.phase === 'lobby') { base.players = [...room.members.values()].map((x) => ({ id: x.id, online: x.connected })); return base; }
  const me = gp(room, m.id);
  const v = E.viewFor(room.G, me, room.sub);
  v.players.forEach((p) => { p.online = room.members.get(p.id).connected; });
  return Object.assign(base, v);
}
function pushState(room) { for (const m of room.members.values()) sendTo(m, viewFor(room, m)); }
function sync(room) { flush(room); pushState(room); }

/* ---------- 단계 진행 ---------- */
function setTimer(room, sec, fn) {
  clearTimeout(room.timer);
  room.deadline = sec ? now() + sec * 1000 : 0;
  room.timer = sec ? setTimeout(fn, sec * 1000) : null;
}
function startGame(room) {
  room.G = E.createGame([...room.members.keys()], room.cfg);
  beginNight(room);
}
function beginNight(room) {
  room.phase = 'night'; room.sub = 'night';
  const sec = room.cfg.night >= UNLIMITED ? 0 : room.cfg.night;
  setTimer(room, sec, () => endNight(room));
  sync(room);
  maybeEndNightEarly(room);
}
function mustAct(room, p) {   // 밤에 능력을 쓸 수 있는데 아직 안 쓴 사람
  if (!p.alive || p.lockNight || p.plan) return false;
  return ROLES[p.role].acts.some((a) => a.when !== 'day' && !(a.k.startsWith('dm') && p.dmLeft <= 0));
}
function maybeEndNightEarly(room) {
  if (room.phase !== 'night') return;
  if (room.G.players.some((p) => mustAct(room, p))) return;
  setTimeout(() => { if (room.phase === 'night') endNight(room); }, 800);
}
function endNight(room) {
  if (room.phase !== 'night') return;
  clearTimeout(room.timer);
  const G = room.G;
  E.resolveNight(G);
  room.phase = 'day'; room.sub = 'talk';
  E.checkWin(G);
  if (G.winner) return finish(room);
  G.out.push({ to: '*', kind: 'chat', ch: 'board', sys: true, text: `${G.day}일차 낮입니다. 토론 시간입니다 (${room.cfg.talk}초)` });
  setTimer(room, room.cfg.talk, () => beginVote(room));
  sync(room);
}
function beginVote(room) {
  if (room.phase !== 'day' || room.sub !== 'talk') return;
  room.sub = 'vote';
  room.G.players.forEach((p) => { p.voteFor = null; });
  room.G.out.push({ to: '*', kind: 'chat', ch: 'board', sys: true, text: `투표 시간입니다 (${room.cfg.vote}초). 토론은 닫혔습니다` });
  setTimer(room, room.cfg.vote, () => endVote(room));
  sync(room);
  maybeTallyEarly(room);
}
function maybeTallyEarly(room) {
  if (room.phase !== 'day' || room.sub !== 'vote') return;
  const voters = room.G.players.filter((p) => p.alive && !p.noVote);
  if (voters.every((p) => p.voteFor)) setTimeout(() => { if (room.phase === 'day' && room.sub === 'vote') endVote(room); }, 800);
}
function endVote(room) {
  if (room.phase !== 'day' || room.sub !== 'vote') return;
  clearTimeout(room.timer);
  const G = room.G;
  E.tally(G);
  E.checkWin(G);
  if (G.winner) return finish(room);
  E.toNight(G);
  beginNight(room);
}
function finish(room) {
  room.phase = 'over'; room.sub = null; clearTimeout(room.timer); room.deadline = 0;
  sync(room);
}

/* ---------- 접속 끊김 / 탈주 ---------- */
function dropRoomIfEmpty(room) {
  if (connectedCount(room) === 0) { clearTimeout(room.timer); rooms.delete(room.name); return true; }
  return false;
}
function onDisconnect(room, m) {
  m.connected = false; m.ws = null;
  if (room.phase === 'lobby' || room.phase === 'over') return removeMember(room, m);
  pushState(room);
  if (GRACE_MS <= 0) return desert(room, m);
  m.grace = setTimeout(() => desert(room, m), GRACE_MS);
}
function removeMember(room, m) {
  room.members.delete(m.id);
  if (!room.members.size) { clearTimeout(room.timer); rooms.delete(room.name); return; }
  if (room.host === m.id) room.host = room.members.keys().next().value;
  if (room.phase === 'lobby') pushState(room);
}
function desert(room, m) {
  if (m.connected || !room.members.has(m.id) || room.phase === 'over' || room.phase === 'lobby') return;
  const p = gp(room, m.id);
  if (p && p.alive) {
    p.alive = false; p.cause = 'left'; p.plan = null;
    room.G.out.push({ to: '*', kind: 'chat', ch: 'board', sys: true, text: `${m.id} 계정의 접속이 끊겨 탈락했습니다` });
    room.G.out.push({ to: 'dead', kind: 'chat', ch: 'dead', sys: true, text: `${m.id} 계정이 추방자 채널에 들어왔습니다 (접속 종료)` });
    E.checkWin(room.G);
    if (room.G.winner) return finish(room);
  }
  if (dropRoomIfEmpty(room)) return;
  sync(room);
  if (room.phase === 'night') maybeEndNightEarly(room);
  if (room.phase === 'day') maybeTallyEarly(room);
}

/* ---------- 메시지 처리 ---------- */
function err(ws, text) { ws.send(JSON.stringify({ t: 'error', text })); }
const rate = new WeakMap();
function tooFast(ws) {
  const r = rate.get(ws) || { n: 0, at: now() };
  if (now() - r.at > 2000) { r.n = 0; r.at = now(); }
  r.n++; rate.set(ws, r);
  return r.n > 14;
}

function chatAudience(room, ch, sender) {
  const out = [];
  for (const m of room.members.values()) {
    const p = gp(room, m.id);
    if (ch === 'board' || !p) out.push(m);
    else if (ch === 'secret' && E.isH(p)) out.push(m);
    else if (ch === 'dead' && (!p.alive || p.role === 'proxy')) out.push(m);
  }
  return out;
}

function handle(ws, ctx, msg) {
  if (!msg || typeof msg.t !== 'string') return;
  if (tooFast(ws)) return err(ws, '요청이 너무 빠릅니다');
  const room = ctx.room, me = ctx.me;

  if (msg.t === 'create' || msg.t === 'join') {
    if (room) return err(ws, '이미 방에 들어 있습니다');
    const name = cleanName(msg.name), rn = cleanRoom(msg.room);
    if (name.length < 2) return err(ws, '이름은 2~10자의 한글·영문·숫자·_ 만 쓸 수 있습니다');
    if (rn.length < 2) return err(ws, '방 이름은 2자 이상 입력해 주세요');
    let r = rooms.get(rn);
    const m = newMember(name, ws);
    if (msg.t === 'create') {
      if (r) return err(ws, '같은 이름의 방이 이미 있습니다');
      r = newRoom(rn, msg.pw, msg.cfg, m); rooms.set(rn, r);
    } else {
      if (!r || !safeEq(hashPw(msg.pw, r.salt), r.pwHash)) return err(ws, '방이 없거나 암호가 맞지 않습니다');
      if (r.phase !== 'lobby') return err(ws, '이미 게임이 시작된 방입니다');
      if (r.members.size >= Math.min(MAX_PLAYERS, r.cfg.max || MAX_PLAYERS)) return err(ws, '방이 가득 찼습니다');
      if (r.members.has(name)) return err(ws, '이미 쓰이고 있는 이름입니다');
      r.members.set(name, m);
    }
    ctx.room = r; ctx.me = m;
    sendTo(m, { t: 'joined', token: m.token, room: r.name, you: m.id });
    return pushState(r);
  }

  if (msg.t === 'resume') {
    if (room) return;
    const r = rooms.get(cleanRoom(msg.room));
    const m = r && [...r.members.values()].find((x) => safeEq(x.token, String(msg.token || '')));
    if (!m) return err(ws, '이어서 들어갈 수 있는 게임이 없습니다');
    if (m.ws && m.ws !== ws) { const old = m.ws; m.ws = null; try { old.close(); } catch (e) { /* 이전 연결 정리 */ } }
    clearTimeout(m.grace); m.ws = ws; m.connected = true;
    ctx.room = r; ctx.me = m;
    sendTo(m, { t: 'joined', token: m.token, room: r.name, you: m.id, resumed: true });
    return pushState(r);
  }

  if (!room || !me) return err(ws, '먼저 방에 들어가세요');
  const G = room.G, p = gp(room, me.id);

  if (msg.t === 'leave') { leave(ctx); return; }

  if (msg.t === 'start') {
    if (room.host !== me.id) return err(ws, '방장만 시작할 수 있습니다');
    if (room.phase !== 'lobby') return err(ws, '이미 시작되었습니다');
    if (room.members.size < MIN_PLAYERS) return err(ws, `최소 ${MIN_PLAYERS}명이 필요합니다`);
    return startGame(room);
  }

  if (msg.t === 'chat') {
    const text = cleanText(msg.text); if (!text) return;
    if (room.phase === 'lobby') { broadcast(room, { t: 'chat', ch: 'board', who: me.id, text }); return; }
    const ch = ['board', 'secret', 'dead'].includes(msg.ch) ? msg.ch : 'board';
    const why = E.checkChat(G, p, ch, room.sub) || (ch === 'board' ? E.useLLM(G, p, text) : null);
    if (why) return err(ws, why);
    const out = { t: 'chat', ch, who: me.id, text };
    for (const m of chatAudience(room, ch, me)) sendTo(m, out);
    if (p.role === 'llm' && ch === 'board') pushState(room);
    return;
  }

  if (!G) return err(ws, '게임이 아직 시작되지 않았습니다');

  if (msg.t === 'vote') {
    if (room.phase !== 'day' || room.sub !== 'vote') return err(ws, '지금은 투표 시간이 아닙니다');
    const why = E.checkVote(G, p, msg.target); if (why) return err(ws, why);
    p.voteFor = msg.target ? String(msg.target) : null;
    pushState(room);
    return maybeTallyEarly(room);
  }

  if (msg.t === 'act') {
    let why;
    if (msg.k === 'void') why = E.voidVote(G, p);
    else if (msg.k === 'pass') why = E.submitPass(G, p);
    else why = E.submitAct(G, p, String(msg.k), msg.target === undefined ? undefined : String(msg.target));
    if (why) return err(ws, why);
    sync(room);
    if (room.phase === 'night') maybeEndNightEarly(room);
    return;
  }
}

function leave(ctx) {
  const { room, me } = ctx;
  if (!room || !me) return;
  ctx.room = null; ctx.me = null;
  clearTimeout(me.grace);
  me.connected = false; me.ws = null;
  if (room.phase === 'lobby' || room.phase === 'over') return removeMember(room, me);
  desert(room, me);                       // 게임 중에 스스로 나가면 즉시 탈락
}

/* ---------- HTTP + WebSocket ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
const PUB = path.join(__dirname, 'public');
const server = http.createServer((req, res) => {
  if (req.url === '/healthz') { res.writeHead(200); return res.end('ok'); }
  let p = '/';
  try { p = decodeURIComponent((req.url || '/').split('?')[0]); } catch (e) { res.writeHead(400); return res.end(); }
  if (p === '/') p = '/index.html';
  const file = path.join(PUB, path.normalize(p));
  if (!file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (e, buf) => {
    if (e) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
wss.on('connection', (ws) => {
  const ctx = { room: null, me: null };
  ws.on('message', (data) => {
    let msg; try { msg = JSON.parse(String(data)); } catch (e) { return; }
    try { handle(ws, ctx, msg); } catch (e) { console.error(e); err(ws, '서버 오류가 발생했습니다'); }
  });
  ws.on('close', () => { if (ctx.room && ctx.me && ctx.me.ws === ws) onDisconnect(ctx.room, ctx.me); });
  ws.on('error', () => {});
});
if (require.main === module) server.listen(PORT, () => console.log('hackmafia server on :' + PORT));
module.exports = { server, rooms };
