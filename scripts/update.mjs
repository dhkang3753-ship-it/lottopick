// 동행복권 전체 회차 JSON을 읽어 data/lotto.json 에 반영한다 (과거 회차 전체 + 최신 회차).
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
    verified: true,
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
  const draws = [], skipped = [];
  for (const r of list) {
    try { draws.push(toDraw(r)); } catch (e) { skipped.push(`${r?.ltEpsd}: ${e.message}`); }
  }
  if (draws.length === 0) throw new Error(`유효한 회차가 없습니다: ${skipped[0]}`);
  return { draws, skipped };
}

// 회차당 한 줄로 저장해 파일을 작게 유지한다.
function serialize(db) {
  const log = JSON.stringify(db.log, null, 2).replace(/\n/g, "\n  ");
  return `{\n  "updatedAt": ${JSON.stringify(db.updatedAt ?? null)},\n  "checkedAt": ${JSON.stringify(db.checkedAt ?? null)},\n  "source": ${JSON.stringify(API)},\n  "draws": [\n${db.draws.map((d) => "    " + JSON.stringify(d)).join(",\n")}\n  ],\n  "log": ${log}\n}\n`;
}

const db = JSON.parse(readFileSync(FILE, "utf8"));
db.draws ||= [];
db.log ||= [];
const { draws: offList, skipped } = await fetchAll();
const official = new Map(offList.map((d) => [d.round, d]));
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

// 2) 저장되지 않은 모든 회차 추가 (과거 회차 포함, 이미 있는 회차는 건너뜀)
const have = new Set(db.draws.map((d) => d.round));
const added = [];
for (const [round, d] of [...official].sort((a, b) => a[0] - b[0])) {
  if (have.has(round)) continue;
  db.draws.push(d);
  have.add(round);
  added.push(round);
}
if (added.length) {
  changed = true;
  notes.push(added.length <= 5 ? added.map((r) => `제${r}회 추가`).join(", ") : `${added.length}개 회차 추가 (제${added[0]}~${added[added.length - 1]}회)`);
}
if (skipped.length) notes.push(`검증 실패로 제외 ${skipped.length}건 (${skipped[0]})`);

db.draws.sort((a, b) => a.round - b.round);
db.checkedAt = now();
if (changed) {
  db.updatedAt = now();
  db.log.unshift({ at: db.updatedAt, result: "성공", note: notes.join(", ") });
  db.log = db.log.slice(0, 30);
}
writeFileSync(FILE, serialize(db));
console.log(changed ? `갱신: ${notes.join(", ")}` : "새 회차 없음");
