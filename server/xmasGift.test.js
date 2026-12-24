import test from "node:test";
import assert from "node:assert/strict";
import { handleXmasGift } from "./xmasGift.js";

const env = { VITE_SUPABASE_URL: "https://ref.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-key" };
const photo = { src: "data:image/jpeg;base64,AAAA", cap: "海边" };

function fakeDb() {
  const rows = new Map();
  const calls = [];
  const fetchImpl = async (url, opt = {}) => {
    calls.push({ url, opt });
    if (opt.method === "POST") {
      const b = JSON.parse(opt.body);
      rows.set(b.id, b.data);
      return { ok: true, status: 201 };
    }
    const id = new URL(url).searchParams.get("id").slice(3);
    return { ok: true, status: 200, json: async () => (rows.has(id) ? [{ data: rows.get(id) }] : []) };
  };
  return { rows, calls, fetchImpl };
}

test("saves a gift and loads it back by id", async () => {
  const db = fakeDb();
  const { id } = await handleXmasGift({ action: "save", gift: { to: "小明", from: "月月", msg: "圣诞快乐", colors: { leaf: "pine" }, photos: [photo] } }, env, db.fetchImpl);
  assert.match(id, /^[a-z0-9]{10}$/);
  assert.equal(db.calls[0].opt.headers.apikey, "service-key");
  const { gift } = await handleXmasGift({ action: "load", id }, env, db.fetchImpl);
  assert.equal(gift.to, "小明");
  assert.equal(gift.photos[0].cap, "海边");
});

test("rejects photos that are not image data urls", async () => {
  const db = fakeDb();
  await assert.rejects(handleXmasGift({ action: "save", gift: { to: "a", msg: "b", photos: [{ src: "https://evil.example/x.png" }] } }, env, db.fetchImpl), { status: 400 });
});

test("unknown id is a 404 without querying", async () => {
  const db = fakeDb();
  await assert.rejects(handleXmasGift({ action: "load", id: "../../x" }, env, db.fetchImpl), { status: 404 });
  assert.equal(db.calls.length, 0);
});

test("missing storage config is a 503", async () => {
  await assert.rejects(handleXmasGift({ action: "load", id: "abcdefghij" }, {}, fakeDb().fetchImpl), { status: 503 });
});
