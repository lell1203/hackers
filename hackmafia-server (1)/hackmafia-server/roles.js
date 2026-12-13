'use strict';
/** 직군 정의 (서버용). 설명 문장은 화면(클라이언트)이 가지고 있고, 서버는 규칙에 필요한 것만 가진다. */
const LLM_LIMIT = 30;
const ITEM_LABEL = { firewall: '방화벽', vote_display: '투표 표시', night_activity: '밤 활동' };

// acts: k(능력 키), where(어느 파일에서 쓰는지), tgt(고정 대상), when('day'면 낮 능력)
const ROLES = {
  user:      { name: '이용자', side: 'w', acts: [] },
  police:    { name: '조회자', side: 'w', acts: [{ k: 'police', where: 'users' }] },
  doctor:    { name: '백신', side: 'w', acts: [{ k: 'doctor', where: 'users' }] },
  whitehat:  { name: '화이트해커', side: 'w', acts: [
    { k: 'watch', where: 'info', tgt: 'firewall' }, { k: 'watch', where: 'status', tgt: 'vote_display' }, { k: 'watch', where: 'status', tgt: 'night_activity' }] },
  proxy:     { name: '프록시', side: 'w', acts: [] },
  netfreak:  { name: '인터넷 폐인', side: 'w', acts: [] },
  closed:    { name: '클로즈드 소스', side: 'w', acts: [] },
  backend:   { name: '백엔드 개발자', side: 'w', acts: [] },
  security:  { name: '보안업자', side: 'w', acts: [] },
  honeypot:  { name: '허니팟', side: 'w', acts: [] },
  troll:     { name: '분탕', side: 'w', acts: [] },            // 'void' 는 별도 처리 (투표 무효화)
  mod:       { name: '임시 운영자', side: 'w', acts: [{ k: 'mod', where: 'users' }] },
  vpn:       { name: 'VPN', side: 'n', acts: [{ k: 'vpn', where: 'users' }] },
  llm:       { name: 'LLM', side: 'n', acts: [] },
  zeroday:   { name: '제로데이', side: 'n', acts: [] },
  dataminer: { name: '데이터마이너', side: 'n', acts: [
    { k: 'dmlog', where: 'users' }, { k: 'dmfw', where: 'info', tgt: 'up' }, { k: 'dmfw', where: 'info', tgt: 'down' }] },
  hacker:    { name: '해커', side: 'h', acts: [{ k: 'hack', where: 'users' }] },
  ransom:    { name: '랜섬웨어', side: 'h', acts: [{ k: 'ransom', where: 'users', when: 'day' }] },
  spy:       { name: '스파이웨어', side: 'h', acts: [{ k: 'spy', where: 'users' }] },
  ddos:      { name: '디도스', side: 'h', acts: [{ k: 'ddos', where: 'info', tgt: 'firewall' }] },
  adware:    { name: '애드웨어', side: 'h', acts: [{ k: 'adware', where: 'users' }] },
  catfisher: { name: '캣피셔', side: 'h', acts: [{ k: 'catfish', where: 'users' }] },
  trojan:    { name: '트로이 목마', side: 'h', acts: [] },
  rootkit:   { name: '루트킷', side: 'h', acts: [{ k: 'rootkit', where: 'rootlog', tgt: 'log' }] },
};
const ORDER_W = ['user', 'police', 'doctor', 'whitehat', 'proxy', 'netfreak', 'closed', 'backend', 'security', 'honeypot', 'troll', 'mod'];
const ORDER_H = ['hacker', 'ransom', 'spy', 'ddos', 'adware', 'catfisher', 'trojan', 'rootkit'];
const ORDER_N = ['vpn', 'llm', 'zeroday', 'dataminer'];

module.exports = { ROLES, ORDER_W, ORDER_H, ORDER_N, ITEM_LABEL, LLM_LIMIT };
