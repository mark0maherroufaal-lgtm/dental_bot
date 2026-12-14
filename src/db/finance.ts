// src/db/finance.ts
// Smart CFO Financial Engine: Monthly Budgets, Safe Daily Spend, Recurring Commitments & Once-Per-Month Alerts
// Zero-env / zero-network safe when an optional Supabase-compatible `client` is injected.

import { getCurrentDateStr, cairoDateTimeToUtcIso } from "../core/timezone";

export interface FinanceDbClient {
    from(table: string): any;
}

export interface BudgetRow {
    id?: string;
    telegram_id: string;
    category: string; // 'TOTAL' or specific category e.g. '🦷 أدوات أسنان', 'أكل'
    monthly_limit: number;
    alert_80_sent_month?: string | null;
    alert_100_sent_month?: string | null;
    created_at?: string;
    updated_at?: string;
}

export interface RecurringCommitmentRow {
    id?: string;
    telegram_id: string;
    title: string;
    amount: number;
    category: string;
    due_day: number;
    is_active: boolean;
    last_paid_month?: string | null;
    created_at?: string;
    updated_at?: string;
}

export interface SafeDailySpendInput {
    monthlyLimit: number;
    spentSoFar: number;
    unpaidCommitmentsTotal?: number;
    todayDateStr?: string;
}

export interface SafeDailySpendResult {
    daysInMonth: number;
    daysLeftInMonth: number;
    remainingBudget: number;
    uncommittedRemaining: number;
    safeDailySpend: number;
    usedPercentage: number;
}

export interface CategoryBudgetStatus {
    category: string;
    monthlyLimit: number;
    spent: number;
    remaining: number;
    usedPercentage: number;
}

export interface BudgetOverview {
    monthKey: string;
    totalLimit: number;
    totalSpent: number;
    remainingBudget: number;
    unpaidCommitmentsTotal: number;
    uncommittedRemaining: number;
    daysLeftInMonth: number;
    safeDailySpend: number;
    usedPercentage: number;
    dentalSpent: number;
    personalSpent: number;
    budgets: BudgetRow[];
    categoryStatuses: CategoryBudgetStatus[];
    commitments: RecurringCommitmentRow[];
    unpaidCommitments: RecurringCommitmentRow[];
}

export type BudgetThresholdAlert = string;

export type EgyptianBudgetIntent =
    | { kind: "SET_BUDGET"; category: string; monthlyLimit: number }
    | { kind: "ADD_BILL"; title: string; amount: number; dueDay: number; category: string }
    | { kind: "SHOW_BUDGET" };

const DENTAL_EXPENSE_REGEX =
    /(?:dental|أدوات\s*أسنان|ادوات\s*اسنان|خامات|عيادة|عياده|معمل|بيرات|burs?|كونترا|contra|ألجينات|الجينات|alginate|أكليريك|اكريليك|أكريل|acrylic|أمالجم|امالجم|amalgam|كومبوزيت|composite|\bendo\b|فايلات|\bfiles\b|رابر\s*دام|rubber\s*dam|كاربولات|\bstone\b|\bwax\b|بالطو|جلافز|(?:^|[\s،,.+\-()\/]|و)(?:إندو|اندو|بير|بنج|جبس|شمع|كاست|ماسك|العيادة|العياده)(?=$|[\s،,.+\-()\/]))/iu;

const FOOD_OR_DRINK_CATEGORY_REGEX =
    /(?:^|\s)(?:أكل|اكل|طعام|كافيه|مشروبات|مطعم|مطاعم|فطار|غدا|غداء|عشا|عشاء|سناك|food|drink|drinks|cafe|coffee|restaurant|meal)(?:\s|$)/iu;

const FOOD_OR_DRINK_KEYWORDS_REGEX =
    /(?:فطار|غدا|غداء|عشا|عشاء|وجبة|وجبه|ساندوتش|سندوتش|شاورما|كشري|كشرى|فول|طعمية|طعميه|فلافل|فراخ|دجاج|لحمة|لحمه|كفتة|كفته|حواوشي|كبدة|كبده|سجق|برجر|بيتزا|مكرونة|مكرونه|رز|أرز|ارز|سمك|تونة|تونه|بيض|جبنة|جبنه|زبادي|لبن|حليب|شاي|قهوة|قهوه|نسكافيه|لاتيه|اسبريسو|كابتشينو|عصير|كافيه|مطعم|أكل|اكل|بسكوت|شيكولاتة|شوكولاتة|شيبسي|كريب|فطير|فطيرة|بطاطس|سلطة|سلطه|شوربة|شوربه|محشي|ملوخية|بانيه|ستربس|سوشي|ميه|مياه|بيبسي|كولا|سبرايت|سفن|kfc|mcdonald|mac|hardees|pizza|burger|starbucks|costa|cilantro|bazooka|buffalo|talabat|elmenus|zooba|breadfast|cafe|coffee|juice|shawarma|koshary|falafel|chicken|meal|lunch|breakfast|dinner|snack)/iu;

const MEMORY_GUARD_REGEX =
    /(?:^|[\s،,.\-!])(?:افتكر\s+(?:إن|ان|إني|اني)|افتكرلي|احفظ\s+عندك|خلي\s+في\s+بالك|سجل\s+معلومة|تذكر\s+(?:إن|ان|إني|اني))/u;

function getDefaultClient(): FinanceDbClient {
    // Lazy require avoids loading Supabase env vars during offline unit tests.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("../supabase") as { supabase: FinanceDbClient };
    return mod.supabase;
}

function round2(n: number): number {
    return Math.round(n * 100) / 100;
}

export function normalizeArabicDigits(text: string): string {
    return String(text || "")
        .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function getDaysInMonth(year: number, month1Based: number): number {
    return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function isDentalExpenseLocal(expense: {
    category?: string | null;
    subcategory?: string | null;
    description?: string | null;
    merchant?: string | null;
}): boolean {
    const combined = [
        expense.category || "",
        expense.subcategory || "",
        expense.description || "",
        expense.merchant || ""
    ].join(" ");
    return DENTAL_EXPENSE_REGEX.test(combined);
}

function normalizeBudgetRow(row: any): BudgetRow {
    return {
        id: row.id,
        telegram_id: String(row.telegram_id || ""),
        category: String(row.category || "TOTAL"),
        monthly_limit: Number(row.monthly_limit) || 0,
        alert_80_sent_month: row.alert_80_sent_month ?? null,
        alert_100_sent_month: row.alert_100_sent_month ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at
    };
}

function normalizeCommitmentRow(row: any): RecurringCommitmentRow {
    return {
        id: row.id,
        telegram_id: String(row.telegram_id || ""),
        title: String(row.title || "").trim(),
        amount: Number(row.amount) || 0,
        category: String(row.category || "شخصي"),
        due_day: Math.min(31, Math.max(1, Number(row.due_day) || 1)),
        is_active: row.is_active !== false,
        last_paid_month: row.last_paid_month ?? null,
        created_at: row.created_at,
        updated_at: row.updated_at
    };
}

function normalizeBudgetCategory(raw?: string | null): string {
    const cleaned = String(raw || "")
        .replace(/^(?:ال|ل)/u, (m, offset, str) => {
            // Only strip leading "ل" when followed by "ل" (e.g. "للأكل" -> "الأكل")
            if (m === "ل" && str.startsWith("لل")) return "";
            return m;
        })
        .trim();

    if (
        !cleaned ||
        /^(?:الشهر|شهر|الشهرية|الشهريه|شهريه|شهرية|المصاريف|مصاريف|الكل|كل|عامة|عامه|total)$/iu.test(
            cleaned
        )
    ) {
        return "TOTAL";
    }
    if (/(?:أسنان|اسنان|أدوات|ادوات|خامات|عيادة|عياده|معمل|كلية|كليه)/iu.test(cleaned)) {
        return "🦷 أدوات أسنان";
    }
    if (/(?:أكل|اكل|طعام|مطاعم|وجبات)/iu.test(cleaned)) {
        return "أكل";
    }
    if (/(?:مواصلات|أوبر|اوبر|مترو)/iu.test(cleaned)) {
        return "مواصلات";
    }
    if (/(?:كافيه|قهوة|قهوه|مشروبات)/iu.test(cleaned)) {
        return "كافيه";
    }
    if (/(?:شخصي|شخصية|شخصيه)/iu.test(cleaned)) {
        return "شخصي";
    }
    return cleaned;
}

/**
 * Pure CFO math: computes safe daily spend inclusive of today after setting aside unpaid commitments.
 */
export function calculateSafeDailySpend(input: SafeDailySpendInput): SafeDailySpendResult {
    const today = (input.todayDateStr || getCurrentDateStr()).slice(0, 10);
    const [yearRaw, monthRaw, dayRaw] = today.split("-").map(Number);
    const year = yearRaw || 2026;
    const month = monthRaw || 1;
    const day = dayRaw || 1;

    const daysInMonth = getDaysInMonth(year, month);
    const daysLeftInMonth = Math.max(1, daysInMonth - day + 1);

    const monthlyLimit = Math.max(0, Number(input.monthlyLimit) || 0);
    const spentSoFar = Math.max(0, Number(input.spentSoFar) || 0);
    const unpaid = Math.max(0, Number(input.unpaidCommitmentsTotal) || 0);

    const remainingBudget = round2(monthlyLimit - spentSoFar);
    const uncommittedRemaining = Math.max(0, round2(remainingBudget - unpaid));
    const safeDailySpend =
        uncommittedRemaining > 0 ? Math.floor(uncommittedRemaining / daysLeftInMonth) : 0;
    const usedPercentage =
        monthlyLimit > 0 ? Math.round((spentSoFar / monthlyLimit) * 100) : 0;

    return {
        daysInMonth,
        daysLeftInMonth,
        remainingBudget,
        uncommittedRemaining,
        safeDailySpend,
        usedPercentage
    };
}

/**
 * Detects whether an expense is food/drink (eligible for the Expense -> Diet Coach bridge)
 * while strictly excluding dental tools, clinic supplies, and transport.
 */
export function isFoodOrDrinkExpense(expense: {
    category?: string | null;
    subcategory?: string | null;
    description?: string | null;
    merchant?: string | null;
}): boolean {
    if (!expense) return false;
    if (isDentalExpenseLocal(expense)) return false;

    const category = String(expense.category || "").trim();
    if (FOOD_OR_DRINK_CATEGORY_REGEX.test(category)) {
        return true;
    }

    const combined = [
        expense.subcategory || "",
        expense.description || "",
        expense.merchant || ""
    ]
        .join(" ")
        .trim();

    if (!combined) return false;
    return FOOD_OR_DRINK_KEYWORDS_REGEX.test(combined);
}

/**
 * Parses natural Egyptian Arabic budget/bill/allowance intents without hijacking memory or expense messages.
 */
export function parseEgyptianBudgetIntent(text: string): EgyptianBudgetIntent | null {
    const trimmed = String(text || "").trim();
    if (!trimmed) return null;

    // Never hijack long-term memory phrases ("خلي في بالك ميزانية ...")
    if (MEMORY_GUARD_REGEX.test(trimmed)) {
        return null;
    }

    const norm = normalizeArabicDigits(trimmed).replace(/\s+/g, " ").trim();

    // 1. Recurring bill / commitment: "التزام شهري نت 350 يوم 5", "اشتراك جيم 600 يوم 1"
    const billMatch = norm.match(
        /^(?:(?:أضف|اضف|سجل)\s+)?(التزام(?:\s+شهري)?|اشتراك(?:\s+شهري)?|فاتورة|فاتوره|إيجار|ايجار|قسط)\s+(.+?)\s+(\d+(?:\.\d+)?)\s*(?:جنيه|ج|egp)?(?:\s+(?:كل\s+شهر\s+)?(?:يوم|بتاريخ)\s+(\d{1,2}))?$/iu
    );
    if (billMatch) {
        const prefix = billMatch[1].trim();
        const rawSubject = billMatch[2].trim();
        const amount = Number(billMatch[3]);
        const rawDueDay = billMatch[4] ? parseInt(billMatch[4], 10) : 1;
        if (amount > 0 && rawSubject.length > 0) {
            const keepPrefix = /^(?:إيجار|ايجار|فاتورة|فاتوره|قسط)$/iu.test(prefix);
            const title = keepPrefix ? `${prefix} ${rawSubject}` : rawSubject;
            const dueDay = Math.min(31, Math.max(1, isNaN(rawDueDay) ? 1 : rawDueDay));
            const category = isDentalExpenseLocal({ description: title })
                ? "🦷 أدوات أسنان"
                : "شخصي";
            return { kind: "ADD_BILL", title, amount, dueDay, category };
        }
    }

    // 2. Set monthly budget: "ميزانيتي 4000", "ميزانية الشهر 5000 جنيه", "ميزانية أدوات الأسنان 1500", "ميزانية الأكل 2000"
    const budgetWithAmountMatch = norm.match(
        /^(?:(?:حدد|اضبط|خلي|سجل|اعمل)\s+)?(?:ميزانيتي|ميزانية|ميزانيه|سقف\s+مصاريف|سقف\s+المصاريف)(?:\s+(?:ل|لـ|ال)?(.+?))?\s+(\d+(?:\.\d+)?)\s*(?:جنيه|ج|egp)?$/iu
    );
    if (budgetWithAmountMatch) {
        const rawCat = (budgetWithAmountMatch[1] || "").trim();
        const monthlyLimit = Number(budgetWithAmountMatch[2]);
        if (monthlyLimit > 0) {
            return {
                kind: "SET_BUDGET",
                category: normalizeBudgetCategory(rawCat),
                monthlyLimit
            };
        }
    }

    // 3. Show budget / safe daily spend queries
    if (
        /^(?:الميزانية|الميزانيه|ميزانيتي|تقرير\s+الميزانية|تقرير\s+الميزانيه|المتاح\s+كام(?:\s+النهارده|\s+اليوم)?|(?:أصرف|اصرف)\s+كام(?:\s+النهارده|\s+اليوم)?|فاضل\s+كام\s+في\s+الميزانية|فاضلي\s+كام\s+(?:الشهر\s+ده|في\s+الميزانية)|التزاماتي|فواتيري)\s*[؟?]*$/iu.test(
            norm
        )
    ) {
        return { kind: "SHOW_BUDGET" };
    }

    return null;
}

async function fetchMonthExpenses(
    telegramId: string,
    monthKey: string,
    db: FinanceDbClient
): Promise<any[]> {
    const [yearRaw, monthRaw] = monthKey.split("-").map(Number);
    const daysInMonth = getDaysInMonth(yearRaw || 2026, monthRaw || 1);
    const startUtcIso = cairoDateTimeToUtcIso(`${monthKey}-01`, "00:00:00");
    const endUtcIso = cairoDateTimeToUtcIso(
        `${monthKey}-${String(daysInMonth).padStart(2, "0")}`,
        "23:59:59"
    );

    const { data, error } = await db
        .from("expenses")
        .select("*")
        .eq("telegram_id", telegramId)
        .gte("created_at", startUtcIso)
        .lte("created_at", endUtcIso)
        .order("created_at", { ascending: false });

    if (error || !Array.isArray(data)) {
        return [];
    }
    return data;
}

/**
 * Sets or updates a monthly budget cap for 'TOTAL' or a specific category.
 */
export async function setMonthlyBudget(
    telegramId: string,
    monthlyLimit: number,
    category = "TOTAL",
    client?: FinanceDbClient
): Promise<BudgetRow | null> {
    const cleanId = String(telegramId || "").trim();
    const limit = Number(monthlyLimit);
    if (!cleanId || isNaN(limit) || limit <= 0) {
        return null;
    }

    try {
        const db = client ?? getDefaultClient();
        const normalizedCategory =
            category === "TOTAL" ? "TOTAL" : normalizeBudgetCategory(category);
        const nowIso = new Date().toISOString();

        const { data, error } = await db
            .from("finance_budgets")
            .upsert(
                {
                    telegram_id: cleanId,
                    category: normalizedCategory,
                    monthly_limit: round2(limit),
                    updated_at: nowIso
                },
                { onConflict: "telegram_id,category" }
            )
            .select("*")
            .single();

        if (error || !data) {
            console.error("[finance] setMonthlyBudget error:", error);
            return null;
        }
        return normalizeBudgetRow(data);
    } catch (err: any) {
        console.error("[finance] setMonthlyBudget exception:", err?.message || err);
        return null;
    }
}

/**
 * Adds a recurring monthly commitment (rent, internet, gym, subscriptions).
 */
export async function addRecurringCommitment(
    telegramId: string,
    input: { title: string; amount: number; category?: string; dueDay?: number },
    client?: FinanceDbClient
): Promise<RecurringCommitmentRow | null> {
    const cleanId = String(telegramId || "").trim();
    const title = String(input.title || "").trim();
    const amount = Number(input.amount);
    if (!cleanId || !title || isNaN(amount) || amount <= 0) {
        return null;
    }

    try {
        const db = client ?? getDefaultClient();
        const dueDay = Math.min(31, Math.max(1, Number(input.dueDay) || 1));
        const nowIso = new Date().toISOString();

        const { data, error } = await db
            .from("recurring_commitments")
            .insert([
                {
                    telegram_id: cleanId,
                    title,
                    amount: round2(amount),
                    category: input.category || "شخصي",
                    due_day: dueDay,
                    is_active: true,
                    last_paid_month: null,
                    updated_at: nowIso
                }
            ])
            .select("*")
            .single();

        if (error || !data) {
            console.error("[finance] addRecurringCommitment error:", error);
            return null;
        }
        return normalizeCommitmentRow(data);
    } catch (err: any) {
        console.error("[finance] addRecurringCommitment exception:", err?.message || err);
        return null;
    }
}

/**
 * Lists all active recurring monthly commitments for a user.
 */
export async function listRecurringCommitments(
    telegramId: string,
    client?: FinanceDbClient
): Promise<RecurringCommitmentRow[]> {
    const cleanId = String(telegramId || "").trim();
    if (!cleanId) return [];

    try {
        const db = client ?? getDefaultClient();
        const { data, error } = await db
            .from("recurring_commitments")
            .select("*")
            .eq("telegram_id", cleanId)
            .eq("is_active", true)
            .order("due_day", { ascending: true });

        if (error || !Array.isArray(data)) {
            return [];
        }
        return data.map(normalizeCommitmentRow);
    } catch (err: any) {
        console.error("[finance] listRecurringCommitments exception:", err?.message || err);
        return [];
    }
}

/**
 * Marks a recurring commitment as paid for the current Cairo month AND automatically logs the expense.
 */
export async function markCommitmentPaid(
    commitmentId: string,
    telegramId: string,
    client?: FinanceDbClient,
    todayDateStr?: string
): Promise<{
    commitment: RecurringCommitmentRow | null;
    loggedExpenseId: string | null;
    alreadyPaid?: boolean;
}> {
    const cleanCommitmentId = String(commitmentId || "").trim();
    const cleanUserId = String(telegramId || "").trim();
    if (!cleanCommitmentId || !cleanUserId) {
        return { commitment: null, loggedExpenseId: null };
    }

    try {
        const db = client ?? getDefaultClient();
        const today = (todayDateStr || getCurrentDateStr()).slice(0, 10);
        const monthKey = today.slice(0, 7);

        const { data: existingRaw, error: fetchErr } = await db
            .from("recurring_commitments")
            .select("*")
            .eq("id", cleanCommitmentId)
            .eq("telegram_id", cleanUserId)
            .maybeSingle();

        if (fetchErr || !existingRaw) {
            return { commitment: null, loggedExpenseId: null };
        }

        const existing = normalizeCommitmentRow(existingRaw);
        if (existing.last_paid_month === monthKey) {
            return { commitment: existing, loggedExpenseId: null, alreadyPaid: true };
        }

        const nowIso = new Date().toISOString();
        const { data: updatedRaw, error: updateErr } = await db
            .from("recurring_commitments")
            .update({
                last_paid_month: monthKey,
                updated_at: nowIso
            })
            .eq("id", cleanCommitmentId)
            .eq("telegram_id", cleanUserId)
            .select("*")
            .single();

        if (updateErr || !updatedRaw) {
            console.error("[finance] markCommitmentPaid update error:", updateErr);
            return { commitment: null, loggedExpenseId: null };
        }

        const { data: expData, error: expErr } = await db
            .from("expenses")
            .insert([
                {
                    telegram_id: cleanUserId,
                    amount: existing.amount,
                    currency: "EGP",
                    category: existing.category || "شخصي",
                    description: `التزام شهري: ${existing.title}`,
                    expense_date: today,
                    created_at: nowIso
                }
            ])
            .select("*")
            .single();

        if (expErr) {
            console.error("[finance] markCommitmentPaid expense insert error:", expErr);
        }

        return {
            commitment: normalizeCommitmentRow(updatedRaw),
            loggedExpenseId: expData?.id ? String(expData.id) : null
        };
    } catch (err: any) {
        console.error("[finance] markCommitmentPaid exception:", err?.message || err);
        return { commitment: null, loggedExpenseId: null };
    }
}

/**
 * Computes complete Smart CFO budget overview for the current Cairo month.
 */
export async function getBudgetOverview(
    telegramId: string,
    client?: FinanceDbClient,
    todayDateStr?: string
): Promise<BudgetOverview> {
    const cleanId = String(telegramId || "").trim();
    const today = (todayDateStr || getCurrentDateStr()).slice(0, 10);
    const monthKey = today.slice(0, 7);
    const db = client ?? getDefaultClient();

    const [budgetsRes, commitments, monthExpenses] = await Promise.all([
        db.from("finance_budgets").select("*").eq("telegram_id", cleanId),
        listRecurringCommitments(cleanId, db),
        fetchMonthExpenses(cleanId, monthKey, db)
    ]);

    const budgets: BudgetRow[] = Array.isArray(budgetsRes?.data)
        ? budgetsRes.data.map(normalizeBudgetRow)
        : [];

    let totalSpent = 0;
    let dentalSpent = 0;
    let personalSpent = 0;
    const spentByCategory: Record<string, number> = {};

    for (const exp of monthExpenses) {
        const amt = Number(exp.amount) || 0;
        totalSpent += amt;
        const cat = String(exp.category || "عام");
        spentByCategory[cat] = (spentByCategory[cat] || 0) + amt;

        if (isDentalExpenseLocal(exp)) {
            dentalSpent += amt;
        } else {
            personalSpent += amt;
        }
    }

    totalSpent = round2(totalSpent);
    dentalSpent = round2(dentalSpent);
    personalSpent = round2(personalSpent);

    const totalBudget = budgets.find((b) => b.category === "TOTAL");
    const totalLimit = totalBudget ? totalBudget.monthly_limit : 0;

    const unpaidCommitments = commitments.filter((c) => c.last_paid_month !== monthKey);
    const unpaidCommitmentsTotal = round2(
        unpaidCommitments.reduce((sum, c) => sum + c.amount, 0)
    );

    const safe = calculateSafeDailySpend({
        monthlyLimit: totalLimit,
        spentSoFar: totalSpent,
        unpaidCommitmentsTotal,
        todayDateStr: today
    });

    const categoryStatuses: CategoryBudgetStatus[] = budgets
        .filter((b) => b.category !== "TOTAL")
        .map((b) => {
            const spent = round2(
                b.category === "🦷 أدوات أسنان"
                    ? dentalSpent
                    : spentByCategory[b.category] || 0
            );
            const remaining = round2(b.monthly_limit - spent);
            const usedPercentage =
                b.monthly_limit > 0 ? Math.round((spent / b.monthly_limit) * 100) : 0;
            return {
                category: b.category,
                monthlyLimit: b.monthly_limit,
                spent,
                remaining,
                usedPercentage
            };
        });

    return {
        monthKey,
        totalLimit,
        totalSpent,
        remainingBudget: safe.remainingBudget,
        unpaidCommitmentsTotal,
        uncommittedRemaining: safe.uncommittedRemaining,
        daysLeftInMonth: safe.daysLeftInMonth,
        safeDailySpend: safe.safeDailySpend,
        usedPercentage: safe.usedPercentage,
        dentalSpent,
        personalSpent,
        budgets,
        categoryStatuses,
        commitments,
        unpaidCommitments
    };
}

/**
 * Evaluates 80% warning and 100% critical budget alerts after an expense is recorded,
 * firing each threshold at most ONCE per calendar month per budget to prevent spam.
 */
export async function evaluateBudgetAlertAfterExpense(
    telegramId: string,
    expense: {
        amount: number;
        category?: string | null;
        description?: string | null;
        merchant?: string | null;
    },
    client?: FinanceDbClient,
    todayDateStr?: string
): Promise<BudgetThresholdAlert | null> {
    const cleanId = String(telegramId || "").trim();
    if (!cleanId) return null;

    try {
        const db = client ?? getDefaultClient();
        const today = (todayDateStr || getCurrentDateStr()).slice(0, 10);
        const monthKey = today.slice(0, 7);

        const budgetsRes = await db
            .from("finance_budgets")
            .select("*")
            .eq("telegram_id", cleanId);

        const budgets: BudgetRow[] = Array.isArray(budgetsRes?.data)
            ? budgetsRes.data.map(normalizeBudgetRow)
            : [];

        if (budgets.length === 0) {
            return null;
        }

        const monthExpenses = await fetchMonthExpenses(cleanId, monthKey, db);
        let totalSpent = 0;
        let dentalSpent = 0;
        const spentByCategory: Record<string, number> = {};

        for (const exp of monthExpenses) {
            const amt = Number(exp.amount) || 0;
            totalSpent += amt;
            const cat = String(exp.category || "عام");
            spentByCategory[cat] = (spentByCategory[cat] || 0) + amt;
            if (isDentalExpenseLocal(exp)) {
                dentalSpent += amt;
            }
        }

        const expenseIsDental = isDentalExpenseLocal(expense);
        const expenseCat = String(expense.category || "").trim();

        const alerts: string[] = [];

        for (const budget of budgets) {
            const applies =
                budget.category === "TOTAL" ||
                budget.category === expenseCat ||
                (budget.category === "🦷 أدوات أسنان" && expenseIsDental);

            if (!applies || budget.monthly_limit <= 0) continue;

            const spent =
                budget.category === "TOTAL"
                    ? totalSpent
                    : budget.category === "🦷 أدوات أسنان"
                      ? dentalSpent
                      : spentByCategory[budget.category] || 0;

            const pct = Math.round((spent / budget.monthly_limit) * 100);
            const label =
                budget.category === "TOTAL"
                    ? "الميزانية الشهرية"
                    : `ميزانية ${budget.category}`;

            if (pct >= 100 && budget.alert_100_sent_month !== monthKey) {
                await db
                    .from("finance_budgets")
                    .update({
                        alert_80_sent_month: monthKey,
                        alert_100_sent_month: monthKey,
                        updated_at: new Date().toISOString()
                    })
                    .eq("telegram_id", cleanId)
                    .eq("category", budget.category);

                alerts.push(
                    `🚨 تنبيه الميزانية: تجاوزت سقف ${label} (${pct}% — صرفت ${round2(spent)} من ${round2(budget.monthly_limit)} جنيه)!`
                );
            } else if (pct >= 80 && pct < 100 && budget.alert_80_sent_month !== monthKey) {
                await db
                    .from("finance_budgets")
                    .update({
                        alert_80_sent_month: monthKey,
                        updated_at: new Date().toISOString()
                    })
                    .eq("telegram_id", cleanId)
                    .eq("category", budget.category);

                alerts.push(
                    `⚠️ تنبيه الميزانية: وصلت ${pct}% من سقف ${label} (صرفت ${round2(spent)} من ${round2(budget.monthly_limit)} جنيه).`
                );
            }
        }

        return alerts.length > 0 ? alerts.join("\n") : null;
    } catch (err: any) {
        console.error("[finance] evaluateBudgetAlertAfterExpense exception:", err?.message || err);
        return null;
    }
}
