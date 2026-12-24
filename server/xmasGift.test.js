import test from "node:test";
import assert from "node:assert/strict";
import { handleXmasGift } from "./xmasGift.js";

const env = { VITE_SUPABASE_URL: "https://ref.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-key" };
const photo = { src: "data:image/jpeg;base64,AAAA", cap: "海边" };

function fakeDb({ bucket = true } = {}) {
  const rows = new Map();
  const calls = [];
  let hasBucket = bucket;
  const fetchImpl = async (url, opt = {}) => {
    calls.push({ url, opt });
    if (url.endsWith("/storage/v1/bucket")) { hasBucket = true; return { ok: true, status: 200 }; }
    const id = url.split("/").pop().replace(".json", "");
    if (!hasBucket) return { ok: false, status: 400, text: async () => '{"error":"Bucket not found"}' };
    if (opt.method === "POST") { rows.set(id, JSON.parse(opt.body)); return { ok: true, status: 200 }; }
    return rows.has(id) ? { ok: true, status: 200, json: async () => rows.get(id) } : { ok: false, status: 400 };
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

test("creates the private bucket on first save", async () => {
  const db = fakeDb({ bucket: false });
  const { id } = await handleXmasGift({ action: "save", gift: { to: "a", msg: "b", photos: [photo] } }, env, db.fetchImpl);
  const create = db.calls.find((c) => c.url.endsWith("/bucket"));
  assert.equal(JSON.parse(create.opt.body).public, false);
  assert.equal((await handleXmasGift({ action: "load", id }, env, db.fetchImpl)).gift.to, "a");
});

test("missing gift is a 404", async () => {
  await assert.rejects(handleXmasGift({ action: "load", id: "abcdefghij" }, env, fakeDb().fetchImpl), { status: 404 });
});
