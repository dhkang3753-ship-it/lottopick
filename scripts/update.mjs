// 동행복권 최신 당첨번호를 가져와 data/lotto.json 에 반영한다.
// 실패하면 파일을 수정하지 않고 종료 코드 1로 끝난다 (임의 번호 생성 금지).
import { readFileSync, writeFileSync } from "node:fs";

const FILE = "data/lotto.json";
const API = (n) => `https://www.dhlottery.co.kr/common.do?method=getLottoNumber&drwNo=${n}`;
const now = () => new Date().toISOString();

function validate(d, n) {
  const all = [...d.nums, d.bonus];
  if (d.round !== n) throw new Error(`회차 불일치: 요청 ${n}, 응답 ${d.round}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) throw new Error(`추첨일 형식 오류: ${d.date}`);
  if (d.nums.length !== 6) throw new Error("본번호가 6개가 아닙니다");
  if (all.some((x) => !Number.isInteger(x) || x < 1 || x > 45)) throw new Error("번호 범위(1~45) 오류");
  if (new Set(d.nums).size !== 6) throw new Error("본번호 중복");
  if (new Set(all).size !== 7) throw new Error("보너스 번호가 본번호와 중복");
}

async function fetchRound(n) {
  const res = await fetch(API(n), {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; lottopick-bot)", Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} (제${n}회)`);
  const text = await res.text();
  let j;
  try { j = JSON.parse(text); }
  catch { throw new Error(`JSON이 아닌 응답 (제${n}회): ${text.slice(0, 80).replace(/\s+/g, " ")}`); }
  if (j.returnValue !== "success") return null; // 아직 추첨 전이거나 없는 회차
  const d = {
    round: j.drwNo,
    date: j.drwNoDate,
    nums: [1, 2, 3, 4, 5, 6].map((i) => j["drwtNo" + i]).sort((a, b) => a - b),
    bonus: j.bnusNo,
    source: API(n),
    verified: true,
    collectedAt: now(),
  };
  validate(d, n);
  return d;
}

const db = JSON.parse(readFileSync(FILE, "utf8"));
db.draws ||= [];
db.log ||= [];
const notes = [];
let changed = false;

// 1) 미검증(초기/수동) 데이터는 공식 결과와 대조해 검증하거나 교체
for (let i = 0; i < db.draws.length; i++) {
  const old = db.draws[i];
  if (old.verified) continue;
  const o = await fetchRound(old.round);
  if (!o) { notes.push(`제${old.round}회 공식 결과 없음`); continue; }
  const same = o.nums.join() === old.nums.join() && o.bonus === old.bonus && o.date === old.date;
  db.draws[i] = o;
  changed = true;
  notes.push(same ? `제${old.round}회 검증 완료` : `제${old.round}회 초기값과 달라 공식 데이터로 교체`);
}

// 2) 새 회차 (최대 5회차까지 따라잡기)
const have = new Set(db.draws.map((d) => d.round));
let n = Math.max(0, ...have) + 1;
for (let i = 0; i < 5; i++, n++) {
  const o = await fetchRound(n);
  if (!o) break;
  if (have.has(n)) continue; // 중복 등록 방지
  db.draws.push(o);
  have.add(n);
  changed = true;
  notes.push(`제${n}회 추가`);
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
