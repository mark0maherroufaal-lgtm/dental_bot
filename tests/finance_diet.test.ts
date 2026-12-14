import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { Bot } from "grammy";

import {
    BudgetRow,
    RecurringCommitmentRow,
    BudgetOverview,
    BudgetThresholdAlert,
    calculateSafeDailySpend,
    isFoodOrDrinkExpense,
    parseEgyptianBudgetIntent,
    setMonthlyBudget,
    getBudgetOverview,
    evaluateBudgetAlertAfterExpense,
    addRecurringCommitment,
    listRecurringCommitments,
    markCommitmentPaid
} from "../src/db/finance";

import { setupFinanceCommands } from "../src/commands/finance";

import {
    DietGoalMode,
    DietProfile,
    DietLogRow,
    MealMacroEstimate,
    TodayDietSummary,
    EGYPTIAN_FOOD_MACROS,
    estimateEgyptianMealMacrosLocal,
    estimateMealMacrosWithFallback,
    parseEgyptianDietIntent,
    getOrCreateDietProfile,
    updateDietTargets,
    logMealEntry,
    logWaterIntake,
    deleteDietLogById,
    getTodayDietSummary
} from "../src/db/diet";

import { setupDietCommands } from "../src/commands/diet";

// ============================================================================
// Lightweight In-Memory Supabase Mock for 100% Offline Deterministic DB Tests
// ============================================================================

interface InMemoryTables {
    finance_budgets: any[];
    recurring_commitments: any[];
    expenses: any[];
    diet_profiles: any[];
    diet_logs: any[];
}

function createFakeSupabase(initial?: Partial<InMemoryTables>) {
    let idSeq = 1;
    const tables: InMemoryTables = {
        finance_budgets: [...(initial?.finance_budgets || [])],
        recurring_commitments: [...(initial?.recurring_commitments || [])],
        expenses: [...(initial?.expenses || [])],
        diet_profiles: [...(initial?.diet_profiles || [])],
        diet_logs: [...(initial?.diet_logs || [])]
    };

    function matchesFilters(
        row: any,
        eqFilters: Array<[string, any]>,
        gteFilters: Array<[string, any]>,
        lteFilters: Array<[string, any]>
    ): boolean {
        for (const [col, val] of eqFilters) {
            if (String(row[col]) !== String(val)) return false;
        }
        for (const [col, val] of gteFilters) {
            if (row[col] !== undefined && row[col] !== null && String(row[col]) < String(val)) {
                return false;
            }
        }
        for (const [col, val] of lteFilters) {
            if (row[col] !== undefined && row[col] !== null && String(row[col]) > String(val)) {
                return false;
            }
        }
        return true;
    }

    return {
        tables,
        from(tableName: keyof InMemoryTables) {
            const store = tables[tableName];
            if (!store) {
                throw new Error(`Unexpected table ${String(tableName)}`);
            }

            return {
                select(_cols = "*") {
                    const eqFilters: Array<[string, any]> = [];
                    const gteFilters: Array<[string, any]> = [];
                    const lteFilters: Array<[string, any]> = [];
                    let limitCount: number | null = null;

                    const execute = () => {
                        let rows = store.filter((r) =>
                            matchesFilters(r, eqFilters, gteFilters, lteFilters)
                        );
                        if (limitCount !== null) {
                            rows = rows.slice(0, limitCount);
                        }
                        return { data: rows.map((r) => ({ ...r })), error: null };
                    };

                    const builder: any = {
                        eq(col: string, val: any) {
                            eqFilters.push([col, val]);
                            return builder;
                        },
                        gte(col: string, val: any) {
                            gteFilters.push([col, val]);
                            return builder;
                        },
                        lte(col: string, val: any) {
                            lteFilters.push([col, val]);
                            return builder;
                        },
                        order(_col: string, _opts?: any) {
                            return builder;
                        },
                        limit(n: number) {
                            limitCount = n;
                            return builder;
                        },
                        maybeSingle() {
                            const { data } = execute();
                            return Promise.resolve({ data: data[0] ?? null, error: null });
                        },
                        single() {
                            const { data } = execute();
                            if (!data[0]) {
                                return Promise.resolve({
                                    data: null,
                                    error: { code: "PGRST116", message: "No rows" }
                                });
                            }
                            return Promise.resolve({ data: data[0], error: null });
                        },
                        then(onFulfilled: any, onRejected: any) {
                            return Promise.resolve(execute()).then(onFulfilled, onRejected);
                        }
                    };
                    return builder;
                },

                insert(rows: any[]) {
                    const inserted = rows.map((r) => {
                        const created = {
                            id: r.id || `${String(tableName)}-id-${idSeq++}`,
                            created_at: r.created_at || new Date().toISOString(),
                            ...r
                        };
                        store.push(created);
                        return { ...created };
                    });

                    return {
                        select(_cols = "*") {
                            return {
                                single() {
                                    return Promise.resolve({ data: inserted[0], error: null });
                                },
                                maybeSingle() {
                                    return Promise.resolve({ data: inserted[0] ?? null, error: null });
                                },
                                then(onFulfilled: any, onRejected: any) {
                                    return Promise.resolve({ data: inserted, error: null }).then(
                                        onFulfilled,
                                        onRejected
                                    );
                                }
                            };
                        },
                        then(onFulfilled: any, onRejected: any) {
                            return Promise.resolve({ data: inserted, error: null }).then(
                                onFulfilled,
                                onRejected
                            );
                        }
                    };
                },

                upsert(payload: any | any[], opts?: { onConflict?: string }) {
                    const items = Array.isArray(payload) ? payload : [payload];
                    const conflictCols = (opts?.onConflict || "id")
                        .split(",")
                        .map((c) => c.trim())
                        .filter(Boolean);

                    const upserted = items.map((item) => {
                        const existingIdx = store.findIndex((row) =>
                            conflictCols.every((col) => String(row[col]) === String(item[col]))
                        );
                        if (existingIdx >= 0) {
                            store[existingIdx] = { ...store[existingIdx], ...item };
                            return { ...store[existingIdx] };
                        }
                        const created = {
                            id:
                                tableName === "diet_profiles"
                                    ? undefined
                                    : item.id || `${String(tableName)}-id-${idSeq++}`,
                            created_at: item.created_at || new Date().toISOString(),
                            ...item
                        };
                        store.push(created);
                        return { ...created };
                    });

                    return {
                        select(_cols = "*") {
                            return {
                                single() {
                                    return Promise.resolve({ data: upserted[0], error: null });
                                },
                                maybeSingle() {
                                    return Promise.resolve({ data: upserted[0] ?? null, error: null });
                                },
                                then(onFulfilled: any, onRejected: any) {
                                    return Promise.resolve({ data: upserted, error: null }).then(
                                        onFulfilled,
                                        onRejected
                                    );
                                }
                            };
                        },
                        then(onFulfilled: any, onRejected: any) {
                            return Promise.resolve({ data: upserted, error: null }).then(
                                onFulfilled,
                                onRejected
                            );
                        }
                    };
                },

                update(patch: any) {
                    const eqFilters: Array<[string, any]> = [];
                    const applyUpdate = () => {
                        const updated: any[] = [];
                        for (let i = 0; i < store.length; i++) {
                            if (matchesFilters(store[i], eqFilters, [], [])) {
                                store[i] = { ...store[i], ...patch };
                                updated.push({ ...store[i] });
                            }
                        }
                        return { data: updated, error: null };
                    };

                    const builder: any = {
                        eq(col: string, val: any) {
                            eqFilters.push([col, val]);
                            return builder;
                        },
                        select(_cols = "*") {
                            const res = applyUpdate();
                            return {
                                single() {
                                    return Promise.resolve({
                                        data: res.data[0] ?? null,
                                        error: res.data[0] ? null : { message: "Not found" }
                                    });
                                },
                                maybeSingle() {
                                    return Promise.resolve({ data: res.data[0] ?? null, error: null });
                                },
                                then(onFulfilled: any, onRejected: any) {
                                    return Promise.resolve(res).then(onFulfilled, onRejected);
                                }
                            };
                        },
                        then(onFulfilled: any, onRejected: any) {
                            return Promise.resolve(applyUpdate()).then(onFulfilled, onRejected);
                        }
                    };
                    return builder;
                },

                delete() {
                    const eqFilters: Array<[string, any]> = [];
                    const applyDelete = () => {
                        const removed: any[] = [];
                        for (let i = store.length - 1; i >= 0; i--) {
                            if (matchesFilters(store[i], eqFilters, [], [])) {
                                removed.push(store[i]);
                                store.splice(i, 1);
                            }
                        }
                        return { data: removed, error: null };
                    };

                    const builder: any = {
                        eq(col: string, val: any) {
                            eqFilters.push([col, val]);
                            return builder;
                        },
                        select(_cols = "*") {
                            return Promise.resolve(applyDelete());
                        },
                        then(onFulfilled: any, onRejected: any) {
                            return Promise.resolve(applyDelete()).then(onFulfilled, onRejected);
                        }
                    };
                    return builder;
                }
            };
        }
    };
}

// ============================================================================
// 1. Migration SQL Schema Tests
// ============================================================================

describe("Life OS v7 SQL Schema (migration_v7_life_os.sql)", () => {
    it("defines idempotent DDL for budgets, commitments, diet, and group collector", () => {
        const sqlPath = path.resolve(__dirname, "../../migration_v7_life_os.sql");
        const fallbackPath = path.resolve(process.cwd(), "migration_v7_life_os.sql");
        const resolved = fs.existsSync(fallbackPath) ? fallbackPath : sqlPath;

        assert.equal(fs.existsSync(resolved), true, "migration_v7_life_os.sql must exist");
        const sql = fs.readFileSync(resolved, "utf8");

        assert.match(sql, /CREATE TABLE IF NOT EXISTS finance_budgets/i);
        assert.match(sql, /CREATE TABLE IF NOT EXISTS recurring_commitments/i);
        assert.match(sql, /CREATE TABLE IF NOT EXISTS diet_profiles/i);
        assert.match(sql, /CREATE TABLE IF NOT EXISTS diet_logs/i);
        assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_diet_logs_user_date/i);
        assert.match(sql, /CREATE TABLE IF NOT EXISTS collected_group_events/i);
    });
});

// ============================================================================
// 2. Smart CFO Engine Tests (src/db/finance.ts)
// ============================================================================

describe("Smart CFO Pure Math & Parsers (src/db/finance.ts)", () => {
    it("calculateSafeDailySpend computes accurate mid-month allowance inclusive of today", () => {
        // December has 31 days; on Dec 12 -> 31 - 12 + 1 = 20 days left
        const res = calculateSafeDailySpend({
            monthlyLimit: 4000,
            spentSoFar: 1000,
            unpaidCommitmentsTotal: 600,
            todayDateStr: "2026-12-12"
        });

        assert.equal(res.daysLeftInMonth, 20);
        assert.equal(res.remainingBudget, 3000);
        assert.equal(res.uncommittedRemaining, 2400);
        assert.equal(res.safeDailySpend, 120); // 2400 / 20
        assert.equal(res.usedPercentage, 25);
    });

    it("calculateSafeDailySpend handles end-of-month (1 day left), unpaid bills exceeding remaining, and overspent budgets", () => {
        // Last day of Feb 2026 (28 days): 28 - 28 + 1 = 1 day left
        const lastDay = calculateSafeDailySpend({
            monthlyLimit: 3000,
            spentSoFar: 2500,
            unpaidCommitmentsTotal: 150,
            todayDateStr: "2026-02-28"
        });
        assert.equal(lastDay.daysLeftInMonth, 1);
        assert.equal(lastDay.remainingBudget, 500);
        assert.equal(lastDay.uncommittedRemaining, 350);
        assert.equal(lastDay.safeDailySpend, 350);

        // Unpaid bills exceed remaining budget -> uncommittedRemaining clamps to 0
        const heavyBills = calculateSafeDailySpend({
            monthlyLimit: 3000,
            spentSoFar: 2500,
            unpaidCommitmentsTotal: 800,
            todayDateStr: "2026-06-16"
        });
        assert.equal(heavyBills.remainingBudget, 500);
        assert.equal(heavyBills.uncommittedRemaining, 0);
        assert.equal(heavyBills.safeDailySpend, 0);

        // Overspent budget -> remainingBudget negative, safeDailySpend = 0, usedPercentage > 100
        const overspent = calculateSafeDailySpend({
            monthlyLimit: 2000,
            spentSoFar: 2400,
            unpaidCommitmentsTotal: 0,
            todayDateStr: "2026-12-20"
        });
        assert.equal(overspent.remainingBudget, -400);
        assert.equal(overspent.uncommittedRemaining, 0);
        assert.equal(overspent.safeDailySpend, 0);
        assert.equal(overspent.usedPercentage, 120);
    });

    it("isFoodOrDrinkExpense detects Egyptian food/cafe items and rejects dental supplies", () => {
        assert.equal(
            isFoodOrDrinkExpense({ category: "أكل", description: "ساندوتش شاورما فراخ" }),
            true
        );
        assert.equal(
            isFoodOrDrinkExpense({ category: "عام", description: "كشري التحرير" }),
            true
        );
        assert.equal(
            isFoodOrDrinkExpense({ category: "كافيه", description: "قهوة وعصير" }),
            true
        );
        assert.equal(
            isFoodOrDrinkExpense({ category: "شخصي", merchant: "KFC", description: "وجبة غدا" }),
            true
        );

        // Dental tools & materials MUST return false!
        assert.equal(
            isFoodOrDrinkExpense({ category: "🦷 أدوات أسنان", description: "بيرات وألجينات" }),
            false
        );
        assert.equal(
            isFoodOrDrinkExpense({ category: "عام", description: "فايلات إندو ورابر دام وبنج" }),
            false
        );
        assert.equal(
            isFoodOrDrinkExpense({ category: "شخصي", description: "جلافز وماسك للعيادة" }),
            false
        );
        assert.equal(
            isFoodOrDrinkExpense({ category: "مواصلات", description: "أوبر للكلية" }),
            false
        );
    });

    it("parseEgyptianBudgetIntent parses Arabic digits, dental category budget, recurring bills, and show queries", () => {
        const total1 = parseEgyptianBudgetIntent("ميزانيتي ٤٠٠٠");
        assert.deepEqual(total1, {
            kind: "SET_BUDGET",
            category: "TOTAL",
            monthlyLimit: 4000
        });

        const total2 = parseEgyptianBudgetIntent("ميزانية الشهر 5000 جنيه");
        assert.deepEqual(total2, {
            kind: "SET_BUDGET",
            category: "TOTAL",
            monthlyLimit: 5000
        });

        const dental = parseEgyptianBudgetIntent("ميزانية أدوات الأسنان ١٥٠٠");
        assert.deepEqual(dental, {
            kind: "SET_BUDGET",
            category: "🦷 أدوات أسنان",
            monthlyLimit: 1500
        });

        const food = parseEgyptianBudgetIntent("ميزانية الأكل 2000");
        assert.deepEqual(food, {
            kind: "SET_BUDGET",
            category: "أكل",
            monthlyLimit: 2000
        });

        const bill1 = parseEgyptianBudgetIntent("التزام شهري نت ٣٥٠ يوم ٥");
        assert.ok(bill1 && bill1.kind === "ADD_BILL");
        assert.ok(bill1.title.includes("نت"));
        assert.equal(bill1.amount, 350);
        assert.equal(bill1.dueDay, 5);

        const bill2 = parseEgyptianBudgetIntent("اشتراك جيم 600 يوم 1");
        assert.ok(bill2 && bill2.kind === "ADD_BILL");
        assert.ok(bill2.title.includes("جيم"));
        assert.equal(bill2.amount, 600);
        assert.equal(bill2.dueDay, 1);

        assert.deepEqual(parseEgyptianBudgetIntent("الميزانية"), { kind: "SHOW_BUDGET" });
        assert.deepEqual(parseEgyptianBudgetIntent("المتاح كام النهارده"), { kind: "SHOW_BUDGET" });
        assert.deepEqual(parseEgyptianBudgetIntent("اصرف كام النهارده"), { kind: "SHOW_BUDGET" });

        // Should NOT hijack regular expense or memory commands
        assert.equal(parseEgyptianBudgetIntent("صرفت 50 جنيه شاورما"), null);
        assert.equal(
            parseEgyptianBudgetIntent("خلي في بالك ميزانية مصاريف الشهر 3000 جنيه"),
            null
        );
    });
});

describe("Smart CFO Database Operations & Once-Per-Month Threshold Alerts", () => {
    const USER_ID = "5785296270";

    it("evaluateBudgetAlertAfterExpense fires 80% warning once per month and 100% critical alert once per month without duplicate spam", async () => {
        const db = createFakeSupabase();

        const savedBudget: BudgetRow | null = await setMonthlyBudget(USER_ID, 1000, "TOTAL", db);
        assert.ok(savedBudget);
        assert.equal(savedBudget.monthly_limit, 1000);

        // 1) Spend 500 EGP (50%) -> no alert
        db.tables.expenses.push({
            id: "exp-1",
            telegram_id: USER_ID,
            amount: 500,
            category: "أكل",
            created_at: new Date().toISOString()
        });
        const alert50 = await evaluateBudgetAlertAfterExpense(
            USER_ID,
            { amount: 500, category: "أكل" },
            db
        );
        assert.equal(alert50, null);

        // 2) Spend 350 EGP -> cumulative 850 EGP (85% >= 80%) -> fires 80% warning!
        db.tables.expenses.push({
            id: "exp-2",
            telegram_id: USER_ID,
            amount: 350,
            category: "مواصلات",
            created_at: new Date().toISOString()
        });
        const alert85: BudgetThresholdAlert | null = await evaluateBudgetAlertAfterExpense(
            USER_ID,
            { amount: 350, category: "مواصلات" },
            db
        );
        assert.ok(alert85);
        assert.ok(String(alert85).includes("⚠️ تنبيه الميزانية: وصلت 85%"));

        // 3) Spend 50 EGP -> cumulative 900 EGP (90%) -> already alerted 80% this month -> NO SPAM!
        db.tables.expenses.push({
            id: "exp-3",
            telegram_id: USER_ID,
            amount: 50,
            category: "كافيه",
            created_at: new Date().toISOString()
        });
        const alert90 = await evaluateBudgetAlertAfterExpense(
            USER_ID,
            { amount: 50, category: "كافيه" },
            db
        );
        assert.equal(alert90, null);

        // 4) Spend 150 EGP -> cumulative 1050 EGP (105% >= 100%) -> fires 100% critical alert!
        db.tables.expenses.push({
            id: "exp-4",
            telegram_id: USER_ID,
            amount: 150,
            category: "أكل",
            created_at: new Date().toISOString()
        });
        const alert105 = await evaluateBudgetAlertAfterExpense(
            USER_ID,
            { amount: 150, category: "أكل" },
            db
        );
        assert.ok(alert105);
        assert.ok(String(alert105).includes("🚨 تنبيه الميزانية: تجاوزت سقف"));

        // 5) Spend 40 EGP -> cumulative 1090 EGP -> 100% already sent this month -> NO SPAM!
        db.tables.expenses.push({
            id: "exp-5",
            telegram_id: USER_ID,
            amount: 40,
            category: "أكل",
            created_at: new Date().toISOString()
        });
        const alert109 = await evaluateBudgetAlertAfterExpense(
            USER_ID,
            { amount: 40, category: "أكل" },
            db
        );
        assert.equal(alert109, null);
    });

    it("manages recurring commitments, computes overview with unpaid bills, and logs an expense on markCommitmentPaid", async () => {
        const db = createFakeSupabase();
        await setMonthlyBudget(USER_ID, 5000, "TOTAL", db);
        await setMonthlyBudget(USER_ID, 1500, "🦷 أدوات أسنان", db);

        const netBill: RecurringCommitmentRow | null = await addRecurringCommitment(
            USER_ID,
            { title: "نت البيت", amount: 400, category: "شخصي", dueDay: 5 },
            db
        );
        assert.ok(netBill && netBill.id);

        const bills = await listRecurringCommitments(USER_ID, db);
        assert.equal(bills.length, 1);
        assert.equal(bills[0].title, "نت البيت");

        const overviewBefore: BudgetOverview = await getBudgetOverview(USER_ID, db);
        assert.equal(overviewBefore.totalLimit, 5000);
        assert.equal(overviewBefore.unpaidCommitmentsTotal, 400);
        assert.equal(overviewBefore.uncommittedRemaining, 4600);

        const paidRes = await markCommitmentPaid(netBill.id!, USER_ID, db);
        assert.ok(paidRes.commitment);
        assert.ok(paidRes.commitment.last_paid_month);
        assert.ok(paidRes.loggedExpenseId);
        assert.equal(db.tables.expenses.length, 1);
        assert.equal(db.tables.expenses[0].amount, 400);

        const overviewAfter = await getBudgetOverview(USER_ID, db);
        assert.equal(overviewAfter.unpaidCommitmentsTotal, 0);
        assert.equal(overviewAfter.totalSpent, 400);
        assert.equal(overviewAfter.remainingBudget, 4600);
    });
});

// ============================================================================
// 3. Flexible Nutrition & Diet Coach Tests (src/db/diet.ts)
// ============================================================================

describe("Flexible Diet Coach & 45+ Item Egyptian Food Dictionary (src/db/diet.ts)", () => {
    it("ships a 45+ item Egyptian Food Macros Dictionary", () => {
        assert.ok(
            Array.isArray(EGYPTIAN_FOOD_MACROS) && EGYPTIAN_FOOD_MACROS.length >= 45,
            `Expected >= 45 items in EGYPTIAN_FOOD_MACROS, got ${EGYPTIAN_FOOD_MACROS?.length}`
        );
    });

    it("estimateEgyptianMealMacrosLocal accurately calculates 'فطرت ٣ بيضات ورغيف بلدي وجبنة قريش' with 0 AI tokens", () => {
        const res: MealMacroEstimate | null = estimateEgyptianMealMacrosLocal(
            "فطرت ٣ بيضات ورغيف بلدي وجبنة قريش"
        );
        assert.ok(res, "Expected local dictionary match");
        assert.equal(res.matchedItems.length, 3);
        // 3 eggs (~225 kcal, ~19.5g P) + 1 baladi loaf (~250 kcal, ~8g P) + quraish cheese (~100 kcal, ~17g P)
        assert.ok(res.calories >= 500 && res.calories <= 680, `Unexpected kcal: ${res.calories}`);
        assert.ok(res.proteinG >= 38 && res.proteinG <= 52, `Unexpected protein: ${res.proteinG}`);
        assert.ok(res.carbsG >= 45 && res.carbsG <= 65, `Unexpected carbs: ${res.carbsG}`);
    });

    it("estimateEgyptianMealMacrosLocal handles duals & multi-dish 'اتغديت صدرين فراخ مشوية ورز وسلطة' and gram scaling", () => {
        const lunch = estimateEgyptianMealMacrosLocal("اتغديت صدرين فراخ مشوية ورز وسلطة");
        assert.ok(lunch, "Expected local dictionary match for lunch");
        assert.equal(lunch.matchedItems.length, 3);
        // 2 chicken breasts (~85-95g protein) + rice + salad
        assert.ok(lunch.proteinG >= 80, `Expected >= 80g protein for 2 breasts + rice, got ${lunch.proteinG}`);
        assert.ok(lunch.calories >= 650 && lunch.calories <= 900, `Unexpected kcal: ${lunch.calories}`);

        // Gram scaling: 300g grilled chicken breast should have ~2x protein of 150g
        const g150 = estimateEgyptianMealMacrosLocal("150 جرام فراخ مشوية");
        const g300 = estimateEgyptianMealMacrosLocal("300 جرام فراخ مشوية");
        assert.ok(g150 && g300);
        assert.equal(Math.round(g300.proteinG), Math.round(g150.proteinG * 2));
    });

    it("estimateEgyptianMealMacrosLocal returns null for unknown foreign dishes so AI fallback can take over", async () => {
        const unknown = estimateEgyptianMealMacrosLocal("أكلت رامن ياباني بالميسو والنوري");
        assert.equal(unknown, null);

        // Offline AI fallback still resolves safely without throwing when API keys are absent
        const fallback = await estimateMealMacrosWithFallback("أكلت رامن ياباني بالميسو والنوري");
        assert.ok(fallback.calories > 0);
        assert.ok(fallback.proteinG > 0);
    });

    it("parseEgyptianDietIntent detects water in liters/ml/cups, meal triggers, target updates, and show diet", () => {
        assert.deepEqual(parseEgyptianDietIntent("شربت نص لتر ميه"), {
            kind: "LOG_WATER",
            waterMl: 500
        });
        assert.deepEqual(parseEgyptianDietIntent("شربت ٥٠٠ مل ميه"), {
            kind: "LOG_WATER",
            waterMl: 500
        });
        assert.deepEqual(parseEgyptianDietIntent("شربت كوبايتين ميه"), {
            kind: "LOG_WATER",
            waterMl: 500
        });
        assert.deepEqual(parseEgyptianDietIntent("شربت ٣ كوبايات مياه"), {
            kind: "LOG_WATER",
            waterMl: 750
        });

        const mealIntent = parseEgyptianDietIntent("فطرت بيضتين ونص رغيف بلدي");
        assert.ok(mealIntent && mealIntent.kind === "LOG_MEAL");
        assert.ok(mealIntent.mealText.includes("بيضتين"));

        const customTargets = parseEgyptianDietIntent("هدفي الغذائي ٢٠٠٠ سعر و ١٥٠ بروتين");
        assert.ok(customTargets && customTargets.kind === "SET_TARGETS");
        assert.equal(customTargets.calories, 2000);
        assert.equal(customTargets.proteinG, 150);

        const cutMode = parseEgyptianDietIntent("نظام تنشيف");
        assert.deepEqual(cutMode, { kind: "SET_TARGETS", goalMode: "cut" });

        const bulkMode = parseEgyptianDietIntent("نظام تضخيم");
        assert.deepEqual(bulkMode, { kind: "SET_TARGETS", goalMode: "bulk" });

        assert.deepEqual(parseEgyptianDietIntent("سعراتي النهارده"), { kind: "SHOW_DIET" });
        assert.deepEqual(parseEgyptianDietIntent("فاضلي كام بروتين"), { kind: "SHOW_DIET" });
        assert.equal(parseEgyptianDietIntent("فكرني أذاكر أوبرا الساعة 8"), null);
    });

    it("manages diet profile presets (cut/bulk/maintain), logs meals & water, deletes logs, and summarizes today", async () => {
        const USER_ID = "5785296270";
        const db = createFakeSupabase();

        const defaultProfile: DietProfile = await getOrCreateDietProfile(USER_ID, db);
        assert.equal(defaultProfile.goal_mode, "flexible");

        const cutProfile = await updateDietTargets(USER_ID, { goalMode: "cut" as DietGoalMode }, db);
        assert.equal(cutProfile.goal_mode, "cut");
        assert.equal(cutProfile.daily_calories_target, 1900);
        assert.equal(cutProfile.daily_protein_g_target, 150);
        assert.equal(cutProfile.daily_water_ml_target, 3500);

        const bulkProfile = await updateDietTargets(USER_ID, { goalMode: "bulk" }, db);
        assert.equal(bulkProfile.daily_calories_target, 2800);
        assert.equal(bulkProfile.daily_protein_g_target, 160);

        const maintainProfile = await updateDietTargets(USER_ID, { goalMode: "maintain" }, db);
        assert.equal(maintainProfile.daily_calories_target, 2300);
        assert.equal(maintainProfile.daily_protein_g_target, 135);
        assert.equal(maintainProfile.daily_water_ml_target, 3000);

        const mealRow: DietLogRow | null = await logMealEntry(
            USER_ID,
            { mealTitle: "فطار بيض وجبنة قريش", calories: 450, proteinG: 36, carbsG: 25, fatG: 16 },
            db
        );
        assert.ok(mealRow && mealRow.id);

        const waterRow = await logWaterIntake(USER_ID, 500, undefined, db);
        assert.ok(waterRow && waterRow.id);

        const summary: TodayDietSummary = await getTodayDietSummary(USER_ID, db);
        assert.equal(summary.consumedCalories, 450);
        assert.equal(summary.consumedProteinG, 36);
        assert.equal(summary.consumedWaterMl, 500);
        assert.equal(summary.remainingCalories, 2300 - 450);
        assert.equal(summary.remainingProteinG, 135 - 36);
        assert.equal(summary.remainingWaterMl, 3000 - 500);

        const deleted = await deleteDietLogById(mealRow.id!, USER_ID, db);
        assert.equal(deleted, true);

        const afterDelete = await getTodayDietSummary(USER_ID, db);
        assert.equal(afterDelete.consumedCalories, 0);
        assert.equal(afterDelete.consumedWaterMl, 500);
    });
});

// ============================================================================
// 4. Telegram Commands & Callbacks Wiring Tests (finance.ts & diet.ts)
// ============================================================================

describe("Telegram Commands Registration (src/commands/finance.ts & src/commands/diet.ts)", () => {
    it("setupFinanceCommands and setupDietCommands register /budget, /bills, /diet, and all required callback patterns", () => {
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

        setupFinanceCommands(fakeBot);
        setupDietCommands(fakeBot);

        assert.equal(commands.has("budget"), true);
        assert.equal(commands.has("bills"), true);
        assert.equal(commands.has("diet"), true);

        assert.equal(
            callbacks.some((c) => c.pattern.test("paybill_abc-123")),
            true,
            "Expected paybill_ callback handler"
        );
        assert.equal(
            callbacks.some((c) => c.pattern.test("water_250") && c.pattern.test("water_500")),
            true,
            "Expected water_ callback handler"
        );
        assert.equal(
            callbacks.some(
                (c) =>
                    c.pattern.test("dietmode_cut") &&
                    c.pattern.test("dietmode_bulk") &&
                    c.pattern.test("dietmode_maintain")
            ),
            true,
            "Expected dietmode_ callback handler"
        );
        assert.equal(
            callbacks.some((c) => c.pattern.test("deldiet_log-1")),
            true,
            "Expected deldiet_ callback handler"
        );
        assert.equal(
            callbacks.some((c) => c.pattern.test("expdiet_exp-1")),
            true,
            "Expected expdiet_ expense->diet bridge callback handler"
        );
    });
});
