import assert from "node:assert/strict";
import test from "node:test";
import { getOfficialNotices } from "../src/api.js";
import { jsonResponse } from "./helpers.js";

function envWithResponse(body, status = 200) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return jsonResponse(body, status);
  };
  return { env: { STELNOTE_API_BASE: "https://api.test" }, fetchImpl, calls };
}

test("getOfficialNotices 는 정상 응답(scope=official·failedMembers 배열·official 미포함)이면 그대로 돌려준다", async () => {
  const good = {
    ok: true,
    scope: "official",
    failedMembers: ["tabi"],
    notices: [{ id: "1178342", source: "official" }],
  };
  const { env, fetchImpl, calls } = envWithResponse(good);
  const data = await getOfficialNotices(env, { limit: 20 }, { fetchImpl });
  assert.equal(data, good);
  assert.match(calls[0].url, /\/api\/notices\?scope=official&limit=20/);
});

test("getOfficialNotices 는 scope 가 official 이 아니거나 failedMembers 가 없거나 official 이 실패로 들어 있으면 던진다", async () => {
  const good = { ok: true, scope: "official", failedMembers: [], notices: [] };
  const cases = [
    ["scope 가 members", { ...good, scope: "members" }],
    ["scope 가 없음", { ok: true, failedMembers: [], notices: [] }],
    ["failedMembers 가 없음", { ok: true, scope: "official", notices: [] }],
    ["failedMembers 가 배열이 아님", { ok: true, scope: "official", failedMembers: "official", notices: [] }],
    ["failedMembers 에 official 포함", { ...good, failedMembers: ["official"] }],
    ["failedMembers 에 official 과 다른 멤버 함께", { ...good, failedMembers: ["tabi", "official"] }],
  ];
  for (const [label, body] of cases) {
    const { env, fetchImpl } = envWithResponse(body);
    await assert.rejects(getOfficialNotices(env, {}, { fetchImpl }), /공식 게시판 조회 실패/, label);
  }
  // notices 가 배열이 아니면 기존처럼 payload 오류로 던진다.
  const notArray = envWithResponse({ ...good, notices: null });
  await assert.rejects(getOfficialNotices(notArray.env, {}, { fetchImpl: notArray.fetchImpl }), /notices payload 없음/);
});
