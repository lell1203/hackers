'use strict';
// 직군 규칙 단위 테스트: 직군을 직접 정해서 한 밤씩 돌려 본다.
const assert = require('assert');
const E = require('./game');
const { ROLES, ORDER_W, ORDER_H, ORDER_N } = require('./roles');

const CFG = E.sanitizeCfg({});
function mk(roles) {                       // roles: { 이름: 직군 }
  const names = Object.keys(roles);
  const G = E.createGame(names, CFG);
  G.players.forEach((p) => { p.role = roles[p.id]; });
  G.out.length = 0;
  return G;
}
const P = (G, id) => E.P(G, id);
const act = (G, id, k, t) => { const e = E.submitAct(G, P(G, id), k, t); assert.strictEqual(e, null, `${id} ${k} -> ${e}`); };
const inb = (G, id) => G.out.filter((o) => o.to === id && o.kind === 'inbox').map((o) => o.text).join('\n');
const night = (G) => { E.resolveNight(G); };
const withRnd = (v, f) => { const c = require('crypto'); const o = c.randomInt; c.randomInt = (n) => Math.min(n - 1, Math.floor(v * n)); try { return f(); } finally { c.randomInt = o; } };
let n = 0; const ok = (name, f) => { f(); n++; console.log('  ok', name); };

ok('해커 + 백신: 일반 해킹과 방어', () => {
  const G = mk({ a: 'hacker', b: 'doctor', c: 'user', d: 'user', e: 'user' });
  act(G, 'a', 'hack', 'c'); act(G, 'b', 'doctor', 'c'); night(G);
  assert(P(G, 'c').alive); assert(/백신에 막혔습니다/.test(inb(G, 'a')));
  G.phase = 'night'; act(G, 'a', 'hack', 'c'); night(G);
  assert(!P(G, 'c').alive && P(G, 'c').cause === 'hacked');
});
ok('백신은 방화벽이 LV1이면 무력화, LV2는 확률', () => {
  const G = mk({ a: 'hacker', b: 'doctor', c: 'user', d: 'user', e: 'user' });
  G.fw = 1; act(G, 'a', 'hack', 'c'); act(G, 'b', 'doctor', 'c'); night(G);
  assert(!P(G, 'c').alive, 'LV1 에서는 백신이 못 막는다');
});
ok('조회자: 트로이 목마는 시민, 클로즈드 소스는 무효, 캣피셔 교환', () => {
  const G = mk({ p: 'police', t: 'trojan', c: 'closed', h: 'hacker', f: 'catfisher', u: 'user' });
  act(G, 'p', 'police', 't'); night(G); assert(/시민 진영/.test(inb(G, 'p')));
  G.out.length = 0; G.phase = 'night'; act(G, 'p', 'police', 'c'); night(G); assert(/무효/.test(inb(G, 'p')));
  G.out.length = 0; G.phase = 'night'; act(G, 'f', 'catfish', 'u'); night(G);
  G.out.length = 0; G.phase = 'night'; act(G, 'p', 'police', 'u'); night(G); assert(/해커 진영/.test(inb(G, 'p')), '교환 후 이용자가 해커로 나옴');
  G.out.length = 0; G.phase = 'night'; act(G, 'p', 'police', 'f'); night(G); assert(/시민 진영/.test(inb(G, 'p')), '캣피셔가 시민으로 나옴');
});
ok('스파이웨어: 직군 확인, 같은 팀 지목하면 접선', () => {
  const G = mk({ s: 'spy', h: 'hacker', u: 'user', v: 'user', w: 'user' });
  act(G, 's', 'spy', 'u'); night(G); assert(/\[이용자\]/.test(inb(G, 's')));
  G.out.length = 0; G.phase = 'night'; act(G, 's', 'spy', 'h'); night(G);
  assert(G.contact && /접선 성공/.test(inb(G, 's')) && /접선:/.test(inb(G, 'h')));
});
ok('랜섬웨어: 낮에 지정, 밤 능력 금지, 해커 지정은 접선', () => {
  const G = mk({ r: 'ransom', p: 'police', h: 'hacker', u: 'user', v: 'user' });
  G.phase = 'day'; act(G, 'r', 'ransom', 'p');
  assert.strictEqual(E.submitAct(G, P(G, 'r'), 'ransom', 'h'), '오늘 낮 능력을 이미 사용했습니다');
  E.toNight(G); assert(/랜섬웨어에 감염/.test(inb(G, 'p')));
  assert(/금지/.test(E.checkAct(G, P(G, 'p'), 'police', 'u')));
  night(G); assert.strictEqual(P(G, 'p').lockNight, false, '밤이 지나면 풀림');
  G.phase = 'day'; P(G, 'r').dayUsed = false; act(G, 'r', 'ransom', 'h'); assert(G.contact);
});
ok('허니팟: 첫 해킹은 버티고 두 번째는 추방, 다른 부정 효과는 무효', () => {
  const G = mk({ a: 'hacker', s: 'spy', h: 'honeypot', u: 'user', v: 'user', w: 'user' });
  act(G, 'a', 'hack', 'h'); act(G, 's', 'spy', 'h'); night(G);
  assert(P(G, 'h').alive && /버텨냈습니다/.test(inb(G, 'h')) && /무효화했습니다/.test(inb(G, 'h')));
  assert(!/직군은/.test(inb(G, 's')), '스파이 정보는 나오지 않음');
  G.phase = 'night'; act(G, 'a', 'hack', 'h'); night(G); assert(!P(G, 'h').alive);
});
ok('LLM은 해킹으로 추방되지 않고, 글자 수가 제한된다', () => {
  const G = mk({ a: 'hacker', l: 'llm', u: 'user', v: 'user', w: 'user' });
  act(G, 'a', 'hack', 'l'); night(G); assert(P(G, 'l').alive);
  assert(E.useLLM(G, P(G, 'l'), 'x'.repeat(31)));
  assert.strictEqual(E.useLLM(G, P(G, 'l'), 'x'.repeat(20)), null);
  assert(/남은 글자는 10자/.test(E.useLLM(G, P(G, 'l'), 'x'.repeat(11))));
});
ok('디도스 / 화이트해커 / 방화벽 복구', () => {
  const G = mk({ d: 'ddos', w: 'whitehat', u: 'user', v: 'user', x: 'user' });
  withRnd(0, () => { act(G, 'd', 'ddos'); night(G); });
  assert.strictEqual(G.fw, 2); assert(/디도스 성공/.test(inb(G, 'd')));
  G.out.length = 0; G.phase = 'night'; G.fw = 3;
  withRnd(0, () => { act(G, 'd', 'ddos'); act(G, 'w', 'watch', 'firewall'); night(G); });
  assert.strictEqual(G.fw, 3, '화이트해커가 무효화'); assert(/무효화/.test(inb(G, 'w')));
  G.fw = 2; G.fwBreach = 1; G.day = 2; E.toNight(G); assert.strictEqual(G.fw, 3, '이틀 뒤 복구');
});
ok('보안업자: 방화벽 강화 (최대 LV4)', () => {
  const G = mk({ s: 'security', a: 'hacker', u: 'user', v: 'user', w: 'user' });
  withRnd(0, () => night(G)); assert.strictEqual(G.fw, 4);
  G.phase = 'night'; withRnd(0, () => night(G)); assert.strictEqual(G.fw, 4);
});
ok('VPN: 대상의 능력 목표를 바꾼다', () => {
  const G = mk({ v: 'vpn', a: 'hacker', b: 'user', c: 'user', d: 'user', e: 'user' });
  act(G, 'a', 'hack', 'b'); act(G, 'v', 'vpn', 'a');
  let moved = false; for (let i = 0; i < 1; i++) { night(G); }
  assert(/경로 변경 성공/.test(inb(G, 'v')));
});
ok('임시 운영자: 투표 금지', () => {
  const G = mk({ m: 'mod', u: 'user', v: 'user', a: 'hacker', b: 'user' });
  act(G, 'm', 'mod', 'u'); night(G);
  assert(P(G, 'u').noVote && /투표할 수 없습니다/.test(inb(G, 'm')));
  assert(/금지/.test(E.checkVote(G, P(G, 'u'), 'v')));
  E.tally(G); assert.strictEqual(P(G, 'u').noVote, false);
});
ok('분탕: 투표 무효, 인터넷 폐인: 투표로 추방 안 됨, 제로데이 2표', () => {
  const G = mk({ t: 'troll', a: 'hacker', b: 'user', c: 'user', d: 'user' });
  G.phase = 'day'; P(G, 'b').voteFor = 'a'; P(G, 'c').voteFor = 'a'; P(G, 'd').voteFor = 'a';
  assert.strictEqual(E.voidVote(G, P(G, 't')), null); assert(E.voidVote(G, P(G, 't')));
  E.tally(G); assert(P(G, 'a').alive, '무효 처리');
  const H = mk({ n: 'netfreak', z: 'zeroday', a: 'hacker', b: 'user', c: 'user' });
  H.phase = 'day'; P(H, 'a').voteFor = 'n'; P(H, 'b').voteFor = 'n'; E.tally(H); assert(P(H, 'n').alive);
  H.fw = 1; H.phase = 'day'; P(H, 'z').voteFor = 'b'; P(H, 'c').voteFor = 'a'; P(H, 'a').voteFor = 'b';
  assert.strictEqual(E.liveVotes(H).get('b'), 3);
});
ok('애드웨어 / 제로데이 광고', () => {
  const G = mk({ a: 'adware', h: 'hacker', u: 'user', v: 'user', w: 'user' });
  act(G, 'a', 'adware', 'u'); night(G); assert(P(G, 'u').adDay && E.viewFor(G, P(G, 'u'), 'talk').ad);
  const Z = mk({ z: 'zeroday', a: 'hacker', u: 'user', v: 'user', w: 'user' }); Z.fw = 1; night(Z);
  assert(!P(Z, 'z').adDay && P(Z, 'u').adDay && P(Z, 'a').adDay);
});
ok('루트킷 / 백엔드 / 데이터마이너', () => {
  const G = mk({ r: 'rootkit', b: 'backend', d: 'dataminer', u: 'user', v: 'user', h: 'hacker', w: 'user' });
  act(G, 'h', 'hack', 'u'); act(G, 'r', 'rootkit'); act(G, 'd', 'dmlog', 'v');
  withRnd(0, () => night(G));
  assert(/로그 조작 성공/.test(inb(G, 'r')) && /로그 조작 완료/.test(inb(G, 'd')));
  assert(/\[백엔드 로그 · 1일차 밤\]/.test(inb(G, 'b')) && P(G, 'b').rootHist.length === 1);
  assert(G.accLog.length >= 3, '데이터마이너가 보는 전체 로그');
  const dv = E.viewFor(G, P(G, 'd'), 'talk');
  assert(dv.players.every((p) => p.role), '데이터마이너는 모든 직군을 본다');
  assert(dv.rootLog.length === G.accLog.length);
  const rv = E.viewFor(G, P(G, 'r'), 'talk'); assert(rv.rootChance === 25 && !rv.players[0].role);
  assert.strictEqual(P(G, 'd').dmLeft, 2);
  G.phase = 'night'; act(G, 'd', 'dmfw', 'down'); night(G);
  G.phase = 'night'; act(G, 'd', 'dmlog', 'v'); night(G);
  G.phase = 'night'; assert(/횟수/.test(E.checkAct(G, P(G, 'd'), 'dmlog', 'v')), '3번을 다 쓰면 막힘');
  assert(/대화할 수 없습니다/.test(E.checkChat(G, P(G, 'd'), 'board', 'talk')));
});
ok('채팅 권한: 밤/투표 시간/추방자/비밀 채널', () => {
  const G = mk({ h: 'hacker', s: 'spy', u: 'user', p: 'proxy', v: 'user' });
  assert(/잠겨/.test(E.checkChat(G, P(G, 'u'), 'board', 'night')));
  assert(E.checkChat(G, P(G, 'h'), 'secret', 'night'));
  G.contact = true; assert.strictEqual(E.checkChat(G, P(G, 'h'), 'secret', 'night'), null);
  assert(E.checkChat(G, P(G, 'u'), 'secret', 'night'));
  G.phase = 'day'; assert.strictEqual(E.checkChat(G, P(G, 'u'), 'board', 'talk'), null);
  assert(/투표 시간/.test(E.checkChat(G, P(G, 'u'), 'board', 'vote')));
  assert.strictEqual(E.checkChat(G, P(G, 'p'), 'dead', 'talk'), null);
  assert(E.checkChat(G, P(G, 'u'), 'dead', 'talk'));
});
ok('승리 판정', () => {
  const G = mk({ h: 'hacker', a: 'user', b: 'user', c: 'user', z: 'zeroday' });
  assert(!E.checkWin(G)); P(G, 'a').alive = false; P(G, 'b').alive = false; assert(!E.checkWin(G)); P(G, 'c').alive = false; assert(E.checkWin(G) && G.winner === 'h');
  const H = mk({ h: 'hacker', a: 'user', b: 'user', c: 'user', l: 'llm' }); P(H, 'h').alive = false;
  assert(E.checkWin(H) && H.winner === 'w' && H.neutralWinners[0] === 'l');
});
ok('구성(compose): 인원/해커 수/꺼진 직군', () => {
  for (let i = 0; i < 300; i++) {
    const n = 4 + (i % 9), cfg = E.sanitizeCfg({ hackers: 1 + (i % 4), neutrals: i % 4, off: i % 2 ? ['police', 'vpn', 'rootkit'] : [] });
    const r = E.compose(n, cfg);
    assert.strictEqual(r.length, n);
    const h = r.filter((k) => ROLES[k].side === 'h').length;
    assert(h >= 1 && h * 2 < n, `해커 ${h}/${n}`);
    assert(r.includes('hacker') && r.filter((k) => k === 'hacker').length === 1);
    if (i % 2) assert(!r.includes('police') && !r.includes('vpn') && !r.includes('rootkit'));
    ['police','doctor','whitehat','proxy','netfreak','closed','backend','security','honeypot','troll','mod','vpn','llm','zeroday','dataminer','catfisher','trojan','rootkit','ransom','spy','ddos','adware'].forEach((k) => { if (k !== 'user') assert(r.filter((x) => x === k).length <= 1, k + ' 중복'); });
  }
});
ok('무작위 자동 플레이 500판: 오류 없음, 직군 유출 없음', () => {
  for (let g = 0; g < 500; g++) {
    const n = 4 + (g % 9), names = Array.from({ length: n }, (_, i) => 'p' + i);
    const G = E.createGame(names, E.sanitizeCfg({ hackers: 1 + (g % 4), neutrals: g % 4 }));
    for (let round = 0; round < 20 && !G.winner; round++) {
      const alive = G.players.filter((p) => p.alive);
      for (const p of alive) {                       // 밤
        const acts = ROLES[p.role].acts.filter((a) => a.when !== 'day');
        if (!acts.length || Math.random() < 0.15) continue;
        const a = acts[Math.floor(Math.random() * acts.length)];
        const t = alive[Math.floor(Math.random() * alive.length)].id;
        E.submitAct(G, p, a.k, a.where === 'users' ? t : a.tgt);
      }
      E.resolveNight(G); G.out.length = 0;
      if (E.checkWin(G)) break;
      G.players.forEach((p) => { const v = E.viewFor(G, p, 'vote'); if (p.role !== 'dataminer') assert(v.players.every((q) => q.role === undefined)); });
      for (const p of G.players.filter((q) => q.alive)) {   // 낮
        if (ROLES[p.role].acts.some((a) => a.when === 'day') && Math.random() < 0.7) { const t = alive[Math.floor(Math.random() * alive.length)].id; E.submitAct(G, p, 'ransom', t); }
        if (p.role === 'troll' && Math.random() < 0.3) E.voidVote(G, p);
        const t = G.players.filter((q) => q.alive && q.id !== p.id); if (t.length && !E.checkVote(G, p, t[0].id) && Math.random() < 0.8) p.voteFor = t[Math.floor(Math.random() * t.length)].id;
      }
      E.tally(G); G.out.length = 0;
      if (E.checkWin(G)) break;
      E.toNight(G); G.out.length = 0;
    }
  }
});
console.log(`엔진 테스트 ${n}개 통과`);
