'use strict';
/**
 * 게임 규칙 엔진 (입출력 없음).
 * - 서버(server.js)가 요청을 검사한 뒤 이 파일의 함수를 호출한다.
 * - 알림은 G.out 에 쌓이고, 서버가 비워서 해당 플레이어에게만 보낸다.
 *     { to: '플레이어 이름' | '*' | 'dead' | 'hackers', kind: 'inbox' | 'chat', ch?, text }
 */
const crypto = require('crypto');
const { ROLES, ORDER_W, ORDER_H, ORDER_N, ITEM_LABEL, LLM_LIMIT } = require('./roles');

const rnd = () => crypto.randomInt(1 << 30) / (1 << 30);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const shuffle = (a) => { const r = a.slice(); for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; } return r; };
const isH = (p) => ROLES[p.role].side === 'h';
const FW_RK = { 4: 0.1, 3: 0.25, 2: 0.5, 1: 0.8 };            // 루트킷 성공률 (방화벽 단계별)
const NEG_LABEL = { spy: '정보 수집', adware: '광고 폭탄', vpn: '경로 변경', catfish: '판정 교환', hack: '해킹' };
const judgeH = (t) => (t.role === 'trojan' ? false : ROLES[t.shown || t.role].side === 'h');
const accText = (e) => `${e.actor} 사용자: ${e.tgt}${/방화벽|투표|활동|서버|로그/.test(e.tgt) ? '에' : '에게'} 접근 시도`;

/* ---------- 새 판 ---------- */
function sanitizeCfg(c, uncapped) {
  c = c || {};
  const n = (v, lo, hi, d) => { v = Math.round(+v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; };
  const known = new Set(Object.keys(ROLES));
  return {
    talk: n(c.talk, 5, 300, 60), vote: n(c.vote, 5, 120, 25), night: n(c.night, 5, 185, 60),
    max: n(c.max, 4, 20, 12), hackers: n(c.hackers, 1, 4, 3), neutrals: n(c.neutrals, 0, 3, 1),
    off: Array.isArray(c.off) ? c.off.filter((k) => known.has(k) && k !== 'hacker').slice(0, 40) : [],
  };
}

function compose(n, cfg) {
  const on = (k) => !cfg.off.includes(k);
  const subsOn = ORDER_H.filter((k) => k !== 'hacker' && on(k));
  const H = Math.max(1, Math.min(cfg.hackers, Math.floor((n - 1) / 2), 1 + subsOn.length));
  const neuOn = ORDER_N.filter(on);
  const N = n <= 5 ? 0 : Math.min(cfg.neutrals, neuOn.length, n - 2 * H - 2);
  const C = n - H - Math.max(0, N);
  const hk = ['hacker'].concat(shuffle(subsOn).slice(0, H - 1));
  const cits = [];
  if (on('police')) cits.push('police');
  if (on('doctor') && C >= 3) cits.push('doctor');
  const mid = shuffle(ORDER_W.filter((k) => !['user', 'police', 'doctor'].includes(k) && on(k)));
  while (cits.length < C && mid.length) cits.push(mid.shift());
  while (cits.length < C) cits.push('user');
  cits.length = C;
  const neu = shuffle(neuOn).slice(0, Math.max(0, N));
  return shuffle(hk.concat(cits, neu));
}

function mkPlayer(id, role) {
  return { id, role, alive: true, cause: null, lockNight: false, shield: false, noVote: false, shown: null, shownBy: null,
    used: false, hpUsed: false, dmLeft: 3, plan: null, dayUsed: false, voteFor: null, adDay: false, rootHist: [], chatLeft: LLM_LIMIT };
}

function createGame(names, cfg) {
  const roles = compose(names.length, cfg);
  const G = { players: names.map((id, i) => mkPlayer(id, roles[i])), cfg, fw: 3, fwBreach: 0, day: 1, phase: 'night',
    contact: false, pendTraces: [], accLog: [], logs: [], changes: [], nightChanges: 0, voidVote: false, out: [], winner: null, neutralWinners: [] };
  G.logs.push('[1일차 준비] 모든 계정이 메인 서버에 등록되었습니다', '[공지] 인증 서버 응답이 평소보다 느립니다');
  G.players.forEach((p) => inbox(G, p.id, `당신의 직군은 ${ROLES[p.role].name} (${{ w: '시민(웹) 팀', h: '해커(마피아) 팀', n: '중립' }[ROLES[p.role].side]}) 입니다.`));
  return G;
}

const P = (G, id) => G.players.find((p) => p.id === id);
function inbox(G, to, text) { G.out.push({ to, kind: 'inbox', day: G.day, text }); }
function chat(G, text, to, ch) { G.out.push({ to: to || '*', kind: 'chat', ch: ch || 'board', sys: true, text }); }
function addChange(G, kind, text) { G.changes.unshift({ kind, text, day: G.day }); G.nightChanges++; G.changes = G.changes.slice(0, 8); }
const aliveP = (G) => G.players.filter((p) => p.alive);

/* ---------- 능력 제출 ---------- */
function findAct(p, k, tgt) {
  const c = ROLES[p.role].acts.filter((a) => a.k === k);
  if (tgt === undefined || tgt === null) return c.length === 1 ? c[0] : null;      // 대상이 정해진 능력은 대상을 안 보내도 된다
  return c.find((a) => !a.tgt || a.tgt === tgt) || null;
}
/** 능력을 쓸 수 있는지 검사. 문제가 있으면 이유(문자열)를 돌려준다. */
function checkAct(G, p, k, tgt) {
  if (G.winner) return '게임이 끝났습니다';
  if (!p.alive) return '추방된 계정은 능력을 쓸 수 없습니다';
  const a = findAct(p, k, tgt);
  if (!a) return '이 직군의 능력이 아닙니다';
  if (a.when === 'day') {
    if (G.phase !== 'day') return '이 능력은 낮에만 쓸 수 있습니다';
    if (p.dayUsed) return '오늘 낮 능력을 이미 사용했습니다';
  } else {
    if (G.phase !== 'night') return '능력은 밤에만 쓸 수 있습니다';
    if (p.lockNight) return '랜섬웨어에 감염되어 이번 밤 행동이 금지되었습니다';
    if (p.plan) return '이번 밤 능력을 이미 사용했습니다';
    if (k.startsWith('dm') && p.dmLeft <= 0) return '정보 조작 횟수를 모두 썼습니다';
  }
  if (a.where === 'users') {
    const t = P(G, tgt);
    if (!t || !t.alive) return '대상이 올바르지 않거나 이미 추방되었습니다';
    if (t.id === p.id && k !== 'doctor') return '자신에게는 쓸 수 없습니다';
  }
  return null;
}
function submitAct(G, p, k, tgt) {
  const why = checkAct(G, p, k, tgt); if (why) return why;
  const a = findAct(p, k, tgt);
  const target = a.tgt || tgt;
  if (a.when === 'day') { p.dayUsed = true; applyRansom(G, p.id, tgt); return null; }
  if (k.startsWith('dm')) p.dmLeft--;
  p.plan = { k, tgt: target };
  return null;
}
function applyRansom(G, actorId, tgtId) {
  const a = P(G, actorId), t = P(G, tgtId); if (!a || !t || !a.alive || !t.alive) return;
  G.pendTraces.push({ actor: actorId, tgt: tgtId });
  if (isH(t)) {
    G.contact = true;
    inbox(G, actorId, `접선 성공: ${t.id} 계정은 같은 해커 팀입니다 (${ROLES[t.role].name}). 웹에 비밀 채널이 열렸습니다`);
    inbox(G, t.id, `접선: ${actorId} 계정(${ROLES[a.role].name})이 접선해 왔습니다. 웹에 비밀 채널이 열렸습니다`);
    return;
  }
  if (t.role === 'honeypot') {
    inbox(G, t.id, `${actorId} 계정이 [랜섬웨어 감염]을 시도했지만 무효화했습니다`);
    inbox(G, actorId, '대상에게서 효과가 무효화되었습니다');
    return;
  }
  t.lockNight = true;
  inbox(G, actorId, `${t.id} 감염 완료: 오늘 밤 이 사람은 능력을 쓰지 못합니다`);
}
/** 밤에 아무것도 하지 않고 넘기기 */
function submitPass(G, p) {
  if (G.winner || G.phase !== 'night' || !p.alive) return '지금은 쓸 수 없습니다';
  if (p.plan) return '이번 밤 능력을 이미 사용했습니다';
  p.plan = { k: 'pass', tgt: null };
  return null;
}
/** 분탕: 이번 낮 투표 결과를 무효로 만든다 (한 판에 한 번) */
function voidVote(G, p) {
  if (G.winner || G.phase !== 'day') return '낮에만 쓸 수 있습니다';
  if (p.role !== 'troll' || !p.alive) return '쓸 수 없습니다';
  if (p.used) return '이미 사용했습니다';
  p.used = true; G.voidVote = true;
  inbox(G, p.id, '이번 낮 투표 결과가 무효 처리됩니다');
  return null;
}

/* ---------- 밤 정산 ---------- */
function resolveNight(G) {
  const day = G.day, ann = [], fwAtStart = G.fw;
  const acts = G.players.filter((p) => p.alive && p.plan && p.plan.k !== 'pass').map((p) => ({ actor: p.id, k: p.plan.k, tgt: p.plan.tgt }));
  G.players.forEach((p) => { p.plan = null; p.lockNight = false; p.shield = false; p.dayUsed = false; });
  const live = () => aliveP(G);

  // VPN: 대상의 능력 목표를 무작위로 바꾼다
  acts.filter((v) => v.k === 'vpn').forEach((v) => {
    const tl = acts.filter((x) => x.actor === v.tgt && x.k !== 'vpn');
    tl.forEach((x) => {
      if (x.k === 'watch') { const o = Object.keys(ITEM_LABEL).filter((i) => i !== x.tgt); if (o.length) x.tgt = pick(o); }
      else if (!['ddos', 'rootkit', 'dmfw'].includes(x.k)) x.tgt = pick(live().filter((q) => x.k === 'doctor' || q.id !== x.actor)).id;
      x.swapped = true;
    });
    inbox(G, v.actor, tl.length ? `경로 변경 성공: ${v.tgt} 사용자의 능력 대상을 바꿨습니다` : `${v.tgt} 사용자는 이번 밤 능력을 쓰지 않아 바꿀 대상이 없었습니다`);
  });
  // 허니팟: 자신을 대상으로 한 부정적 효과는 무효, 시도한 사람을 알아낸다
  let hpTried = 0;
  acts.forEach((a) => {
    if (!NEG_LABEL[a.k]) return;
    const t = P(G, a.tgt); if (!t || t.role !== 'honeypot' || !t.alive) return;
    if (a.k === 'hack') {
      if (t.hpUsed) return;
      t.hpUsed = true; a.void = true; hpTried++;
      ann.push(`${t.id} 계정이 해킹을 버텨냈습니다 (허니팟)`);
      inbox(G, t.id, `${a.actor} 계정이 해킹을 시도했지만 버텨냈습니다`);
      inbox(G, a.actor, `${t.id} 해킹 실패: 대상이 해킹을 버텨냈습니다`);
    } else {
      a.void = true;
      inbox(G, t.id, `${a.actor} 계정이 [${NEG_LABEL[a.k]}]을 시도했지만 무효화했습니다`);
      inbox(G, a.actor, '대상에게서 효과가 무효화되었습니다');
    }
  });
  const accs = G.pendTraces.splice(0).map((x) => ({ actor: x.actor, tgt: x.tgt }))
    .concat(acts.map((a) => ({ actor: a.actor, tgt: (a.k === 'ddos' || a.k === 'dmfw') ? '서버 방화벽' : a.k === 'watch' ? ITEM_LABEL[a.tgt] : a.k === 'rootkit' ? '상위 로그' : a.tgt })));
  const A = (k) => acts.filter((a) => a.k === k && !a.void);
  let contacted = false;
  const touch = (a, t) => {
    contacted = true;
    inbox(G, a.actor, `접선 성공: ${t.id} 계정은 같은 해커 팀입니다 (${ROLES[t.role].name}). 웹에 비밀 채널이 열렸습니다`);
    inbox(G, t.id, `접선: ${a.actor} 계정(${ROLES[P(G, a.actor).role].name})이 접선해 왔습니다. 웹에 비밀 채널이 열렸습니다`);
  };
  const teamHit = (a, t) => isH(P(G, a.actor)) && isH(t);

  A('doctor').forEach((a) => { const t = P(G, a.tgt); if (t) t.shield = true; });
  A('mod').forEach((a) => { const t = P(G, a.tgt); if (t && t.alive) { t.noVote = true; inbox(G, a.actor, `${t.id} 계정은 다음 낮에 투표할 수 없습니다`); } });
  A('catfish').forEach((a) => {
    const t = P(G, a.tgt), c = P(G, a.actor);
    if (teamHit(a, t)) return touch(a, t);
    G.players.forEach((p) => { if (p.shownBy === a.actor) { p.shown = null; p.shownBy = null; } });
    c.shown = t.role; t.shown = c.role; c.shownBy = a.actor; t.shownBy = a.actor;
    inbox(G, a.actor, `판정 교환 완료: 이제 나와 ${t.id} 계정의 판정이 서로 바뀌었습니다`);
  });
  const kills = []; let tried = hpTried;
  A('hack').forEach((a) => {
    const t = P(G, a.tgt);
    if (teamHit(a, t)) return touch(a, t);
    tried++;
    if (t.role === 'llm') { inbox(G, a.actor, `${t.id} 해킹 실패: 이 계정은 해킹으로 추방되지 않습니다`); return; }
    if (t.shield && (fwAtStart >= 3 || (fwAtStart === 2 && rnd() < 0.5))) {
      A('doctor').filter((d) => d.tgt === t.id).forEach((d) => inbox(G, d.actor, `백신이 해킹을 막아냈습니다! (${t.id})`));
      inbox(G, t.id, '누군가 당신을 해킹하려 했지만 백신이 막아냈습니다');
      inbox(G, a.actor, `${t.id} 해킹 실패: 백신에 막혔습니다`);
    } else if (!kills.includes(t)) kills.push(t);
  });
  A('spy').forEach((a) => {
    const t = P(G, a.tgt);
    if (t.role === 'closed') inbox(G, a.actor, `${t.id}: 정보 무효 (조사가 차단되었습니다)`);
    else inbox(G, a.actor, `스파이웨어: ${t.id} 계정의 직군은 [${ROLES[t.shown || t.role].name}] 입니다`);
    if (teamHit(a, t)) touch(a, t);
  });
  A('police').forEach((a) => {
    const t = P(G, a.tgt);
    if (t.role === 'closed') return inbox(G, a.actor, `${t.id}: 조회 결과 무효 (조사가 차단되었습니다)`);
    inbox(G, a.actor, `조회 결과: ${t.id} 계정은 ${judgeH(t) ? '해커 진영' : '시민 진영'} 입니다`);
  });
  const watched = {};
  A('watch').forEach((a) => { watched[a.tgt] = (watched[a.tgt] || []).concat(a.actor); });
  let nullified = false;
  A('ddos').forEach((a) => {
    if (rnd() >= (G.fw >= 4 ? 0.3 : 0.6)) return inbox(G, a.actor, '디도스 실패: 서버가 공격을 견뎠습니다');
    if (watched.firewall) { nullified = true; return inbox(G, a.actor, '공격은 성공했지만 화이트해커에 의해 무효화되었습니다'); }
    if (G.fw <= 1) { G.fwBreach = day; return inbox(G, a.actor, '방화벽은 이미 LV1입니다. 뚫린 상태가 더 이어집니다'); }
    addChange(G, '직접', `방화벽 LV${G.fw} → LV${G.fw - 1}`);
    inbox(G, a.actor, `디도스 성공: 방화벽 LV${G.fw} → LV${G.fw - 1}`); G.fw--; G.fwBreach = day;
  });
  A('dmfw').forEach((a) => {
    if (watched.firewall) { nullified = true; return inbox(G, a.actor, '조작은 화이트해커에 의해 무효화되었습니다'); }
    const nf = Math.max(1, Math.min(4, G.fw + (a.tgt === 'up' ? 1 : -1)));
    if (nf === G.fw) return inbox(G, a.actor, '방화벽이 이미 한계 단계라 바뀌지 않았습니다');
    addChange(G, '직접', `방화벽 LV${G.fw} → LV${nf}`);
    inbox(G, a.actor, `방화벽 조작 완료: LV${G.fw} → LV${nf}`); if (nf < G.fw) G.fwBreach = day; G.fw = nf;
  });
  live().filter((p) => p.role === 'security').forEach((p) => {
    if (G.fw < 4 && rnd() < 0.2) {
      addChange(G, '직접', `방화벽 LV${G.fw} → LV${G.fw + 1} (강화)`);
      inbox(G, p.id, `방화벽 강화 성공: LV${G.fw} → LV${G.fw + 1}`); G.fw++;
    } else inbox(G, p.id, G.fw >= 4 ? '방화벽이 이미 최대 단계입니다' : '방화벽 강화 시도: 이번 밤은 실패했습니다');
  });
  A('watch').forEach((a) => {
    inbox(G, a.actor, (a.tgt === 'firewall' && nullified) ? `감시 결과: ${ITEM_LABEL[a.tgt]} 항목에 변경 시도가 있어 무효화했습니다` : `감시 결과: ${ITEM_LABEL[a.tgt]} 항목에 변경 시도가 없었습니다`);
  });
  if (fwAtStart === 1) {
    live().filter((p) => p.role === 'zeroday').forEach((z) => {
      live().forEach((q) => { if (q.id !== z.id) q.adDay = true; });
      inbox(G, z.id, '방화벽이 LV1입니다: 나를 제외한 모든 플레이어에게 애드웨어를 전송했습니다');
    });
  }
  A('adware').forEach((a) => {
    const t = P(G, a.tgt);
    if (teamHit(a, t)) return touch(a, t);
    t.adDay = true;
    inbox(G, a.actor, `${t.id} 화면에 광고를 심었습니다`);
  });
  A('rootkit').forEach((a) => {
    if (rnd() < (FW_RK[fwAtStart] || 0.25)) {
      const idx = shuffle(accs.map((_, i) => i)).slice(0, 2);
      idx.forEach((i) => { const e = accs[i], c = live().filter((q) => q.id !== e.actor); if (c.length) e.actor = pick(c).id; });
      inbox(G, a.actor, `로그 조작 성공: 상위 로그 ${idx.length}건의 사용자를 바꿨습니다`);
    } else inbox(G, a.actor, '로그 조작 실패: 이번 밤은 조작이 들키지 않게 하지 못했습니다');
  });
  A('dmlog').forEach((a) => {
    const t = P(G, a.tgt), c = accs.filter((e) => e.actor !== t.id);
    if (!c.length) return inbox(G, a.actor, '조작할 로그가 없었습니다');
    const e = pick(c); e.actor = t.id;
    inbox(G, a.actor, `로그 조작 완료: 로그 한 건의 사용자를 ${t.id}(으)로 바꿨습니다`);
  });
  if (contacted) G.contact = true;
  kills.forEach((t) => {
    t.alive = false; t.cause = 'hacked';
    ann.push(`${t.id} 계정이 해킹되어 강제 추방되었습니다`);
    inbox(G, t.id, '당신은 해킹당했습니다. 이제 추방자 채널에서만 이야기할 수 있습니다');
    chat(G, `${t.id} 계정이 추방자 채널에 들어왔습니다 (해킹)`, 'dead', 'dead');
  });
  if (!kills.length) ann.push(tried ? '해킹 시도가 있었지만 아무도 추방되지 않았습니다' : '밤사이 조용했습니다. 아무도 추방되지 않았습니다');
  G.logs.push(`[${day}일차 새벽] ${ann.join(' / ')}`);
  G.logs.push(G.nightChanges > 0 ? `[${day}일차 낮] 야간 서버 변화 ${G.nightChanges}건이 감지되었습니다` : `[${day}일차 낮] 야간 서버 변화는 감지되지 않았습니다`);
  ann.forEach((t) => chat(G, t));
  G.nightChanges = 0;
  // 백엔드 개발자: 이번 밤 상위 로그 1개를 무작위로 조회
  live().filter((p) => p.role === 'backend').forEach((p) => {
    const line = accs.length ? accText(pick(accs)) : '이번 밤에는 기록된 로그가 없습니다';
    p.rootHist.unshift({ day, text: line });
    inbox(G, p.id, `[백엔드 로그 · ${day}일차 밤]\n${line}`);
  });
  accs.forEach((e) => G.accLog.unshift({ day, text: accText(e) }));
  G.phase = 'day';
  G.players.forEach((p) => { p.chatLeft = LLM_LIMIT; p.voteFor = null; });
}

/* ---------- 투표 ---------- */
const voteWeight = (G, p) => (p.role === 'zeroday' && G.fw === 1 ? 2 : 1);
function liveVotes(G) {
  const m = new Map();
  for (const p of aliveP(G)) if (p.voteFor) m.set(p.voteFor, (m.get(p.voteFor) || 0) + voteWeight(G, p));
  return m;
}
function checkVote(G, p, target) {
  if (G.phase !== 'day') return '지금은 투표할 수 없습니다';
  if (!p.alive) return '추방된 계정은 투표할 수 없습니다';
  if (p.noVote) return '운영자에 의해 투표가 금지되었습니다';
  if (!target) return null;
  const t = P(G, target);
  if (!t || !t.alive || t.id === p.id) return '투표할 수 없는 대상입니다';
  return null;
}
function tally(G) {
  const tot = [...liveVotes(G).entries()].map(([id, n]) => [P(G, id), n]).sort((a, b) => b[1] - a[1]);
  let msg;
  if (G.voidVote) msg = '투표 결과: 누군가에 의해 투표 결과가 무효 처리되었습니다 (분탕)';
  else if (tot.length && (tot.length === 1 || tot[0][1] > tot[1][1])) {
    const t = tot[0][0];
    if (t.role === 'netfreak') msg = `투표 결과: ${t.id} 계정이 최다 득표(${tot[0][1]}표)였지만 추방되지 않았습니다`;
    else {
      t.alive = false; t.cause = 'exiled'; msg = `투표 결과: ${t.id} 계정이 추방되었습니다 (${tot[0][1]}표)`;
      chat(G, `${t.id} 계정이 추방자 채널에 들어왔습니다 (투표 추방)`, 'dead', 'dead');
    }
  } else msg = '투표 결과: 동률이거나 투표가 없어 추방된 계정이 없습니다';
  G.logs.push(`[${G.day}일차 낮] ${msg}`);
  chat(G, msg);
  G.voidVote = false;
  G.players.forEach((p) => { p.voteFor = null; p.noVote = false; p.adDay = false; });
}

/* ---------- 낮 -> 밤 ---------- */
function toNight(G) {
  G.day += 1; G.phase = 'night';
  if (G.fw < 3 && G.fwBreach <= G.day - 2) {
    addChange(G, '간접', `방화벽 복구 LV${G.fw} → LV3`); G.fw = 3;
    G.players.filter((p) => p.role === 'ddos' && p.alive).forEach((p) => inbox(G, p.id, '방화벽이 복구되었습니다'));
  }
  G.players.forEach((p) => {
    p.plan = null;
    if (p.alive && p.lockNight) inbox(G, p.id, '랜섬웨어에 감염되었습니다: 이번 밤 능력을 쓸 수 없습니다');
  });
  chat(G, `${G.day}일차 밤입니다. 게시판이 잠겼습니다`);
}

/* ---------- 승리 ---------- */
function checkWin(G) {
  const a = aliveP(G), h = a.filter(isH).length, w = a.length - h;
  if (h === 0) G.winner = 'w'; else if (h >= w) G.winner = 'h';
  if (!G.winner) return false;
  G.neutralWinners = a.filter((p) => ROLES[p.role].side === 'n').map((p) => p.id);
  if (G.neutralWinners.length) chat(G, `중립 생존 승리: ${G.neutralWinners.join(', ')}`);
  chat(G, G.winner === 'w' ? '해커 팀이 모두 추방되었습니다. 시민(웹) 팀 승리!' : '해커 팀이 시민 팀과 같거나 많아졌습니다. 해커(마피아) 팀 승리!');
  return true;
}

/* ---------- 채팅 권한 ---------- */
/** 채널에 쓸 수 있는지. 문제가 있으면 이유를 돌려준다. */
function checkChat(G, p, ch, sub) {
  if (G.winner) return '게임이 끝났습니다';
  if (p.role === 'dataminer') return '데이터마이너는 대화할 수 없습니다';
  if (ch === 'dead') return (!p.alive || p.role === 'proxy') ? null : '추방된 계정과 프록시만 쓸 수 있습니다';
  if (ch === 'secret') {
    if (!isH(p) || !G.contact) return '비밀 채널은 접선한 해커 팀만 쓸 수 있습니다';
    if (G.phase !== 'night') return '비밀 채널은 밤에만 열립니다';
    return null;
  }
  if (!p.alive) return '추방된 계정은 광장에 쓸 수 없습니다';
  if (G.phase === 'night') return '밤에는 게시판이 잠겨 있습니다';
  if (sub === 'vote') return '투표 시간에는 토론이 닫혀 있습니다';
  return null;
}
function useLLM(G, p, text) {
  if (p.role !== 'llm') return null;
  if (text.length > p.chatLeft) return `LLM: 오늘 남은 글자는 ${p.chatLeft}자입니다`;
  p.chatLeft -= text.length; return null;
}

/* ---------- 사람마다 다른 화면 정보 ---------- */
function viewFor(G, me, sub) {
  const over = !!G.winner, dm = me.role === 'dataminer';
  const votes = G.phase === 'day' && sub === 'vote' ? liveVotes(G) : new Map();
  const v = {
    role: me.role, side: ROLES[me.role].side, fw: G.fw,
    players: G.players.map((p) => ({ id: p.id, alive: p.alive, cause: p.cause, votes: votes.get(p.id) || 0,
      role: (over || dm) ? p.role : undefined })),
    changes: G.changes, logs: G.logs,
    myVote: me.voteFor, ad: me.adDay && G.phase === 'day', noVote: me.noVote, locked: me.lockNight,
    plan: !!me.plan, dayUsed: me.dayUsed, used: me.used, dmLeft: me.dmLeft, chatLeft: me.role === 'llm' ? me.chatLeft : undefined,
    canSecret: isH(me) && G.contact, canDead: !me.alive || me.role === 'proxy',
    voidPending: me.role === 'troll' ? G.voidVote : undefined,
  };
  if (me.role === 'backend') v.rootLog = me.rootHist;
  if (dm) v.rootLog = G.accLog;
  if (me.role === 'rootkit') v.rootChance = Math.round((FW_RK[G.fw] || 0.25) * 100);
  if (me.role === 'ransom') v.infected = G.pendTraces.filter((x) => x.actor === me.id).map((x) => x.tgt);
  if (over) { v.winner = G.winner; v.neutralWinners = G.neutralWinners; }
  return v;
}

module.exports = { createGame, sanitizeCfg, compose, submitAct, submitPass, checkAct, voidVote, resolveNight, checkVote, tally, toNight, checkWin,
  checkChat, useLLM, viewFor, P, isH, ROLES, liveVotes };
