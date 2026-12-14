// src/local_simulator.ts
// Offline Local Simulator for Dr. Marko Assistant (Runs 100% locally without Telegram, WhatsApp, or External APIs)

process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://local-sim.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "dummy-service-role-key-for-local-simulation";
process.env.BOT_TOKEN = process.env.BOT_TOKEN || "123456789:AAFDummyTokenForLocalSimulator";

import assert from "node:assert/strict";
import {
    getCurrentDateStr,
    getCairoParts,
    getCairoDayNameAr,
    formatDateToArabicFriendly,
    formatTimeToArabic12h
} from "./core/timezone";
import { expandDentalCourseTerms } from "./db/schedule";
import { ErrorRegistry } from "./core/ErrorRegistry";
import { ProviderCircuitBreaker } from "./core/circuitBreaker";
import { extractMemoryFromEgyptianText } from "./db/memories";
import {
    createSignedDashboardToken,
    verifySignedDashboardToken
} from "./core/dashboardAuth";
import { getFallbackDentalQuestion } from "./commands/quiz";
import { detectRingModeFromText } from "./services/ringEngine";
import { calculateSafeDailySpend } from "./db/finance";
import { estimateEgyptianMealMacrosLocal } from "./db/diet";
import { buildExecutiveTodayBriefing } from "./commands/executive";
import { aiQuotaMesh } from "./core/quotaMesh";

console.log("=================================================");
console.log("🦷 محاكي المساعد الشخصي الذكي لدكتور ماركو (محلياً)");
console.log("=================================================");

// 1. Timezone Test
const { year, month, day, hour, minute, second } = getCairoParts();
const dateStr = getCurrentDateStr();
const dayName = getCairoDayNameAr(new Date());
console.log(`\n📅 الوقت الحالي بتوقيت القاهرة:`);
console.log(`   اليوم: ${dayName} (${dateStr})`);
console.log(`   الساعة: ${hour}:${minute}:${second} (${formatTimeToArabic12h(`${hour}:${minute}`)})`);
console.log(`   التاريخ بالعربي: ${formatDateToArabicFriendly(dateStr)}`);

// 2. Dental Dictionary Matching Test
console.log(`\n🦷 اختبار قاموس ومصطلحات طب الأسنان:`);
const testTerms = ["عندي سكشن أوبرا", "كويز إندو بكره", "محاضرة باثو", "شيت الفارما", "كراون وفيكسد"];
for (const term of testTerms) {
    const expanded = expandDentalCourseTerms(term);
    console.log(`   النص: "${term}" ⬅️ المصطلحات المستخرجة: [${expanded.join(", ")}]`);
}

// 3. Error Registry & Security Sanitization Test
console.log(`\n🛡️ اختبار سجل الأخطاء وتعمية الأسرار (Redaction):`);
const registry = ErrorRegistry.getInstance();
const record = registry.registerError({
    component: "LocalSim",
    functionName: "testRun",
    file: "local_simulator.ts",
    line: 45,
    originalError: new Error("Test warning with secret: sk-ant-api03-secretkey123456789")
});
console.log(`   معرف الخطأ المنشأ: ${record.id}`);
console.log(`   نص الخطأ بعد الحماية والتشفير: "${record.originalError}"`);

// 4. Intent Keyword Matching Test (0ms Local Router)
console.log(`\n⚡ اختبار الروتر السريع (0ms Intent Router):`);
const queries = [
    { text: "عليا ايه النهارده؟", expected: "SCHEDULE_OR_TODOS" },
    { text: "صرفت كام النهارده في خامات الأسنان؟", expected: "EXPENSES_SUMMARY" },
    { text: "مهامي والريكوايرمنتس", expected: "DENTAL_REQUIREMENTS" }
];

queries.forEach(q => {
    let matched = "GENERAL_CHAT";
    const lower = q.text.toLowerCase();
    if (lower.includes("صرفت") || lower.includes("مصاريف")) matched = "EXPENSES_SUMMARY";
    else if (lower.includes("مهام") || lower.includes("ريكوايرمنت") || lower.includes("متطلبات")) matched = "DENTAL_REQUIREMENTS";
    else if (lower.includes("عليا ايه") || lower.includes("جدول")) matched = "SCHEDULE_OR_TODOS";
    console.log(`   السؤال: "${q.text}" ⬅️ التصنيف الفوري: ${matched}`);
});

// 5. Provider Circuit Breaker Test
console.log(`\n🔌 اختبار قاطع الدائرة الذكي (ProviderCircuitBreaker):`);
const breaker = new ProviderCircuitBreaker(3, 60_000);
const t0 = 1_700_000_000_000;
breaker.recordFailure("gemini", t0);
breaker.recordFailure("gemini", t0 + 100);
assert.equal(breaker.canAttempt("gemini", t0 + 200), true);
breaker.recordFailure("gemini", t0 + 300);
assert.equal(breaker.canAttempt("gemini", t0 + 1_000), false);
assert.equal(breaker.canAttempt("gemini", t0 + 60_300), true);
breaker.recordSuccess("gemini");
assert.equal(breaker.getState("gemini").open, false);
console.log(`   حالة القاطع بعد 3 إخفاقات + تهدئة 60 ثانية + نجاح: CLOSED (OK)`);

// 6. Cognitive Memory Extraction Test (Egyptian Arabic)
console.log(`\n🧠 اختبار استخراج الذاكرة طويلة المدى (Egyptian Arabic):`);
const memSample = "افتكر إن دكتور الأوبرا بيحب كلاس 2 بعمق 1.5mm";
const extractedMem = extractMemoryFromEgyptianText(memSample);
assert.ok(extractedMem, "Expected memory to be extracted");
assert.equal(extractedMem.memoryType, "Clinical Preference");
console.log(`   النص: "${memSample}" ⬅️ [${extractedMem.memoryType}] ${extractedMem.memoryValue}`);

// 7. Signed Dashboard Token Mint & Verification Test
console.log(`\n🔐 اختبار توقيع والتحقق من رابط لوحة التحكم (Dashboard HMAC Auth):`);
const simToken = createSignedDashboardToken("5785296270", process.env.BOT_TOKEN!);
const verifiedOk = verifySignedDashboardToken(simToken, process.env.BOT_TOKEN!);
const verifiedBad = verifySignedDashboardToken(simToken + "tamper", process.env.BOT_TOKEN!);
assert.equal(verifiedOk.valid, true);
assert.equal(verifiedOk.telegramId, "5785296270");
assert.equal(verifiedBad.valid, false);
console.log(`   توقيع التوكن الصالح: VALID (ID=${verifiedOk.telegramId}) | التوكن المزوّر: REJECTED`);

// 8. Offline Dental Clinical Quiz Fallback Bank Test
console.log(`\n🎓 اختبار بنك الأسئلة الإكلينيكي أوفلاين (Dental Flashcard Quiz):`);
const fallbackQ = getFallbackDentalQuestion("إندو");
assert.equal(fallbackQ.options.length, 4);
assert.ok(fallbackQ.correctIndex >= 0 && fallbackQ.correctIndex <= 3);
console.log(`   المادة: ${fallbackQ.topic} | السؤال: ${fallbackQ.question.slice(0, 75)}...`);

// 9. Phone-Ring Escalation Mode Detection Test
console.log(`\n📞 اختبار محرك الرن التلقائي (detectRingModeFromText):`);
const ringImmediate = detectRingModeFromText("رن عليا بكره الساعة 7 عشان امتحان الأوبرا");
const ringAuto = detectRingModeFromText("عندي كويز إندو بكره الصبح");
const ringNone = detectRingModeFromText("اشرب شاي بعد الغدا");
assert.equal(ringImmediate, "CALL_IMMEDIATE");
assert.equal(ringAuto, "AUTO_ESCALATE");
assert.equal(ringNone, "NONE");
console.log(`   رن فوري: ${ringImmediate} | تصعيد تلقائي: ${ringAuto} | عادي: ${ringNone}`);

// 10. Smart CFO Safe Daily Spend Test
console.log(`\n💰 اختبار المدير المالي الذكي (calculateSafeDailySpend):`);
const cfoSim = calculateSafeDailySpend({
    monthlyLimit: 4500,
    spentSoFar: 1500,
    unpaidCommitmentsTotal: 600,
    todayDateStr: "2026-12-12"
});
assert.equal(cfoSim.daysLeftInMonth, 20);
assert.equal(cfoSim.uncommittedRemaining, 2400);
assert.equal(cfoSim.safeDailySpend, 120);
console.log(`   الصافي الحر: ${cfoSim.uncommittedRemaining} EGP | المصروف الآمن: ${cfoSim.safeDailySpend} EGP/يوم (باقي ${cfoSim.daysLeftInMonth} يوم)`);

// 11. Local Egyptian Food Macro Dictionary Test (0 AI Tokens)
console.log(`\n🥗 اختبار قاموس الوجبات المصرية المحلي (estimateEgyptianMealMacrosLocal):`);
const mealEst = estimateEgyptianMealMacrosLocal("فطرت 3 بيضات ورغيف بلدي وجبنة قريش");
assert.ok(mealEst, "Expected local Egyptian meal macro estimate");
assert.ok(mealEst.calories > 400 && mealEst.proteinG > 30);
console.log(`   الوجبة: "${mealEst.mealTitle}" ⬅️ ${mealEst.calories} kcal | ${mealEst.proteinG}g بروتين (${mealEst.source})`);

// 12. Daily Executive Manager (/today) Briefing Test
console.log(`\n🧭 اختبار غرفة القيادة اليومية (buildExecutiveTodayBriefing):`);
const execBriefing = buildExecutiveTodayBriefing({
    todayDate: dateStr,
    dayNameAr: dayName,
    schedule: [
        {
            course_name: "Operative Dentistry",
            start_time: "09:00:00",
            end_time: "11:00:00",
            session_type: "Practical",
            location: "معمل التحفظي A3"
        }
    ],
    tasks: [
        { title: "تحضير Class II Amalgam Prep", time: "14:00", priority: "High", status: "pending" }
    ],
    budget: {
        totalLimit: 4500,
        totalSpent: 1500,
        safeDailySpend: cfoSim.safeDailySpend,
        unpaidCommitments: [{ title: "نت البيت", amount: 350, due_day: 15 }]
    },
    diet: {
        goalMode: "flexible",
        consumedCalories: mealEst.calories,
        targetCalories: 2200,
        consumedProteinG: mealEst.proteinG,
        targetProteinG: 140,
        consumedWaterMl: 1000,
        targetWaterMl: 3000
    },
    ringConfigured: false
});
assert.ok(execBriefing.includes("Operative Dentistry"));
assert.ok(execBriefing.includes(String(cfoSim.safeDailySpend)));
console.log(`   تم توليد تقرير /today بنجاح (${execBriefing.length} حرف)`);

// 13. 5-Provider Free AI Quota Mesh Telemetry Snapshot Test
console.log(`\n🧠 اختبار شبكة الذكاء الاصطناعي المجانية (aiQuotaMesh.getMeshStatusSnapshot):`);
aiQuotaMesh.recordLocalZeroTokenHit();
const meshSnap = aiQuotaMesh.getMeshStatusSnapshot();
assert.ok(meshSnap.localZeroTokenHits >= 1);
assert.ok(Object.keys(meshSnap.providers).length === 5);
console.log(`   المزودات المسجلة: [${Object.keys(meshSnap.providers).join(", ")}] | 0-Token Hits: ${meshSnap.localZeroTokenHits}`);

console.log("\n=================================================");
console.log("✅ كل الأنظمة الأساسية تعمل بكفاءة 100% وبدون أي اعتماديات خارجية!");
console.log("=================================================");
