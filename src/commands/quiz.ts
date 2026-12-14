// src/commands/quiz.ts
// Interactive Egyptian Dental Clinical Flashcard Quizzer (`/quiz [topic]`)
// Generates high-yield 3rd-year dental MCQs via AI with a curated 6-subject offline fallback bank.

import { Bot } from "grammy";
import { z } from "zod";
import { isAuthorizedAdmin } from "../core/config";

export interface QuizQuestion {
    topic: string;
    question: string;
    options: [string, string, string, string];
    correctIndex: number;
    explanation: string;
}

export interface QuizInlineKeyboardMarkup {
    inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
}

const OPTION_LETTERS = ["A", "B", "C", "D"] as const;
const TELEGRAM_CALLBACK_MAX_BYTES = 64;
const MAX_SLUG_BYTES = 32;

const NonEmptyText = z.string().trim().min(1);

const QuizQuestionSchema = z.object({
    topic: NonEmptyText,
    question: z.string().trim().min(5),
    options: z.tuple([NonEmptyText, NonEmptyText, NonEmptyText, NonEmptyText]),
    correctIndex: z.number().int().min(0).max(3),
    explanation: NonEmptyText
});

interface FallbackEntry {
    slug: string;
    keywords: RegExp;
    question: QuizQuestion;
}

const FALLBACK_DENTAL_BANK: readonly FallbackEntry[] = [
    {
        slug: "operative",
        keywords: /(?:operative|أوبرا|اوبرا|تحفظي|حشو|amalgam|composite|كلاس|cavity)/i,
        question: {
            topic: "Operative Dentistry",
            question:
                "In a Class II amalgam cavity preparation, what is the ideal cavosurface margin angle to prevent amalgam marginal fracture due to its low edge strength?",
            options: [
                "45° long bevel",
                "90° butt joint",
                "135° heavy chamfer",
                "60° reverse bevel"
            ],
            correctIndex: 1,
            explanation:
                "الأملجم مادة هشة (brittle) وعندها low edge strength، عشان كده لازم الـ cavosurface margin يكون 90° butt joint عشان نوفر bulk كافي يمنع الـ marginal ditching والكسر."
        }
    },
    {
        slug: "endo",
        keywords: /(?:endo|إندو|اندو|عصب|جذور|canal|irrigant|pulp|working)/i,
        question: {
            topic: "Endodontics",
            question:
                "Which endodontic irrigant is the gold standard for combining potent antimicrobial efficacy with organic necrotic pulp tissue dissolution?",
            options: [
                "17% EDTA",
                "2% Chlorhexidine (CHX)",
                "Sodium Hypochlorite (NaOCl 2.5%–5.25%)",
                "Normal Saline (0.9% NaCl)"
            ],
            correctIndex: 2,
            explanation:
                "الـ NaOCl هو الوحيد اللي بيجمع بين قتل البكتيريا وإذابة الأنسجة العضوية (organic tissue dissolution). الـ EDTA بيشيل الـ inorganic smear layer، والـ CHX ملوش قدرة على إذابة الأنسجة."
        }
    },
    {
        slug: "patho",
        keywords: /(?:patho|باثو|أمراض|امراض|cyst|tumor|ameloblastoma|lesion|oral\s*path)/i,
        question: {
            topic: "Oral Pathology",
            question:
                "Which odontogenic lesion classically presents as a multilocular 'soap-bubble' radiolucency in the posterior mandible and demonstrates Vickers-Gorlin criteria histologically?",
            options: [
                "Dentigerous cyst",
                "Ameloblastoma",
                "Periapical granuloma",
                "Cementoblastoma"
            ],
            correctIndex: 1,
            explanation:
                "الـ Ameloblastoma بيظهر غالباً في الـ posterior mandible كـ multilocular 'soap-bubble' radiolucency، وتحت الميكروسكوب بيتميز بـ Vickers-Gorlin criteria (reverse polarization + subnuclear vacuolization)."
        }
    },
    {
        slug: "pharma",
        keywords: /(?:pharma|فارما|دواء|أدوية|ادوية|مضاد|antibiotic|anesthes|lidocaine)/i,
        question: {
            topic: "Dental Pharmacology",
            question:
                "What is the first-line oral antibiotic of choice for an acute spreading odontogenic abscess with systemic signs in a non-penicillin-allergic patient?",
            options: [
                "Amoxicillin",
                "Tetracycline",
                "Ciprofloxacin",
                "Gentamicin"
            ],
            correctIndex: 0,
            explanation:
                "الـ Amoxicillin هو خط العلاج الأول (first-line) في عدوى الأسنان الحادة للمريض غير المصاب بحساسية البنسلين، لفعاليته ضد البكتيريا الفموية وامتصاصه الممتاز."
        }
    },
    {
        slug: "fixed",
        keywords: /(?:fixed|فيكسد|تركيبات|كراون|crown|bridge|prosth|pfm|finish\s*line|chamfer|shoulder)/i,
        question: {
            topic: "Fixed Prosthodontics",
            question:
                "What is the recommended finish line on the facial (buccal) aspect of a Porcelain-Fused-to-Metal (PFM) crown preparation to provide adequate bulk for both metal coping and porcelain?",
            options: [
                "Knife-edge (feather-edge)",
                "Radial shoulder (1.2–1.5 mm)",
                "Light chamfer (0.3 mm)",
                "Chisel edge"
            ],
            correctIndex: 1,
            explanation:
                "الـ PFM crown محتاج مسافة كافية (1.2–1.5 mm) للـ metal coping + opaque + porcelain على الـ facial aspect، وده بيتحقق بـ radial shoulder لمنع الـ over-contouring وظهور لون المعدن."
        }
    },
    {
        slug: "surgery",
        keywords: /(?:surgery|جراحة|جراحه|خلع|extraction|socket|forceps|impaction|nerve)/i,
        question: {
            topic: "Oral Surgery",
            question:
                "A patient returns 3 days after mandibular third molar extraction complaining of severe throbbing radiating pain, foul odor, and an empty socket devoid of blood clot. What is the most likely diagnosis?",
            options: [
                "Alveolar osteitis (Dry socket)",
                "Ludwig's angina",
                "Osteoradionecrosis",
                "Acute maxillary sinusitis"
            ],
            correctIndex: 0,
            explanation:
                "الـ Alveolar osteitis (Dry socket) بيحصل بعد 2–4 أيام من الخلع بسبب تحلل الجلطة (fibrinolysis)، وعلاجه الأساسي irrigation بـ warm saline ووضع sedative dressing زي Alvogyl."
        }
    }
];

interface CachedQuizMeta {
    explanation: string;
    correctOptionText: string;
    topic: string;
}

const quizMetaCache = new Map<string, CachedQuizMeta>();
const answeredMessageKeys = new Set<string>();
const MAX_CACHE_ENTRIES = 100;

function rememberQuizMeta(key: string, meta: CachedQuizMeta): void {
    if (quizMetaCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = quizMetaCache.keys().next().value;
        if (oldest) quizMetaCache.delete(oldest);
    }
    quizMetaCache.set(key, meta);
}

function markMessageAnswered(key: string): boolean {
    if (answeredMessageKeys.has(key)) return false;
    if (answeredMessageKeys.size >= MAX_CACHE_ENTRIES) {
        const oldest = answeredMessageKeys.values().next().value;
        if (oldest) answeredMessageKeys.delete(oldest);
    }
    answeredMessageKeys.add(key);
    return true;
}

function escapeHtml(raw: string): string {
    return String(raw || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
}

function stripThinkingAndFences(raw: string): string {
    const withoutThink = String(raw || "")
        .replace(/<think>[\s\S]*?<\/think>/gi, "")
        .replace(/<\/?think>/gi, "")
        .trim();

    const fencedMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fencedMatch ? fencedMatch[1].trim() : withoutThink;

    const firstBrace = candidate.indexOf("{");
    const lastBrace = candidate.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
        return candidate.slice(firstBrace, lastBrace + 1);
    }
    return candidate;
}

function sanitizeTopicSlug(topic?: string): string {
    const trimmed = String(topic || "").trim();
    if (!trimmed) return "general";

    for (const entry of FALLBACK_DENTAL_BANK) {
        if (entry.keywords.test(trimmed)) {
            return entry.slug;
        }
    }

    const asciiSlug = trimmed
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");

    if (!asciiSlug) {
        return "general";
    }

    let safe = asciiSlug;
    while (Buffer.byteLength(safe, "utf8") > MAX_SLUG_BYTES && safe.length > 1) {
        safe = safe.slice(0, -1);
    }
    safe = safe.replace(/-+$/g, "");
    return safe || "general";
}

/**
 * Strips `<think>` tags and markdown fences, parses JSON, and strictly validates
 * a 4-option dental MCQ with `correctIndex` in `0..3` using Zod.
 */
export function parseQuizQuestionJson(raw: string): QuizQuestion {
    const cleaned = stripThinkingAndFences(raw);
    let parsed: unknown;
    try {
        parsed = JSON.parse(cleaned);
    } catch (err: any) {
        throw new Error(`Invalid quiz JSON: ${err?.message || err}`);
    }
    return QuizQuestionSchema.parse(parsed);
}

/**
 * Builds a 2x2 Telegram inline keyboard (`A`, `B`, `C`, `D`) whose callback_data
 * follows `qans_${idx}_${correctIndex}_${safeSlug}` and is strictly <= 64 UTF-8 bytes.
 */
export function buildQuizKeyboard(
    correctIndex: number,
    topicSlug: string
): QuizInlineKeyboardMarkup {
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3) {
        throw new RangeError(`correctIndex must be an integer between 0 and 3, got ${correctIndex}`);
    }

    let safeSlug = sanitizeTopicSlug(topicSlug);
    const maxAllowedSlugBytes =
        TELEGRAM_CALLBACK_MAX_BYTES - Buffer.byteLength(`qans_3_${correctIndex}_`, "utf8");
    while (Buffer.byteLength(safeSlug, "utf8") > maxAllowedSlugBytes && safeSlug.length > 1) {
        safeSlug = safeSlug.slice(0, -1);
    }
    if (!safeSlug) safeSlug = "general";

    const labels = ["🅰️ A", "🅱️ B", "🅲 C", "🅳 D"];
    const buttons = labels.map((label, idx) => ({
        text: label,
        callback_data: `qans_${idx}_${correctIndex}_${safeSlug}`
    }));

    return {
        inline_keyboard: [
            [buttons[0], buttons[1]],
            [buttons[2], buttons[3]]
        ]
    };
}

/**
 * Returns a curated, clinically verified 3rd-year Egyptian dental MCQ from the 6-subject offline bank.
 */
export function getFallbackDentalQuestion(topicHint?: string): QuizQuestion {
    const hint = String(topicHint || "").trim();
    if (hint && hint.toLowerCase() !== "general") {
        const matched = FALLBACK_DENTAL_BANK.find((entry) => entry.keywords.test(hint));
        if (matched) {
            return {
                ...matched.question,
                options: [...matched.question.options] as [string, string, string, string]
            };
        }
    }

    const picked =
        FALLBACK_DENTAL_BANK[Math.floor(Math.random() * FALLBACK_DENTAL_BANK.length)];
    return {
        ...picked.question,
        options: [...picked.question.options] as [string, string, string, string]
    };
}

async function generateQuizQuestion(topicHint?: string): Promise<QuizQuestion> {
    const cleanTopic = String(topicHint || "").trim();
    const topicDirective = cleanTopic
        ? `الموضوع المطلوب تحديداً: ${cleanTopic}`
        : "اختر موضوعاً عالي الأهمية لطلبة سنة تالتة طب أسنان في مصر (Operative, Endodontics, Oral Pathology, Pharmacology, Fixed Prosthodontics, أو Oral Surgery).";

    const prompt = `أنشئ سؤال اختيار من متعدد (MCQ) إكلينيكي واحد عالي الجودة ومضبوط علمياً لطالب طب أسنان سنة تالتة.
${topicDirective}

أرجع JSON فقط بدون أي نص إضافي بالصيغة التالية حرفياً:
{
  "topic": "اسم المادة أو التخصص بالإنجليزية باختصار",
  "question": "نص السؤال الإكلينيكي بوضوح",
  "options": ["اختيار 1", "اختيار 2", "اختيار 3", "اختيار 4"],
  "correctIndex": 0,
  "explanation": "شرح إكلينيكي مختصر ومفيد بالعامية المصرية (سطرين بحد أقصى)"
}`;

    try {
        // Lazy require avoids eager Gemini/Supabase env validation during pure unit tests.
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const { executeTextModelWithFallback } = require("../gemini") as typeof import("../gemini");
        const raw = await executeTextModelWithFallback("MAESTRO_FAST", prompt, {
            jsonMode: true,
            maxTokens: 600
        });
        return parseQuizQuestionJson(raw);
    } catch (err: any) {
        console.warn("[Quiz] AI quiz generation failed; using offline dental bank:", err?.message || err);
        return getFallbackDentalQuestion(cleanTopic || undefined);
    }
}

function formatQuizMessage(q: QuizQuestion): string {
    const lines = [
        `🦷 <b>كويز إكلينيكي — ${escapeHtml(q.topic)}</b>`,
        ``,
        `❓ ${escapeHtml(q.question)}`,
        ``,
        `<b>A)</b> ${escapeHtml(q.options[0])}`,
        `<b>B)</b> ${escapeHtml(q.options[1])}`,
        `<b>C)</b> ${escapeHtml(q.options[2])}`,
        `<b>D)</b> ${escapeHtml(q.options[3])}`,
        ``,
        `👇 اختار الإجابة الصح (+15 XP):`
    ];
    return lines.join("\n");
}

async function serveQuizQuestion(ctx: any, topicHint?: string): Promise<void> {
    await ctx.replyWithChatAction("typing").catch(() => {});

    const question = await generateQuizQuestion(topicHint);
    const topicSlug = sanitizeTopicSlug(topicHint || question.topic);
    const keyboard = buildQuizKeyboard(question.correctIndex, topicSlug);

    const sent = await ctx.reply(formatQuizMessage(question), {
        parse_mode: "HTML",
        reply_markup: keyboard
    });

    if (sent?.chat?.id && sent?.message_id) {
        rememberQuizMeta(`${sent.chat.id}:${sent.message_id}`, {
            explanation: question.explanation,
            correctOptionText: question.options[question.correctIndex],
            topic: question.topic
        });
    }
}

/**
 * Registers `/quiz [topic]` and interactive flashcard callback handlers (`qans_*`, `quiz_next_*`).
 */
export function setupQuizCommands(bot: Bot): void {
    bot.command("quiz", async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) return;

        const topicArg = typeof ctx.match === "string" ? ctx.match.trim() : "";
        await serveQuizQuestion(ctx, topicArg || undefined);
    });

    bot.callbackQuery(/^qans_([0-3])_([0-3])_(.+)$/, async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) {
            await ctx
                .answerCallbackQuery({
                    text: "عذراً، هذا البوت خاص بدكتور ماركو فقط.",
                    show_alert: true
                })
                .catch(() => {});
            return;
        }

        const chosen = Number(ctx.match[1]);
        const correct = Number(ctx.match[2]);
        const safeSlug = sanitizeTopicSlug(ctx.match[3]);

        const chatId = ctx.callbackQuery?.message?.chat?.id;
        const messageId = ctx.callbackQuery?.message?.message_id;
        const msgKey = chatId && messageId ? `${chatId}:${messageId}` : null;

        if (msgKey && !markMessageAnswered(msgKey)) {
            await ctx
                .answerCallbackQuery({ text: "تمت الإجابة على هذا السؤال بالفعل!" })
                .catch(() => {});
            return;
        }

        // Clear inline buttons immediately to prevent XP spam on repeat taps
        let alreadyCleared = false;
        try {
            await ctx.editMessageReplyMarkup({
                reply_markup: { inline_keyboard: [] }
            });
        } catch (err: any) {
            const desc = String(err?.description || err?.message || "").toLowerCase();
            if (desc.includes("message is not modified")) {
                alreadyCleared = true;
            }
        }

        if (alreadyCleared) {
            await ctx
                .answerCallbackQuery({ text: "تمت الإجابة على هذا السؤال بالفعل!" })
                .catch(() => {});
            return;
        }

        const cached = msgKey ? quizMetaCache.get(msgKey) : undefined;
        const chosenLetter = OPTION_LETTERS[chosen];
        const correctLetter = OPTION_LETTERS[correct];
        const isCorrect = chosen === correct;

        if (isCorrect) {
            // Lazy require avoids eager Supabase initialization during unit tests.
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { addXpTransaction } = require("../db/gamification") as typeof import("../db/gamification");
            await addXpTransaction(userId, 15, "إجابة صحيحة في كويز إكلينيكي");

            await ctx
                .answerCallbackQuery({ text: "🎉 عاش يا دكتور! إجابة صح +15 XP" })
                .catch(() => {});
        } else {
            await ctx
                .answerCallbackQuery({ text: `❌ الإجابة الصح هي ${correctLetter}` })
                .catch(() => {});
        }

        const feedbackLines: string[] = isCorrect
            ? [
                  `✅ <b>عاش يا دكتور ماركو! إجابة صح (${chosenLetter}) 🎯</b>`,
                  `🏆 اتضافلك <b>+15 XP</b> في رصيدك!`
              ]
            : [
                  `❌ <b>قريبة يا دكتور!</b> اخترت (${chosenLetter})، والإجابة الصح هي <b>${correctLetter}</b>${
                      cached?.correctOptionText ? ` — ${escapeHtml(cached.correctOptionText)}` : ""
                  }.`
              ];

        if (cached?.explanation) {
            feedbackLines.push(``, `💡 <b>الخلاصة الإكلينيكية:</b> ${escapeHtml(cached.explanation)}`);
        }

        await ctx.reply(feedbackLines.join("\n"), {
            parse_mode: "HTML",
            reply_markup: {
                inline_keyboard: [
                    [{ text: "🎲 سؤال تاني", callback_data: `quiz_next_${safeSlug}` }]
                ]
            }
        });
    });

    bot.callbackQuery(/^quiz_next_(.*)$/, async (ctx) => {
        const userId = String(ctx.from?.id || "");
        if (!isAuthorizedAdmin(userId)) {
            await ctx
                .answerCallbackQuery({
                    text: "عذراً، هذا البوت خاص بدكتور ماركو فقط.",
                    show_alert: true
                })
                .catch(() => {});
            return;
        }

        await ctx
            .answerCallbackQuery({ text: "🎲 جاري تحضير سؤال جديد..." })
            .catch(() => {});

        const rawSlug = String(ctx.match[1] || "").trim();
        const nextTopic = !rawSlug || rawSlug === "general" ? undefined : rawSlug;
        await serveQuizQuestion(ctx, nextTopic);
    });
}
