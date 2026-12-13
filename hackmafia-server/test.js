'use strict';
process.env.GRACE_MS = '600';
const { ROLES } = require('./roles');
const OFF = Object.keys(ROLES).filter((k) => !['hacker', 'police', 'doctor', 'user'].includes(k));
const assert = require('assert');
const WebSocket = require('ws');
const { server, rooms } = require('./server');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client(port, name) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const c = { name, ws, state: null, chat: [], inbox: [], errors: [], token: null };
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.t === 'state') c.state = m; else if (m.t === 'chat') c.chat.push(m);
    else if (m.t === 'inbox') c.inbox.push(m); else if (m.t === 'error') c.errors.push(m.text);
    else if (m.t === 'joined') c.token = m.token;
  });
  c.open = new Promise((r) => ws.on('open', r));
  c.send = (o) => ws.send(JSON.stringify(o));
  return c;
}
async function until(f, ms = 4000) { const t = Date.now(); while (Date.now() - t < ms) { if (f()) return; await sleep(30); } throw new Error('timeout: ' + f); }

(async () => {
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  const cs = ['aa', 'bb', 'cc', 'dd', 'ee'].map((n) => client(port, n));
  await Promise.all(cs.map((c) => c.open));
  const [a, b, c, d, e] = cs;

  // 방 만들기 / 암호
  a.send({ t: 'create', name: 'aa', room: '테스트방', pw: '1234', cfg: { talk: 5, vote: 5, night: 5, hackers: 1, neutrals: 0, off: OFF } });
  await until(() => a.state);
  b.send({ t: 'join', name: 'bb', room: '테스트방', pw: 'xxxx' });
  await until(() => b.errors.length); assert(/암호/.test(b.errors[0]));
  b.send({ t: 'join', name: 'bb', room: '테스트방', pw: '1234' }); await until(() => b.state);
  c.send({ t: 'join', name: 'aa', room: '테스트방', pw: '1234' }); await until(() => c.errors.length); assert(/이름/.test(c.errors[0]));
  c.errors.length = 0;
  for (const x of [c, d, e]) { x.send({ t: 'join', name: x.name, room: '테스트방', pw: '1234' }); await until(() => x.state); }
  assert.equal(a.state.players.length, 5);
  b.errors.length = 0; b.send({ t: 'start' }); await until(() => b.errors.length); assert(/방장/.test(b.errors[0]));

  // 시작: 직군 비공개 확인
  a.send({ t: 'start' });
  await until(() => cs.every((x) => x.state.phase === 'night'));
  for (const x of cs) {
    assert(x.state.role, '자기 직군은 보여야 함');
    assert(x.state.players.every((p) => p.role === undefined), '남의 직군이 새면 안 됨');
  }
  const by = (r) => cs.find((x) => x.state.role === r);
  const hk = by('hacker'), po = by('police'), dc = by('doctor');
  const victim = cs.find((x) => x.state.role === 'user');

  // 잘못된 요청
  victim.send({ t: 'act', k: 'hack', target: 'aa' }); await until(() => victim.errors.length);
  cs.forEach((x) => { x.errors.length = 0; });
  hk.send({ t: 'vote', target: victim.name }); await until(() => hk.errors.length); assert(/투표 시간/.test(hk.errors.at(-1)));
  hk.send({ t: 'chat', text: '밤채팅' }); await sleep(100); assert(hk.errors.some((t) => /잠겨/.test(t)));

  // 밤 행동: 해커가 victim 공격, 백신이 victim 보호, 조회자가 해커 조회 -> 모두 행동하면 일찍 끝남
  hk.send({ t: 'act', k: 'hack', target: victim.name });
  dc.send({ t: 'act', k: 'doctor', target: victim.name });
  po.send({ t: 'act', k: 'police', target: hk.name });
  await until(() => cs.every((x) => x.state.phase === 'day'), 3000);
  assert(po.inbox.some((m) => /해커 진영/.test(m.text)), '조회 결과');
  assert(a.chat.some((m) => /해킹 시도가 있었지만/.test(m.text)), '공지: 아무도 추방되지 않음');
  assert(victim.inbox.some((m) => /백신이 막아냈습니다/.test(m.text)), '백신 방어');
  assert(cs.every((x) => x.state.players.every((p) => p.alive)));

  // 낮 토론 -> 채팅
  victim.send({ t: 'chat', text: '안녕하세요 <b>x</b>' });
  await until(() => a.chat.some((m) => m.who === victim.name));
  assert(!a.chat.find((m) => m.who === victim.name).text.includes('<'));

  // 투표 시간: 모두 해커에게
  await until(() => cs[0].state.sub === 'vote', 8000).catch((e) => { console.log(JSON.stringify(cs[0].state), cs[0].chat.slice(-4)); throw e; });
  for (const x of cs) if (x !== hk) x.send({ t: 'vote', target: hk.name });
  hk.send({ t: 'vote', target: victim.name });
  await until(() => cs.every((x) => x.state.phase === 'over'), 8000);
  assert.equal(a.state.winner, 'w');
  assert(a.state.players.every((p) => p.role), '게임이 끝나면 직군 공개');

  // 탈주: 새 방에서 게임 중 연결 끊기
  const ds = ['p1', 'p2', 'p3', 'p4'].map((n) => client(port, n));
  await Promise.all(ds.map((x) => x.open));
  ds[0].send({ t: 'create', name: 'p1', room: '탈주방', pw: '', cfg: { talk: 30, vote: 30, night: 185, hackers: 1, neutrals: 0, off: OFF } }); await until(() => ds[0].state);
  for (const x of ds.slice(1)) { x.send({ t: 'join', name: x.name, room: '탈주방', pw: '' }); await until(() => x.state); }
  ds[0].send({ t: 'start' }); await until(() => ds.every((x) => x.state.phase === 'night'));
  const lv = ds.find((x) => x.state.role === 'user');
  const obs = ds.find((x) => x !== lv && x.state.role === 'hacker');
  lv.ws.close();
  await until(() => obs.state.players.find((p) => p.id === lv.name).alive === false, 3000);
  assert.equal(obs.state.players.find((p) => p.id === lv.name).cause, 'left');
  // 재접속(유예 안): 다른 사람이 끊었다가 바로 돌아오면 유지
  const st = ds.find((x) => x !== lv && x.state.role !== 'hacker');
  const tk = st.token; st.ws.close(); await sleep(100);
  const re = client(port, st.name); await re.open; re.send({ t: 'resume', room: '탈주방', token: tk }); await until(() => re.state);
  await sleep(900);
  assert.equal(re.state.players.find((p) => p.id === st.name).alive, true, '유예 안에 돌아오면 유지');

  // 전체 직군 무작위 봇 게임 (서버 경유): 끝까지 진행되고, 남의 직군이 새지 않는다
  for (let g = 0; g < 3; g++) {
    const n = 6 + g * 2, bs = Array.from({ length: n }, (_, i) => client(port, 'b' + g + '_' + i));
    await Promise.all(bs.map((x) => x.open));
    bs[0].send({ t: 'create', name: bs[0].name, room: '봇방' + g, pw: 'z', cfg: { talk: 5, vote: 5, night: 5, hackers: 2, neutrals: 2, off: [] } });
    await until(() => bs[0].state);
    for (const x of bs.slice(1)) { x.send({ t: 'join', name: x.name, room: '봇방' + g, pw: 'z' }); await until(() => x.state); }
    bs[0].send({ t: 'start' }); await until(() => bs.every((x) => x.state.phase !== 'lobby'));
    let steps = 0;
    const tick = setInterval(() => {
      for (const x of bs) {
        const s = x.state; if (!s || s.phase === 'over') continue;
        const me = s.players.find((p) => p.id === x.name);
        if (s.role !== 'dataminer') assert(s.players.every((p) => p.role === undefined || s.phase === 'over'), '직군 유출');
        const alive = s.players.filter((p) => p.alive && p.id !== x.name);
        if (!me.alive || !alive.length) continue;
        const r = ROLES[s.role];
        if (s.phase === 'night') {
          const acts = r.acts.filter((a) => a.when !== 'day');
          if (acts.length && !s.plan) { const a = acts[Math.floor(Math.random() * acts.length)]; x.send({ t: 'act', k: a.k, target: a.where === 'users' ? alive[Math.floor(Math.random() * alive.length)].id : a.tgt }); }
        } else if (s.phase === 'day') {
          if (s.sub === 'vote' && !s.myVote && !s.noVote) x.send({ t: 'vote', target: alive[Math.floor(Math.random() * alive.length)].id });
          if (s.sub === 'talk') { x.send({ t: 'chat', text: 'hi', ch: 'board' }); const d = r.acts.find((a) => a.when === 'day'); if (d && !s.dayUsed) x.send({ t: 'act', k: d.k, target: alive[0].id }); }
          if (s.role === 'troll' && !s.used && Math.random() < 0.2) x.send({ t: 'act', k: 'void' });
        }
      }
      steps++;
    }, 250);
    await until(() => bs.every((x) => x.state.phase === 'over' || !x.state.players.find((p) => p.id === x.name).alive && bs.some((y) => y.state.phase === 'over')), 120000);
    clearInterval(tick);
    const fin = bs.find((x) => x.state.phase === 'over').state;
    assert(fin.winner && fin.players.every((p) => p.role), '끝나면 직군 공개');
    bs.forEach((x) => x.ws.close());
  }
  console.log('ALL OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
