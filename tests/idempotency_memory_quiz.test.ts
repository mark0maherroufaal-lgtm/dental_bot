import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Bot } from "grammy";

import {
    claimProcessedUpdate,
    IdempotencyDbClient
} from "../src/db/idempotency";
import {
    MemoryRow,
    filterUserMemories,
    extractMemoryFromEgyptianText,
    isRecallMemoriesQuery,
    formatMemoriesForPrompt,
    saveMemory,
    getActiveMemories,
    deleteMemoryById
} from "../src/db/memories";
import {
    QuizQuestion,
    parseQuizQuestionJson,
    buildQuizKeyboard,
    getFallbackDentalQuestion,
    setupQuizCommands
} from "../src/commands/quiz";

// Compile-time guarantee that real @supabase/supabase-js SupabaseClient satisfies IdempotencyDbClient
type AssertSupabaseCompatible = SupabaseClient extends IdempotencyDbClient ? true : never;
const _supabaseCompatible: AssertSupabaseCompatible = true;
void _supabaseCompatible;

describe("Webhook Idempotency (src/db/idempotency.ts)", () => {
    it("claims a fresh update_id and returns true", async () => {
        const inserted: Array<{ table: string; rows: Array<{ update_id: number }> }> = [];
        const fakeClient: IdempotencyDbClient = {
            from(table: string) {
                return {
                    async insert(rows: Array<{ update_id: number }>) {
                        inserted.push({ table, rows });
                        return { error: null };
                    }
                };
            }
        };

        const claimed = await claimProcessedUpdate(987654321, fakeClient);
        assert.equal(claimed, true);
        assert.equal(inserted.length, 1);
        assert.equal(inserted[0].table, "processed_updates");
        assert.deepEqual(inserted[0].rows, [{ update_id: 987654321 }]);
    });

    it("returns false on Postgres unique constraint violation (23505)", async () => {
        const fakeClient: IdempotencyDbClient = {
            from() {
                return {
                    async insert() {
                        return {
                            error: {
                                code: "23505",
                                message: "duplicate key value violates unique constraint"
                            }
                        };
                    }
                };
            }
        };

        const claimed = await claimProcessedUpdate(111222, fakeClient);
        assert.equal(claimed, false);
    });

    it("returns false when error message reports duplicate key even without code", async () => {
        const fakeClient: IdempotencyDbClient = {
            from() {
                return {
                    async insert() {
                        return {
                            error: {
                                message: "ERROR: duplicate key value violates primary key"
                            }
                        };
                    }
                };
            }
        };

        const claimed = await claimProcessedUpdate(111223, fakeClient);
        assert.equal(claimed, false);
    });

    it("fails open (returns true) on non-duplicate DB errors", async () => {
        const fakeClient: IdempotencyDbClient = {
            from() {
                return {
                    async insert() {
                        return {
                            error: {
                                code: "42P01",
                                message: 'relation "processed_updates" does not exist'
                            }
                        };
                    }
                };
            }
        };

        const claimed = await claimProcessedUpdate(555666, fakeClient);
        assert.equal(claimed, true);
    });

    it("fails open (returns true) when DB client throws a network error", async () => {
        const fakeClient: IdempotencyDbClient = {
            from() {
                return {
                    async insert() {
                        throw new Error("ECONNRESET");
                    }
                };
            }
        };

        const claimed = await claimProcessedUpdate(555667, fakeClient);
        assert.equal(claimed, true);
    });

    it("fails open (returns true) when DB insert exceeds timeoutMs", async () => {
        const fakeClient: IdempotencyDbClient = {
            from() {
                return {
                    insert() {
                        return new Promise(() => {
                            // intentionally never settles to simulate hung Supabase call
                        });
                    }
                };
            }
        };

        const startedAt = Date.now();
        const claimed = await claimProcessedUpdate(777888, fakeClient, 40);
        const elapsed = Date.now() - startedAt;

        assert.equal(claimed, true);
        assert.ok(elapsed < 500, `Expected timeout race to resolve quickly, took ${elapsed}ms`);
    });

    it("returns true immediately without DB call if updateId is not finite", async () => {
        let called = false;
        const fakeClient: IdempotencyDbClient = {
            from() {
                called = true;
                return {
                    async insert() {
                        return { error: null };
                    }
                };
            }
        };

        assert.equal(await claimProcessedUpdate(Number.NaN, fakeClient), true);
        assert.equal(await claimProcessedUpdate(Number.POSITIVE_INFINITY, fakeClient), true);
        assert.equal(called, false);
    });
});

describe("Cognitive Long-Term Memory (src/db/memories.ts)", () => {
    it("filterUserMemories strips EVENING_WRAPUP_* and MORNING_BRIEFING_* cron lock rows", () => {
        const rows: MemoryRow[] = [
            {
                id: "1",
                telegram_id: "5785296270",
                memory_type: "EVENING_WRAPUP_2026-12-06",
                memory_value: "SENT",
                source: "cron"
            },
            {
                id: "2",
                telegram_id: "5785296270",
                memory_type: "MORNING_BRIEFING_2026-12-06",
                memory_value: "SENT",
                source: "cron"
            },
            {
                id: "3",
                telegram_id: "5785296270",
                memory_type: "Clinical Preference",
                memory_value: "دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm"
            },
            {
                id: "4",
                telegram_id: "5785296270",
                memory_type: "Study Habit",
                memory_value: "بذاكر أحسن بعد الفجر"
            }
        ];

        const filtered = filterUserMemories(rows);
        assert.equal(filtered.length, 2);
        assert.deepEqual(
            filtered.map((r) => r.id),
            ["3", "4"]
        );
    });

    it("extractMemoryFromEgyptianText extracts clinical preference from Egyptian Arabic", () => {
        const extracted = extractMemoryFromEgyptianText(
            "افتكر إن دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm"
        );
        assert.ok(extracted);
        assert.equal(extracted.memoryType, "Clinical Preference");
        assert.equal(extracted.memoryValue, "دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm");
    });

    it("extractMemoryFromEgyptianText extracts study habit and strips polite leading إني", () => {
        const extracted = extractMemoryFromEgyptianText(
            "احفظ عندك إني بذاكر أحسن بعد الفجر"
        );
        assert.ok(extracted);
        assert.equal(extracted.memoryType, "Study Habit");
        assert.equal(extracted.memoryValue, "بذاكر أحسن بعد الفجر");
    });

    it("extractMemoryFromEgyptianText infers Budget Rule for money memories", () => {
        const extracted = extractMemoryFromEgyptianText(
            "خلي في بالك ميزانية مصاريف الشهر 3000 جنيه"
        );
        assert.ok(extracted);
        assert.equal(extracted.memoryType, "Budget Rule");
        assert.ok(extracted.memoryValue.includes("3000 جنيه"));
    });

    it("extractMemoryFromEgyptianText infers Personal Note for general memories", () => {
        const extracted = extractMemoryFromEgyptianText(
            "سجل معلومة بحب القهوة السادة قبل الخروج"
        );
        assert.ok(extracted);
        assert.equal(extracted.memoryType, "Personal Note");
        assert.equal(extracted.memoryValue, "بحب القهوة السادة قبل الخروج");
    });

    it("extractMemoryFromEgyptianText supports افتكرلي and تذكر ان variants", () => {
        const m1 = extractMemoryFromEgyptianText("افتكرلي عندي سكشن إندو يوم التلات");
        assert.ok(m1);
        assert.equal(m1.memoryType, "Clinical Preference");
        assert.ok(m1.memoryValue.includes("سكشن إندو"));

        const m2 = extractMemoryFromEgyptianText("تذكر ان بحب النوم بدري");
        assert.ok(m2);
        assert.equal(m2.memoryType, "Personal Note");
        assert.equal(m2.memoryValue, "بحب النوم بدري");
    });

    it("extractMemoryFromEgyptianText returns null for normal chat or very short values", () => {
        assert.equal(extractMemoryFromEgyptianText("فكرني أذاكر أوبرا بكره"), null);
        assert.equal(extractMemoryFromEgyptianText("ازيك يا دكتور عامل ايه"), null);
        assert.equal(extractMemoryFromEgyptianText("افتكر إن لا"), null);
    });

    it("isRecallMemoriesQuery recognizes Arabic recall prompts and ignores regular chat", () => {
        assert.equal(isRecallMemoriesQuery("فاكر إيه عني؟"), true);
        assert.equal(isRecallMemoriesQuery("فاكر ايه عني"), true);
        assert.equal(isRecallMemoriesQuery("وريني الذكريات"), true);
        assert.equal(isRecallMemoriesQuery("ايه اللي في ذاكرتك؟"), true);
        assert.equal(isRecallMemoriesQuery("إيه اللي حافظه عني"), true);
        assert.equal(isRecallMemoriesQuery("ايه اللي حافظه عني؟"), true);

        assert.equal(isRecallMemoriesQuery("عليا ايه النهارده؟"), false);
        assert.equal(isRecallMemoriesQuery("افتكر إن دكتور الأوبرا شديد"), false);
    });

    it("formatMemoriesForPrompt returns empty string when empty or only cron locks", () => {
        assert.equal(formatMemoriesForPrompt([]), "");
        assert.equal(
            formatMemoriesForPrompt([
                {
                    telegram_id: "5785296270",
                    memory_type: "EVENING_WRAPUP_2026-12-06",
                    memory_value: "SENT"
                }
            ]),
            ""
        );
    });

    it("formatMemoriesForPrompt formats active user memories as compact bullets", () => {
        const formatted = formatMemoriesForPrompt([
            {
                telegram_id: "5785296270",
                memory_type: "EVENING_WRAPUP_2026-12-06",
                memory_value: "SENT"
            },
            {
                telegram_id: "5785296270",
                memory_type: "Clinical Preference",
                memory_value: "دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm"
            }
        ]);
        assert.ok(formatted.includes("Clinical Preference"));
        assert.ok(formatted.includes("دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm"));
        assert.equal(formatted.includes("EVENING_WRAPUP"), false);
    });

    it("saveMemory deduplicates identical memory_value for the same user", async () => {
        const store: MemoryRow[] = [];
        const fakeDb: any = {
            from() {
                return {
                    select() {
                        const filters: Record<string, string> = {};
                        const builder: any = {
                            eq(col: string, val: string) {
                                filters[col] = val;
                                return builder;
                            },
                            limit() {
                                const matches = store.filter(
                                    (r) =>
                                        r.telegram_id === filters.telegram_id &&
                                        r.memory_value === filters.memory_value
                                );
                                return Promise.resolve({ data: matches, error: null });
                            }
                        };
                        return builder;
                    },
                    insert(rows: MemoryRow[]) {
                        const created: MemoryRow = {
                            ...rows[0],
                            id: `mem-${store.length + 1}`
                        };
                        store.push(created);
                        return {
                            select() {
                                return {
                                    single() {
                                        return Promise.resolve({ data: created, error: null });
                                    }
                                };
                            }
                        };
                    }
                };
            }
        };

        const first = await saveMemory("5785296270", "Study Habit", "بذاكر أحسن بعد الفجر", "chat", fakeDb);
        const second = await saveMemory("5785296270", "Study Habit", "بذاكر أحسن بعد الفجر", "chat", fakeDb);

        assert.ok(first);
        assert.ok(second);
        assert.equal(first.id, second.id);
        assert.equal(store.length, 1);
    });

    it("getActiveMemories filters cron locks and fails safe to [] on timeout", async () => {
        const fakeRows: MemoryRow[] = [
            { id: "1", telegram_id: "5785296270", memory_type: "EVENING_WRAPUP_2026-12-06", memory_value: "SENT" },
            { id: "2", telegram_id: "5785296270", memory_type: "Study Habit", memory_value: "بذاكر الصبح" }
        ];
        const okDb: any = {
            from() {
                return {
                    select() {
                        return {
                            eq() {
                                return {
                                    order() {
                                        return {
                                            limit() {
                                                return Promise.resolve({ data: fakeRows, error: null });
                                            }
                                        };
                                    }
                                };
                            }
                        };
                    }
                };
            }
        };

        const active = await getActiveMemories("5785296270", 12, okDb);
        assert.equal(active.length, 1);
        assert.equal(active[0].id, "2");

        const slowDb: any = {
            from() {
                return {
                    select() {
                        return {
                            eq() {
                                return {
                                    order() {
                                        return {
                                            limit() {
                                                return new Promise(() => {});
                                            }
                                        };
                                    }
                                };
                            }
                        };
                    }
                };
            }
        };

        const timedOut = await getActiveMemories("5785296270", 12, slowDb, 40);
        assert.deepEqual(timedOut, []);
    });

    it("deleteMemoryById returns true when deleted and false when not found", async () => {
        const deletedIds = new Set(["mem-1"]);
        const fakeDb: any = {
            from() {
                return {
                    delete() {
                        const filters: Record<string, string> = {};
                        const builder: any = {
                            eq(col: string, val: string) {
                                filters[col] = val;
                                return builder;
                            },
                            select() {
                                const found =
                                    filters.telegram_id === "5785296270" &&
                                    deletedIds.has(filters.id);
                                return Promise.resolve({
                                    data: found ? [{ id: filters.id }] : [],
                                    error: null
                                });
                            }
                        };
                        return builder;
                    }
                };
            }
        };

        assert.equal(await deleteMemoryById("mem-1", "5785296270", fakeDb), true);
        assert.equal(await deleteMemoryById("missing", "5785296270", fakeDb), false);
    });
});

describe("Clinical Dental Quiz (src/commands/quiz.ts)", () => {
    it("parseQuizQuestionJson parses valid JSON wrapped in <think> tags and markdown fences", () => {
        const raw = `<think>Let's generate an endodontics MCQ.</think>
\`\`\`json
{
  "topic": "Endodontics",
  "question": "Which irrigant dissolves organic necrotic pulp tissue?",
  "options": ["EDTA 17%", "Saline", "Sodium Hypochlorite", "Chlorhexidine"],
  "correctIndex": 2,
  "explanation": "NaOCl dissolves organic pulp tissue and provides antimicrobial efficacy."
}
\`\`\``;

        const parsed: QuizQuestion = parseQuizQuestionJson(raw);
        assert.equal(parsed.topic, "Endodontics");
        assert.equal(parsed.options.length, 4);
        assert.equal(parsed.correctIndex, 2);
        assert.ok(parsed.explanation.includes("NaOCl"));
    });

    it("parseQuizQuestionJson rejects malformed JSON, wrong option count, and out-of-range correctIndex", () => {
        assert.throws(() => parseQuizQuestionJson("not valid json at all"));

        assert.throws(() =>
            parseQuizQuestionJson(
                JSON.stringify({
                    topic: "Operative",
                    question: "Which margin angle?",
                    options: ["45", "90", "135"],
                    correctIndex: 1,
                    explanation: "Too few options"
                })
            )
        );

        assert.throws(() =>
            parseQuizQuestionJson(
                JSON.stringify({
                    topic: "Operative",
                    question: "Which margin angle?",
                    options: ["A", "B", "C", "D"],
                    correctIndex: 4,
                    explanation: "Out of bounds index"
                })
            )
        );
    });

    it("buildQuizKeyboard creates 4 buttons with qans callback_data strictly <= 64 UTF-8 bytes", () => {
        const longArabicTopic =
            "طب الأسنان التحفظي والأوبرا وتحضير كلاس تو للأملجم والكومبوزيت مع دكتور ماركو 🦷✨🔥".repeat(3);

        const markup = buildQuizKeyboard(2, longArabicTopic);
        const flatButtons = markup.inline_keyboard.flat();

        assert.equal(flatButtons.length, 4);
        flatButtons.forEach((btn, idx) => {
            const byteLen = Buffer.byteLength(btn.callback_data, "utf8");
            assert.ok(
                byteLen <= 64,
                `callback_data "${btn.callback_data}" is ${byteLen} bytes (limit 64)`
            );
            const match = btn.callback_data.match(/^qans_([0-3])_([0-3])_(.+)$/);
            assert.ok(match, `Expected callback_data to match pattern, got: ${btn.callback_data}`);
            assert.equal(Number(match[1]), idx);
            assert.equal(Number(match[2]), 2);
        });
    });

    it("getFallbackDentalQuestion provides 6 distinct high-yield dental topics and respects topic hints", () => {
        const hints = [
            "أوبرا",
            "إندو",
            "باثو",
            "فارما",
            "فيكسد",
            "جراحة"
        ];
        const seenTopics = new Set<string>();

        for (const hint of hints) {
            const q = getFallbackDentalQuestion(hint);
            // Validate every fallback question against our own strict Zod parser
            const validated = parseQuizQuestionJson(JSON.stringify(q));
            seenTopics.add(validated.topic);
            assert.equal(validated.options.length, 4);
            assert.ok(validated.correctIndex >= 0 && validated.correctIndex <= 3);
        }

        assert.equal(seenTopics.size, 6, `Expected 6 distinct fallback topics, got: ${[...seenTopics].join(", ")}`);

        const randomQ = getFallbackDentalQuestion();
        assert.equal(randomQ.options.length, 4);
    });

    it("buildQuizKeyboard falls back to general on empty topic and rejects out-of-range correctIndex", () => {
        const markup = buildQuizKeyboard(0, "   ");
        const buttons = markup.inline_keyboard.flat();
        assert.equal(buttons[0].callback_data, "qans_0_0_general");
        assert.equal(buttons[3].callback_data, "qans_3_0_general");

        assert.throws(() => buildQuizKeyboard(-1, "endo"), RangeError);
        assert.throws(() => buildQuizKeyboard(4, "endo"), RangeError);
    });

    it("setupQuizCommands registers /quiz and callback handlers with admin gate and button clearing", async () => {
        const commands = new Map<string, (ctx: any) => Promise<void>>();
        const callbacks: Array<{ pattern: RegExp; handler: (ctx: any) => Promise<void> }> = [];

        const fakeBot = {
            command(name: string, handler: (ctx: any) => Promise<void>) {
                commands.set(name, handler);
            },
            callbackQuery(pattern: RegExp, handler: (ctx: any) => Promise<void>) {
                callbacks.push({ pattern, handler });
            }
        } as unknown as Bot;

        setupQuizCommands(fakeBot);
        assert.ok(commands.has("quiz"));
        assert.equal(callbacks.length, 2);

        const qansEntry = callbacks.find((c) => c.pattern.test("qans_0_2_endo"));
        assert.ok(qansEntry);

        // Unauthorized user should be blocked and buttons should NOT be cleared
        let unauthCleared = false;
        let unauthAlert = "";
        await qansEntry.handler({
            from: { id: 999999999 },
            match: "qans_0_2_endo".match(qansEntry.pattern),
            callbackQuery: { message: { chat: { id: 1 }, message_id: 101 } },
            async editMessageReplyMarkup() {
                unauthCleared = true;
            },
            async answerCallbackQuery(opts: any) {
                unauthAlert = opts?.text || "";
            },
            async reply() {}
        });
        assert.equal(unauthCleared, false);
        assert.ok(unauthAlert.length > 0);

        // Admin answering wrong option clears buttons and gets quiz_next_ button <= 64 bytes
        let clearedMarkup: any = null;
        let replyText = "";
        let replyMarkup: any = null;
        await qansEntry.handler({
            from: { id: 5785296270 },
            match: "qans_0_2_endo".match(qansEntry.pattern),
            callbackQuery: { message: { chat: { id: 1 }, message_id: 202 } },
            async editMessageReplyMarkup(payload: any) {
                clearedMarkup = payload?.reply_markup;
            },
            async answerCallbackQuery() {},
            async reply(text: string, opts: any) {
                replyText = text;
                replyMarkup = opts?.reply_markup;
            }
        });
        assert.deepEqual(clearedMarkup, { inline_keyboard: [] });
        assert.ok(replyText.includes("C"));
        const nextBtn = replyMarkup?.inline_keyboard?.[0]?.[0];
        assert.ok(nextBtn);
        assert.equal(nextBtn.callback_data, "quiz_next_endo");
        assert.ok(Buffer.byteLength(nextBtn.callback_data, "utf8") <= 64);
    });
});
