import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDailyQueue,
  clampDailyReviewGoal,
  dailyQueueSnapshot,
  restoreDailyQueue,
  resolveDailyReviewPlan,
  scheduleStage,
  classifyMistakeTiers,
  classifyReviewPools,
  selectCollectionReviewCards,
  localDateKey,
  isDue,
  masterVocabulary,
  normalizeVocabularyProgress,
  unmasterVocabulary,
} from "../src/lib/srs.js";
import { createReviewLog } from "../src/lib/reviewLogModel.js";

const date = (day) => new Date(2026, 0, day, 12, 0, 0);
const makeCard = (id, fields = {}) => ({
  id,
  expression_en: `word ${id}`,
  meaning_zh: `词 ${id}`,
  created_date: "2025-01-01T00:00:00.000Z",
  ...fields,
});

test("today and recent collection review pools use the same reviewable-card rules and local-day boundaries", () => {
  const now = new Date(2026, 0, 10, 12, 0, 0);
  const cards = [
    makeCard("old", { created_date: new Date(2026, 0, 3, 23, 59, 59).toISOString() }),
    makeCard("week-start", { created_date: new Date(2026, 0, 4, 0, 0, 0).toISOString() }),
    makeCard("yesterday", { created_date: new Date(2026, 0, 9, 15, 0, 0).toISOString() }),
    makeCard("today-oldest", { created_date: new Date(2026, 0, 10, 8, 0, 0).toISOString() }),
    makeCard("today-newest", { created_date: new Date(2026, 0, 10, 11, 0, 0).toISOString() }),
    makeCard("future", { created_date: new Date(2026, 0, 11, 0, 0, 0).toISOString() }),
    makeCard("mastered", { created_date: now.toISOString(), mastery_level: "mastered" }),
    makeCard("missing-meaning", { created_date: now.toISOString(), meaning_zh: "" }),
    makeCard("missing-expression", { created_date: now.toISOString(), expression_en: "" }),
    makeCard("missing-date", { created_date: "" }),
  ];

  assert.deepEqual(selectCollectionReviewCards(cards, "recent", now).map((card) => card.id), [
    "today-newest", "today-oldest", "yesterday", "week-start",
  ]);
  assert.deepEqual(selectCollectionReviewCards(cards, "today", now).map((card) => card.id), [
    "today-newest", "today-oldest",
  ]);
  assert.equal(localDateKey(new Date(2026, 0, 10, 0, 0, 0)), "2026-01-10");
});

test("200 new items keep entering daily queues and due items cannot starve the new quota", () => {
  const cards = Array.from({ length: 200 }, (_, i) => makeCard(`new-${i}`));
  const seenNew = new Set();
  for (let day = 1; day <= 5; day += 1) {
    const queue = buildDailyQueue(cards, date(day));
    assert.equal(queue.backlogMode, queue.backlogCount > 100);
    assert.ok(queue.newCount >= (queue.backlogMode ? 24 : 20));
    assert.ok(queue.newCount > 0);
    for (const card of queue.queue.filter((item) => queue.sourceIds.new.includes(item.id))) {
      seenNew.add(card.id);
      const scheduled = scheduleStage(card, true, date(day));
      Object.assign(card, scheduled);
    }
  }
  assert.ok(seenNew.size >= 120);

  const crowded = [
    ...Array.from({ length: 200 }, (_, i) => makeCard(`fresh-${i}`)),
    ...Array.from({ length: 100 }, (_, i) => makeCard(`due-${i}`, {
      reviewCount: 1, correctCount: 1, intervalDays: 1,
      lastReviewedAt: "2026-01-01T12:00:00.000Z", nextReviewAt: "2026-01-02T12:00:00.000Z",
    })),
  ];
  const queue = buildDailyQueue(crowded, date(3));
  assert.equal(queue.newCount, 24);
  assert.equal(queue.dueCount, 16);
});

test("normal and backlog quotas are honored and pool shortages backfill to 40", () => {
  const normal = [
    ...Array.from({ length: 30 }, (_, i) => makeCard(`n-${i}`)),
    ...Array.from({ length: 20 }, (_, i) => makeCard(`d-${i}`, { reviewCount: 1, correctCount: 1, nextReviewAt: "2026-01-01" })),
    ...Array.from({ length: 10 }, (_, i) => makeCard(`w-${i}`, { reviewCount: 2, correctCount: 1, wrongCount: 1, lastReviewedAt: "2026-01-02" })),
  ];
  const normalQueue = buildDailyQueue(normal, date(3));
  assert.deepEqual(normalQueue.counts, { new: 20, due: 15, weak: 5 });
  assert.equal(normalQueue.queue.length, 40);

  const backlog = [...Array.from({ length: 150 }, (_, i) => makeCard(`b-${i}`)), ...normal.slice(30)];
  const backlogQueue = buildDailyQueue(backlog, date(3));
  assert.deepEqual(backlogQueue.counts, { new: 24, due: 12, weak: 4 });
  assert.equal(backlogQueue.queue.length, 40);

  const shortage = buildDailyQueue([makeCard("only-new-1"), makeCard("only-new-2")], date(3));
  assert.equal(shortage.queue.length, 2);
  assert.equal(shortage.newCount, 2);
});

test("daily snapshot is stable on refresh and expires on the next local date", () => {
  const cards = Array.from({ length: 50 }, (_, i) => makeCard(`stable-${i}`));
  const first = buildDailyQueue(cards, date(5));
  const snapshot = dailyQueueSnapshot({ ...first, completedIds: [first.ids[0]] }, date(5));
  const restoredSameDay = restoreDailyQueue(JSON.parse(JSON.stringify(snapshot)), cards, date(5));
  assert.deepEqual(restoredSameDay.ids, first.ids);
  assert.deepEqual(restoredSameDay.completedIds, [first.ids[0]]);
  assert.equal(restoreDailyQueue(snapshot, cards, date(6)), null);
});

test("correct answers advance through 1/3/7/14/30/60 day intervals", () => {
  let card = makeCard("ladder");
  const expected = [1, 3, 7, 14, 30, 60];
  let day = 1;
  for (const interval of expected) {
    card = { ...card, ...scheduleStage(card, true, date(day)) };
    assert.equal(card.intervalDays, interval);
    assert.equal(card.nextReviewAt, new Date(date(day).getTime() + interval * 86400000).toISOString());
    day += interval;
  }
  assert.equal(card.reviewCount, expected.length);
  assert.equal(card.correctCount, expected.length);
  assert.equal(card.status, "mastered");
  assert.equal(card.review_history.length, expected.length);
});

test("wrong answers downgrade intervals without resetting history and each same-day answer counts", () => {
  const cases = [[60, 14], [30, 7], [14, 3], [7, 1], [3, 1], [1, 1]];
  for (const [previous, expected] of cases) {
    const card = makeCard(`wrong-${previous}`, { reviewCount: 4, correctCount: 3, wrongCount: 1, intervalDays: previous });
    const first = scheduleStage(card, false, date(10));
    assert.equal(first.intervalDays, expected);
    assert.equal(first.reviewCount, 5);
    assert.equal(first.wrongCount, 2);
    const duplicate = scheduleStage({ ...card, ...first }, false, new Date(date(10).getTime() + 5 * 3600000));
    assert.equal(duplicate.reviewCount, first.reviewCount + 1);
    assert.equal(duplicate.wrongCount, first.wrongCount + 1);
  }
});

test("daily queue and review progress survive user_state JSON serialization and restoration", () => {
  const cards = [makeCard("cloud-new"), makeCard("cloud-due", { reviewCount: 1, correctCount: 1, intervalDays: 1, nextReviewAt: "2026-01-01T00:00:00.000Z" })];
  const built = buildDailyQueue(cards, date(5));
  const session = {
    date: built.date,
    dailyQueue: dailyQueueSnapshot({ ...built, completedIds: ["cloud-new"] }, date(5)),
    queue: ["cloud-due"], idx: 0, phase: "r2", reviewed: 3, completedIds: ["cloud-new"],
  };
  const userState = { vocab: cards, reviewSession: session };
  const decoded = JSON.parse(JSON.stringify(userState));
  const restored = restoreDailyQueue(decoded.reviewSession.dailyQueue, decoded.vocab, date(5));
  assert.deepEqual(restored.ids, built.ids);
  assert.deepEqual(restored.completedIds, ["cloud-new"]);
  assert.equal(decoded.reviewSession.phase, "r2");
  assert.equal(decoded.reviewSession.reviewed, 3);
  assert.equal(decoded.vocab[1].reviewCount, 1);
});

test("every answer log keeps the durable review fields and normalizes the review mode", () => {
  const log = createReviewLog({
    vocabularyId: "word-1", reviewedAt: date(5), sessionId: "00000000-0000-4000-8000-000000000001",
    questionType: "r2", userAnswer: "wrong", correctAnswer: "right", isCorrect: false,
    rating: 0, responseTimeMs: 843, previousMastery: "learning", newMastery: "learning",
    previousNextReviewAt: date(6), newNextReviewAt: date(6), reviewMode: "weak",
  });
  assert.equal(log.vocabulary_id, "word-1");
  assert.equal(log.is_correct, false);
  assert.equal(log.review_mode, "weak");
  assert.equal(log.response_time_ms, 843);
  assert.equal(log.user_answer, "wrong");
  assert.equal(log.correct_answer, "right");
  assert.ok(log.id);
});

test("legacy vocabulary progress normalizes old counters and review history without losing data", () => {
  const normalized = normalizeVocabularyProgress({
    id: "legacy", review_count: 3, correct_count: 2, error_count: 1,
    interval_days: 7, last_reviewed_date: "2026-01-02T00:00:00.000Z",
    review_history: [{ date: "2026-01-01", result: "wrong" }], stage: 3,
  });
  assert.equal(normalized.reviewCount, 3);
  assert.equal(normalized.correctCount, 2);
  assert.equal(normalized.wrongCount, 1);
  assert.equal(normalized.intervalDays, 7);
  assert.equal(normalized.review_history.length, 1);
  assert.equal(normalized.last_reviewed_at, "2026-01-02T00:00:00.000Z");
});

test("a single miss enters mistake tiers and recent stable results downgrade old weakness", () => {
  const logs = [
    { vocabulary_id: "occasional", reviewed_at: "2026-01-01", is_correct: false },
    ...[2, 3, 4, 5].map((day) => ({ vocabulary_id: "occasional", reviewed_at: `2026-01-0${day}`, is_correct: true })),
    { vocabulary_id: "weak", reviewed_at: "2026-01-05", is_correct: false },
    { vocabulary_id: "focus", reviewed_at: "2026-01-04", is_correct: false },
    { vocabulary_id: "focus", reviewed_at: "2026-01-05", is_correct: false },
  ];
  const tiers = classifyMistakeTiers([
    makeCard("occasional", { reviewCount: 5, wrongCount: 1, nextReviewAt: "2026-01-10" }),
    makeCard("weak", { reviewCount: 3, wrongCount: 1 }),
    makeCard("focus", { reviewCount: 3, wrongCount: 2 }),
  ], logs, date(6));
  assert.deepEqual(tiers.occasional.map((card) => card.id), ["occasional"]);
  assert.deepEqual(tiers.weak.map((card) => card.id), ["weak"]);
  assert.deepEqual(tiers.focus.map((card) => card.id), ["focus"]);
});

test("custom daily goals scale the 40-card quotas and clamp to 5–100", () => {
  const cards = [
    ...Array.from({ length: 30 }, (_, i) => makeCard(`goal-n-${i}`)),
    ...Array.from({ length: 20 }, (_, i) => makeCard(`goal-d-${i}`, { reviewCount: 1, correctCount: 1, nextReviewAt: "2026-01-01" })),
    ...Array.from({ length: 10 }, (_, i) => makeCard(`goal-w-${i}`, { reviewCount: 2, correctCount: 1, wrongCount: 1, lastReviewedAt: "2026-01-02" })),
  ];
  const small = buildDailyQueue(cards, date(3), 10);
  assert.equal(small.goal, 10);
  assert.equal(small.queue.length, 10);
  assert.equal(small.newCount + small.dueCount + small.weakCount, 10);
  const forty = buildDailyQueue(cards, date(3), 40);
  assert.equal(forty.goal, 40);
  assert.equal(forty.queue.length, 40);
  assert.equal(forty.newCount + forty.dueCount + forty.weakCount, 40);
  const wide = buildDailyQueue(cards, date(3), 100);
  assert.equal(wide.goal, 100);
  assert.equal(wide.queue.length, 60);
  assert.ok(wide.queue.length <= 100);
  const unchanged = buildDailyQueue(cards, date(3));
  assert.deepEqual(unchanged.counts, { new: 20, due: 15, weak: 5 });
  assert.equal(clampDailyReviewGoal(0), 5);
  assert.equal(clampDailyReviewGoal(500), 100);
  assert.equal(clampDailyReviewGoal("40"), 40);
  assert.equal(clampDailyReviewGoal(null), 40);
});

test("mastered cards leave the daily queue and due list, and 斩 can be undone", () => {
  const mastered = makeCard("gone", { mastery_level: "mastered" });
  const dueMastered = makeCard("old", { mastery_level: "mastered", reviewCount: 2, nextReviewAt: "2020-01-01" });
  const fresh = makeCard("stay");
  const queue = buildDailyQueue([mastered, dueMastered, fresh], date(3));
  assert.deepEqual(queue.ids, ["stay"]);
  assert.deepEqual(classifyReviewPools([mastered, dueMastered, fresh], date(3)).new.map((card) => card.id), ["stay"]);
  assert.equal(isDue(dueMastered), false);
  assert.equal(isDue(fresh), true);
  const fields = masterVocabulary(makeCard("wiener"), date(3));
  assert.equal(fields.mastery_level, "mastered");
  assert.equal(fields.review_status, "mastered");
  assert.equal(fields.stage, 5);
  assert.ok(fields.intervalDays >= 60);
  const restored = unmasterVocabulary({ ...makeCard("wiener"), ...fields }, date(3));
  assert.equal(restored.mastery_level, "learning");
  assert.equal(restored.review_status, "learning");
  assert.equal(isDue({ ...makeCard("wiener"), ...restored }), true);
});

test("a finished batch with 18 completed cards still offers 22 of a 40-card goal", () => {
  const cards = Array.from({ length: 57 }, (_, i) => makeCard(i + 1));
  const completedIds = cards.slice(0, 18).map((card) => card.id);
  const pending = cards.slice(18).map((card) => card.id);
  const session = {
    reviewMode: "daily",
    completed: true,
    phase: "done",
    dailyQueue: { date: localDateKey(date(10)), ids: pending, completedIds, goal: 40 },
  };
  const plan = resolveDailyReviewPlan(cards, session, date(10), 40);
  assert.deepEqual(plan.completedIds, completedIds);
  assert.deepEqual(plan.queue.map((card) => card.id), pending.slice(0, 22));
  assert.equal(plan.ids.length, 40);
  assert.equal(plan.carryIds.length, 17);
});

test("a new day rebuilds the daily plan from each card's schedule instead of carrying yesterday's queue", () => {
  const cards = [
    makeCard("finished"),
    makeCard("unfinished", { review_count: 2, last_reviewed_at: date(10).toISOString(), next_review_date: date(20).toISOString() }),
    makeCard("overflow"),
    makeCard("fresh"),
  ];
  const previous = { date: localDateKey(date(10)), ids: ["finished", "unfinished"], completedIds: ["finished"], carryIds: ["overflow"] };
  const plan = resolveDailyReviewPlan(cards, { dailyQueue: previous }, date(11), 3);
  assert.deepEqual(plan.completedIds, []);
  assert.deepEqual(plan.carryIds, []);
  const ids = plan.queue.map((card) => card.id);
  assert.equal(ids.includes("unfinished"), false);
  assert.deepEqual([...ids].sort(), ["finished", "fresh", "overflow"]);
});

test("unfinished cards stay in the plan for the rest of the same day", () => {
  const cards = [makeCard("a"), makeCard("b"), makeCard("c")];
  const previous = { date: localDateKey(date(10)), ids: ["a", "b"], completedIds: ["a"], carryIds: ["c"] };
  const plan = resolveDailyReviewPlan(cards, { dailyQueue: previous }, date(10), 2);
  assert.deepEqual(plan.queue.map((card) => card.id), ["b"]);
  assert.deepEqual(plan.carryIds, ["c"]);
});

test("three correct answers in one session move the interval only one step", () => {
  let card = makeCard("session");
  for (const hour of [0, 1, 2]) card = { ...card, ...scheduleStage(card, true, new Date(date(10).getTime() + hour * 3600000)) };
  assert.equal(card.intervalDays, 1);
  assert.equal(card.reviewCount, 3);
  const nextDay = { ...card, ...scheduleStage(card, true, date(11)) };
  assert.equal(nextDay.intervalDays, 3);
});

test("a same-day miss is not undone by a correct retry", () => {
  let card = makeCard("miss", { reviewCount: 3, correctCount: 3, intervalDays: 7 });
  card = { ...card, ...scheduleStage(card, false, date(10)) };
  assert.equal(card.intervalDays, 1);
  card = { ...card, ...scheduleStage(card, true, new Date(date(10).getTime() + 3600000)) };
  assert.equal(card.intervalDays, 1);
  assert.equal(card.wrongCount, 1);
});

test("a recent mistake that is not due yet does not take a slot from unreviewed words", () => {
  const now = date(10);
  const reviewedToday = makeCard("missed-today", {
    reviewCount: 2, wrongCount: 1,
    last_reviewed_date: now.toISOString(),
    next_review_date: date(11).toISOString(),
    review_history: [{ date: now.toISOString(), result: "wrong" }],
  });
  const dueWeak = makeCard("missed-earlier", {
    reviewCount: 2, wrongCount: 1,
    last_reviewed_date: date(8).toISOString(),
    next_review_date: date(9).toISOString(),
    review_history: [{ date: date(8).toISOString(), result: "wrong" }],
  });
  const fresh = Array.from({ length: 5 }, (_, i) => makeCard(`fresh-${i}`));
  const pools = classifyReviewPools([reviewedToday, dueWeak, ...fresh], now);
  assert.deepEqual(pools.weak.map((card) => card.id), ["missed-earlier"]);
  assert.equal(pools.due.some((card) => card.id === "missed-today"), false);
  const queue = buildDailyQueue([reviewedToday, dueWeak, ...fresh], now, 6);
  assert.equal(queue.ids.includes("missed-today"), false);
  assert.equal(queue.newCount, 5);
});
