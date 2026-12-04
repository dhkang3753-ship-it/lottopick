// 동행복권 전체 회차 JSON에서 최신 당첨번호를 읽어 data/lotto.json 에 반영한다.
// 실패하면 파일을 수정하지 않고 종료 코드 1로 끝난다 (임의 번호 생성 금지).
import { readFileSync, writeFileSync } from "node:fs";

const FILE = "data/lotto.json";
const API = "https://www.dhlottery.co.kr/lt645/selectPstLt645Info.do?srchLtEpsd=all";
const now = () => new Date().toISOString();

function normDate(v) {
  const s = String(v ?? "").trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{4})[./](\d{2})[./](\d{2})$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  throw new Error(`추첨일 형식을 알 수 없습니다: ${s}`);
}

function toDraw(r) {
  const d = {
    round: Number(r.ltEpsd),
    date: normDate(r.ltRflYmd),
    nums: [1, 2, 3, 4, 5, 6].map((i) => Number(r["tm" + i + "WnNo"])).sort((a, b) => a - b),
    bonus: Number(r.bnsWnNo),
    source: API,
    verified: true,
    collectedAt: now(),
  };
  const all = [...d.nums, d.bonus];
  if (!Number.isInteger(d.round) || d.round < 1) throw new Error(`회차 오류: ${r.ltEpsd}`);
  if (all.some((x) => !Number.isInteger(x) || x < 1 || x > 45)) throw new Error(`제${d.round}회 번호 범위(1~45) 오류`);
  if (new Set(d.nums).size !== 6) throw new Error(`제${d.round}회 본번호 중복`);
  if (new Set(all).size !== 7) throw new Error(`제${d.round}회 보너스 번호가 본번호와 중복`);
  return d;
}

async function fetchAll() {
  const res = await fetch(API, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; lottopick-bot)",
      Accept: "application/json, text/plain, */*",
      Referer: "https://www.dhlottery.co.kr/lt645/result",
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); }
  catch { throw new Error(`JSON이 아닌 응답: ${text.slice(0, 80).replace(/\s+/g, " ")}`); }
  const list = j?.data?.list ?? j?.list;
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`응답 구조가 달라졌습니다: ${Object.keys(j ?? {}).join(",")}`);
  }
  return list.map(toDraw);
}

const db = JSON.parse(readFileSync(FILE, "utf8"));
db.draws ||= [];
db.log ||= [];
const official = new Map((await fetchAll()).map((d) => [d.round, d]));
const notes = [];
let changed = false;

// 1) 미검증(초기/수동) 데이터는 공식 결과와 대조해 검증하거나 교체
for (let i = 0; i < db.draws.length; i++) {
  const old = db.draws[i];
  if (old.verified) continue;
  const o = official.get(old.round);
  if (!o) { notes.push(`제${old.round}회 공식 결과 없음`); continue; }
  const same = o.nums.join() === old.nums.join() && o.bonus === old.bonus && o.date === old.date;
  db.draws[i] = o;
  changed = true;
  notes.push(same ? `제${old.round}회 검증 완료` : `제${old.round}회 초기값과 달라 공식 데이터로 교체`);
}

// 2) 새 회차 추가 (이미 있는 회차는 건너뜀)
const have = new Set(db.draws.map((d) => d.round));
const max = Math.max(0, ...have);
for (const [round, d] of [...official].sort((a, b) => a[0] - b[0])) {
  if (round <= max || have.has(round)) continue;
  db.draws.push(d);
  have.add(round);
  changed = true;
  notes.push(`제${round}회 추가`);
}

db.draws.sort((a, b) => a.round - b.round);
db.checkedAt = now();
if (changed) {
  db.updatedAt = now();
  db.log.unshift({ at: db.updatedAt, result: "성공", note: notes.join(", ") });
  db.log = db.log.slice(0, 30);
}
writeFileSync(FILE, JSON.stringify(db, null, 2) + "\n");
console.log(changed ? `갱신: ${notes.join(", ")}` : "새 회차 없음");

