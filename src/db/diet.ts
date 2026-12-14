// src/db/diet.ts
// Flexible Nutrition & Diet Coach Engine with 54-Item Egyptian Student Food Dictionary
// Zero-AI-token local parsing for Egyptian foods, duals, fractions, and gram scaling + safe offline AI fallback.

import { getCurrentDateStr } from "../core/timezone";

export type DietGoalMode = "flexible" | "cut" | "bulk" | "maintain";

export interface DietDbClient {
    from(table: string): any;
}

export interface EgyptianFoodItem {
    id: string;
    nameAr: string;
    aliases: string[];
    dualAliases?: string[];
    defaultUnit: string;
    defaultGrams: number;
    calories: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
}

export interface DietProfile {
    telegram_id: string;
    goal_mode: DietGoalMode;
    daily_calories_target: number;
    daily_protein_g_target: number;
    daily_carbs_g_target: number;
    daily_fat_g_target: number;
    daily_water_ml_target: number;
    weight_kg?: number | null;
    updated_at?: string;
}

export interface DietLogRow {
    id?: string;
    telegram_id: string;
    log_date: string;
    meal_type: string;
    meal_title: string;
    calories: number;
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    water_ml: number;
    source?: string;
    created_at?: string;
}

export interface MatchedFoodMacro {
    nameAr: string;
    quantity: number;
    unit: string;
    calories: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
}

export interface MealMacroEstimate {
    mealTitle: string;
    calories: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
    matchedItems: MatchedFoodMacro[];
    source: "local_dictionary" | "ai_fallback" | "heuristic_fallback";
}

export interface TodayDietSummary {
    dateStr: string;
    profile: DietProfile;
    logs: DietLogRow[];
    consumedCalories: number;
    consumedProteinG: number;
    consumedCarbsG: number;
    consumedFatG: number;
    consumedWaterMl: number;
    remainingCalories: number;
    remainingProteinG: number;
    remainingCarbsG: number;
    remainingFatG: number;
    remainingWaterMl: number;
    caloriesPercentage: number;
    proteinPercentage: number;
    waterPercentage: number;
}

export type EgyptianDietIntent =
    | { kind: "LOG_WATER"; waterMl: number }
    | { kind: "LOG_MEAL"; mealText: string; mealType?: string }
    | {
          kind: "SET_TARGETS";
          goalMode?: DietGoalMode;
          calories?: number;
          proteinG?: number;
          waterMl?: number;
      }
    | { kind: "SHOW_DIET" };

export const DIET_GOAL_PRESETS: Record<
    DietGoalMode,
    {
        daily_calories_target: number;
        daily_protein_g_target: number;
        daily_carbs_g_target: number;
        daily_fat_g_target: number;
        daily_water_ml_target: number;
    }
> = {
    flexible: {
        daily_calories_target: 2200,
        daily_protein_g_target: 140,
        daily_carbs_g_target: 220,
        daily_fat_g_target: 70,
        daily_water_ml_target: 3000
    },
    cut: {
        daily_calories_target: 1900,
        daily_protein_g_target: 150,
        daily_carbs_g_target: 170,
        daily_fat_g_target: 55,
        daily_water_ml_target: 3500
    },
    bulk: {
        daily_calories_target: 2800,
        daily_protein_g_target: 160,
        daily_carbs_g_target: 340,
        daily_fat_g_target: 85,
        daily_water_ml_target: 3500
    },
    maintain: {
        daily_calories_target: 2300,
        daily_protein_g_target: 135,
        daily_carbs_g_target: 245,
        daily_fat_g_target: 75,
        daily_water_ml_target: 3000
    }
};

/**
 * 54-Item Authentic Egyptian Student Food Macros Dictionary (0 AI tokens, instant local resolution).
 */
export const EGYPTIAN_FOOD_MACROS: EgyptianFoodItem[] = [
    // --- Breakfast & Dairy (12) ---
    {
        id: "boiled_egg",
        nameAr: "بيض مسلوق",
        aliases: ["بيض مسلوق", "بيضة مسلوقة", "بيضات", "بيضة", "بيضه", "بيض"],
        dualAliases: ["بيضتين مسلوقين", "بيضتين"],
        defaultUnit: "بيضة",
        defaultGrams: 50,
        calories: 75,
        proteinG: 6.5,
        carbsG: 0.5,
        fatG: 5
    },
    {
        id: "omelette",
        nameAr: "بيض أومليت",
        aliases: ["بيض أومليت", "بيض اومليت", "أومليت", "اومليت", "بيض مقلي", "عجة", "عجه"],
        defaultUnit: "طبق",
        defaultGrams: 120,
        calories: 210,
        proteinG: 13,
        carbsG: 2,
        fatG: 16
    },
    {
        id: "quraish_cheese",
        nameAr: "جبنة قريش",
        aliases: ["جبنة قريش", "جبنه قريش", "قريش"],
        defaultUnit: "100 جم",
        defaultGrams: 100,
        calories: 100,
        proteinG: 17,
        carbsG: 3,
        fatG: 2
    },
    {
        id: "feta_cheese",
        nameAr: "جبنة بيضاء / فيتا",
        aliases: ["جبنة بيضاء", "جبنه بيضا", "جبنة فيتا", "جبنه فيتا", "فيتا", "جبنة ثلاجة"],
        defaultUnit: "50 جم",
        defaultGrams: 50,
        calories: 130,
        proteinG: 7,
        carbsG: 2,
        fatG: 10
    },
    {
        id: "roumi_cheese",
        nameAr: "جبنة رومي",
        aliases: ["جبنة رومي", "جبنه رومي", "جبنة تركي", "جبنه تركي"],
        defaultUnit: "شريحتين",
        defaultGrams: 40,
        calories: 155,
        proteinG: 10,
        carbsG: 1,
        fatG: 12
    },
    {
        id: "foul_medames",
        nameAr: "فول مدمس",
        aliases: ["طبق فول", "فول مدمس", "فول بالزيت", "فول"],
        defaultUnit: "طبق",
        defaultGrams: 150,
        calories: 185,
        proteinG: 11,
        carbsG: 28,
        fatG: 3
    },
    {
        id: "taameya",
        nameAr: "طعمية / فلافل",
        aliases: ["قرص طعمية", "أقراص طعمية", "طعمية", "طعميه", "فلافل"],
        dualAliases: ["قرصين طعمية", "قرصين طعميه", "طعميتين"],
        defaultUnit: "قرص",
        defaultGrams: 35,
        calories: 95,
        proteinG: 4,
        carbsG: 9,
        fatG: 5
    },
    {
        id: "foul_sandwich",
        nameAr: "ساندوتش فول",
        aliases: ["ساندوتش فول", "سندوتش فول"],
        dualAliases: ["ساندوتشين فول", "سندوتشين فول"],
        defaultUnit: "ساندوتش",
        defaultGrams: 180,
        calories: 340,
        proteinG: 14,
        carbsG: 56,
        fatG: 6
    },
    {
        id: "taameya_sandwich",
        nameAr: "ساندوتش طعمية",
        aliases: ["ساندوتش طعمية", "سندوتش طعمية", "ساندوتش طعميه", "ساندوتش فلافل"],
        dualAliases: ["ساندوتشين طعمية", "ساندوتشين طعميه", "ساندوتشين فلافل"],
        defaultUnit: "ساندوتش",
        defaultGrams: 180,
        calories: 390,
        proteinG: 12,
        carbsG: 54,
        fatG: 13
    },
    {
        id: "yogurt",
        nameAr: "زبادي بلدي",
        aliases: ["علبة زبادي", "كوباية زبادي", "زبادي بلدي", "زبادي"],
        dualAliases: ["علبتين زبادي", "كوبايتين زبادي"],
        defaultUnit: "علبة",
        defaultGrams: 105,
        calories: 75,
        proteinG: 4.5,
        carbsG: 6,
        fatG: 3.5
    },
    {
        id: "greek_yogurt",
        nameAr: "زبادي يوناني",
        aliases: ["علبة زبادي يوناني", "زبادي يوناني"],
        dualAliases: ["علبتين زبادي يوناني"],
        defaultUnit: "علبة",
        defaultGrams: 150,
        calories: 120,
        proteinG: 14,
        carbsG: 6,
        fatG: 4
    },
    {
        id: "milk",
        nameAr: "لبن / حليب",
        aliases: ["كوباية لبن", "كوب لبن", "كوب حليب", "لبن", "حليب"],
        dualAliases: ["كوبايتين لبن", "كوبين لبن", "كوبين حليب"],
        defaultUnit: "كوب",
        defaultGrams: 240,
        calories: 145,
        proteinG: 8,
        carbsG: 12,
        fatG: 7.5
    },

    // --- Breads & Carbs (10) ---
    {
        id: "baladi_bread",
        nameAr: "عيش بلدي",
        aliases: ["رغيف عيش بلدي", "رغيف بلدي", "عيش بلدي", "أرغفة بلدي", "ارغفه بلدي", "رغيف"],
        dualAliases: ["رغيفين بلدي", "رغيفين عيش بلدي", "رغيفين"],
        defaultUnit: "رغيف",
        defaultGrams: 90,
        calories: 250,
        proteinG: 8,
        carbsG: 50,
        fatG: 1.5
    },
    {
        id: "fino_bread",
        nameAr: "عيش فينو",
        aliases: ["رغيف فينو", "عيش فينو", "فينو"],
        dualAliases: ["رغيفين فينو"],
        defaultUnit: "رغيف",
        defaultGrams: 65,
        calories: 185,
        proteinG: 5.5,
        carbsG: 35,
        fatG: 2.5
    },
    {
        id: "shami_bread",
        nameAr: "عيش شامي",
        aliases: ["رغيف شامي", "عيش شامي", "شامي"],
        dualAliases: ["رغيفين شامي"],
        defaultUnit: "رغيف",
        defaultGrams: 75,
        calories: 215,
        proteinG: 6.5,
        carbsG: 43,
        fatG: 1.5
    },
    {
        id: "toast",
        nameAr: "توست",
        aliases: ["شريحة توست", "توست بني", "توست أبيض", "توست"],
        dualAliases: ["شريحتين توست", "توستين"],
        defaultUnit: "شريحة",
        defaultGrams: 30,
        calories: 75,
        proteinG: 3,
        carbsG: 13,
        fatG: 1
    },
    {
        id: "rice",
        nameAr: "أرز مطبوخ",
        aliases: ["طبق رز", "طبق أرز", "أرز أبيض", "رز بشعرية", "أرز بسمتي", "رز بسمتي", "أرز", "ارز", "رز"],
        dualAliases: ["طبقين رز", "طبقين أرز"],
        defaultUnit: "طبق",
        defaultGrams: 200,
        calories: 260,
        proteinG: 5,
        carbsG: 56,
        fatG: 1
    },
    {
        id: "pasta",
        nameAr: "مكرونة",
        aliases: ["طبق مكرونة", "مكرونة بالصلصة", "مكرونة حمراء", "مكرونة", "مكرونه", "باستا"],
        dualAliases: ["طبقين مكرونة", "طبقين مكرونه"],
        defaultUnit: "طبق",
        defaultGrams: 200,
        calories: 290,
        proteinG: 10,
        carbsG: 56,
        fatG: 2.5
    },
    {
        id: "bechamel_pasta",
        nameAr: "مكرونة بشاميل",
        aliases: ["مكرونة بشاميل", "مكرونه بشاميل", "بشاميل"],
        defaultUnit: "قطعة",
        defaultGrams: 250,
        calories: 490,
        proteinG: 20,
        carbsG: 48,
        fatG: 24
    },
    {
        id: "oats",
        nameAr: "شوفان",
        aliases: ["طبق شوفان", "شوفان باللبن", "شوفان"],
        defaultUnit: "50 جم",
        defaultGrams: 50,
        calories: 190,
        proteinG: 6.5,
        carbsG: 33,
        fatG: 3.5
    },
    {
        id: "boiled_potato",
        nameAr: "بطاطس مسلوقة",
        aliases: ["بطاطس مسلوقة", "بطاطس مسلوقه", "بطاطس مهروسة", "بطاطس في الفرن", "بطاطا"],
        defaultUnit: "حبة متوسطة",
        defaultGrams: 150,
        calories: 130,
        proteinG: 3,
        carbsG: 30,
        fatG: 0.2
    },
    {
        id: "fried_potatoes",
        nameAr: "بطاطس محمرة / فرايز",
        aliases: ["بطاطس مقلية", "بطاطس محمرة", "بطاطس محمره", "فرايز", "بطاطس شيبسي"],
        defaultUnit: "طبق",
        defaultGrams: 120,
        calories: 340,
        proteinG: 4,
        carbsG: 42,
        fatG: 17
    },

    // --- Proteins: Chicken, Meat, Fish & Supplements (12) ---
    {
        id: "grilled_chicken_breast",
        nameAr: "صدر فراخ مشوي",
        aliases: [
            "صدر فراخ مشوي",
            "صدر فراخ مشوية",
            "صدور فراخ مشوية",
            "فراخ مشوية",
            "فراخ مشويه",
            "دجاج مشوي",
            "صدور فراخ",
            "صدر فراخ",
            "بانيه مشوي",
            "فراخ مسلوقة"
        ],
        dualAliases: ["صدرين فراخ مشوية", "صدرين فراخ مشوي", "صدرين فراخ"],
        defaultUnit: "صدر (150 جم)",
        defaultGrams: 150,
        calories: 248,
        proteinG: 45,
        carbsG: 0,
        fatG: 5.5
    },
    {
        id: "chicken_pane",
        nameAr: "فراخ بانيه مقلي",
        aliases: ["فراخ بانيه", "بانيه مقلي", "قطعة بانيه", "بانيه", "ستربس"],
        dualAliases: ["قطعتين بانيه"],
        defaultUnit: "قطعة",
        defaultGrams: 120,
        calories: 310,
        proteinG: 26,
        carbsG: 16,
        fatG: 15
    },
    {
        id: "chicken_thigh",
        nameAr: "ورك فراخ",
        aliases: ["ورك فراخ مشوي", "ورك فراخ", "أوراك فراخ", "دبابيس فراخ", "فراخ"],
        dualAliases: ["وركين فراخ"],
        defaultUnit: "ورك",
        defaultGrams: 150,
        calories: 295,
        proteinG: 34,
        carbsG: 0,
        fatG: 17
    },
    {
        id: "shish_tawook",
        nameAr: "شيش طاووق",
        aliases: ["شيش طاووق", "شيش طاوك"],
        defaultUnit: "150 جم",
        defaultGrams: 150,
        calories: 265,
        proteinG: 36,
        carbsG: 4,
        fatG: 11
    },
    {
        id: "kofta",
        nameAr: "كفتة مشوية",
        aliases: ["كفتة مشوية", "كفته مشويه", "كفتة", "كفته"],
        defaultUnit: "150 جم",
        defaultGrams: 150,
        calories: 340,
        proteinG: 28,
        carbsG: 4,
        fatG: 23
    },
    {
        id: "beef",
        nameAr: "لحمة مشوية / مسلوقة",
        aliases: ["لحمة مشوية", "لحمة مسلوقة", "لحم مشوي", "ستيك لحمة", "ستيك", "لحمة", "لحمه"],
        defaultUnit: "150 جم",
        defaultGrams: 150,
        calories: 315,
        proteinG: 38,
        carbsG: 0,
        fatG: 17
    },
    {
        id: "alexandrian_liver",
        nameAr: "كبدة إسكندراني",
        aliases: ["كبدة إسكندراني", "كبدة اسكندراني", "ساندوتش كبدة", "سندوتش كبدة", "كبدة", "كبده"],
        dualAliases: ["ساندوتشين كبدة", "ساندوتشين كبده"],
        defaultUnit: "150 جم",
        defaultGrams: 150,
        calories: 270,
        proteinG: 30,
        carbsG: 8,
        fatG: 12
    },
    {
        id: "sausage",
        nameAr: "سجق شرقي",
        aliases: ["ساندوتش سجق", "سجق شرقي", "سجق إسكندراني", "سجق"],
        dualAliases: ["ساندوتشين سجق"],
        defaultUnit: "120 جم",
        defaultGrams: 120,
        calories: 360,
        proteinG: 18,
        carbsG: 5,
        fatG: 29
    },
    {
        id: "tuna",
        nameAr: "تونة مصفاة",
        aliases: ["علبة تونة", "علبة تونه", "تونة دايت", "تونة", "تونه"],
        dualAliases: ["علبتين تونة", "علبتين تونه"],
        defaultUnit: "علبة",
        defaultGrams: 140,
        calories: 165,
        proteinG: 34,
        carbsG: 0,
        fatG: 2.5
    },
    {
        id: "grilled_fish",
        nameAr: "سمك مشوي",
        aliases: ["سمك بلطي مشوي", "سمك مشوي", "فيليه سمك مشوي", "سمك"],
        defaultUnit: "سمكة",
        defaultGrams: 180,
        calories: 235,
        proteinG: 38,
        carbsG: 0,
        fatG: 8
    },
    {
        id: "fried_fish",
        nameAr: "سمك مقلي",
        aliases: ["سمك بلطي مقلي", "سمك مقلي", "فيليه مقلي"],
        defaultUnit: "سمكة",
        defaultGrams: 180,
        calories: 370,
        proteinG: 34,
        carbsG: 14,
        fatG: 20
    },
    {
        id: "whey_protein",
        nameAr: "سكوب واي بروتين",
        aliases: ["سكوب واي بروتين", "واي بروتين", "سكوب بروتين", "بروتين شيك"],
        dualAliases: ["سكوبين واي بروتين", "سكوبين بروتين"],
        defaultUnit: "سكوب",
        defaultGrams: 30,
        calories: 120,
        proteinG: 24,
        carbsG: 3,
        fatG: 1.5
    },

    // --- Egyptian Street Food & Classics (10) ---
    {
        id: "koshary",
        nameAr: "كشري مصري",
        aliases: ["علبة كشري", "طبق كشري", "كشري مصري", "كشري", "كشرى"],
        defaultUnit: "علبة",
        defaultGrams: 350,
        calories: 560,
        proteinG: 18,
        carbsG: 96,
        fatG: 11
    },
    {
        id: "chicken_shawarma",
        nameAr: "شاورما فراخ",
        aliases: ["ساندوتش شاورما فراخ", "شاورما فراخ", "فتة شاورما فراخ", "شاورما"],
        dualAliases: ["ساندوتشين شاورما فراخ", "ساندوتشين شاورما"],
        defaultUnit: "ساندوتش",
        defaultGrams: 220,
        calories: 460,
        proteinG: 30,
        carbsG: 42,
        fatG: 18
    },
    {
        id: "beef_shawarma",
        nameAr: "شاورما لحمة",
        aliases: ["ساندوتش شاورما لحمة", "شاورما لحمة", "شاورما لحمه"],
        dualAliases: ["ساندوتشين شاورما لحمة"],
        defaultUnit: "ساندوتش",
        defaultGrams: 220,
        calories: 510,
        proteinG: 28,
        carbsG: 40,
        fatG: 25
    },
    {
        id: "hawawshi",
        nameAr: "حواوشي",
        aliases: ["رغيف حواوشي", "حواوشي إسكندراني", "حواوشي"],
        dualAliases: ["رغيفين حواوشي"],
        defaultUnit: "رغيف",
        defaultGrams: 200,
        calories: 520,
        proteinG: 24,
        carbsG: 44,
        fatG: 27
    },
    {
        id: "crepe",
        nameAr: "كريب فراخ",
        aliases: ["كريب فراخ", "كريب بانيه", "كريب شاورما", "كريب"],
        defaultUnit: "كريب",
        defaultGrams: 280,
        calories: 620,
        proteinG: 30,
        carbsG: 58,
        fatG: 28
    },
    {
        id: "burger",
        nameAr: "ساندوتش برجر",
        aliases: ["ساندوتش برجر", "تشيز برجر", "برجر لحمة", "برجر فراخ", "برجر"],
        defaultUnit: "ساندوتش",
        defaultGrams: 220,
        calories: 540,
        proteinG: 28,
        carbsG: 42,
        fatG: 28
    },
    {
        id: "pizza_slice",
        nameAr: "شريحة بيتزا",
        aliases: ["شريحة بيتزا", "مثلث بيتزا", "قطعة بيتزا", "بيتزا"],
        dualAliases: ["شريحتين بيتزا", "مثلثين بيتزا", "قطعتين بيتزا"],
        defaultUnit: "شريحة",
        defaultGrams: 110,
        calories: 285,
        proteinG: 12,
        carbsG: 34,
        fatG: 11
    },
    {
        id: "mahshi",
        nameAr: "محشي مشكل",
        aliases: ["طبق محشي", "محشي ورق عنب", "محشي كرنب", "محشي"],
        defaultUnit: "طبق",
        defaultGrams: 250,
        calories: 360,
        proteinG: 8,
        carbsG: 56,
        fatG: 11
    },
    {
        id: "molokhia",
        nameAr: "ملوخية",
        aliases: ["طبق ملوخية", "ملوخية", "ملوخيه"],
        defaultUnit: "طبق",
        defaultGrams: 200,
        calories: 120,
        proteinG: 5,
        carbsG: 10,
        fatG: 6
    },
    {
        id: "lentil_soup",
        nameAr: "شوربة عدس",
        aliases: ["شوربة عدس", "طبق عدس", "عدس أصفر", "عدس"],
        defaultUnit: "طبق",
        defaultGrams: 250,
        calories: 210,
        proteinG: 13,
        carbsG: 32,
        fatG: 3.5
    },

    // --- Salads, Fruits, Nuts & Drinks (10) ---
    {
        id: "green_salad",
        nameAr: "سلطة خضراء",
        aliases: ["طبق سلطة", "سلطة خضراء", "سلطة بلدي", "سلطة", "سلطه"],
        defaultUnit: "طبق",
        defaultGrams: 150,
        calories: 45,
        proteinG: 2,
        carbsG: 8,
        fatG: 0.5
    },
    {
        id: "banana",
        nameAr: "موز",
        aliases: ["موزة", "موزه", "موز"],
        dualAliases: ["موزتين"],
        defaultUnit: "ثمرة",
        defaultGrams: 120,
        calories: 105,
        proteinG: 1.3,
        carbsG: 27,
        fatG: 0.4
    },
    {
        id: "apple",
        nameAr: "تفاح",
        aliases: ["تفاحة", "تفاحه", "تفاح"],
        dualAliases: ["تفاحتين"],
        defaultUnit: "ثمرة",
        defaultGrams: 180,
        calories: 95,
        proteinG: 0.5,
        carbsG: 25,
        fatG: 0.3
    },
    {
        id: "dates",
        nameAr: "تمر / بلح",
        aliases: ["تمرات", "تمرة", "تمر", "بلح"],
        defaultUnit: "3 تمرات",
        defaultGrams: 24,
        calories: 70,
        proteinG: 0.6,
        carbsG: 18,
        fatG: 0.1
    },
    {
        id: "peanut_butter",
        nameAr: "فول سوداني / زبدة سوداني",
        aliases: ["زبدة فول سوداني", "زبدة سوداني", "فول سوداني", "سوداني"],
        defaultUnit: "ملعقتين (30 جم)",
        defaultGrams: 30,
        calories: 180,
        proteinG: 7.5,
        carbsG: 6,
        fatG: 15
    },
    {
        id: "nuts",
        nameAr: "لوز / مكسرات",
        aliases: ["حفنة مكسرات", "مكسرات", "لوز", "كاجو", "عين جمل"],
        defaultUnit: "30 جم",
        defaultGrams: 30,
        calories: 175,
        proteinG: 6,
        carbsG: 6,
        fatG: 15
    },
    {
        id: "tea_milk",
        nameAr: "شاي بلبن",
        aliases: ["شاي بلبن", "شاى بلبن", "كوباية شاي بلبن"],
        dualAliases: ["كوبايتين شاي بلبن"],
        defaultUnit: "كوب",
        defaultGrams: 240,
        calories: 90,
        proteinG: 3,
        carbsG: 12,
        fatG: 3
    },
    {
        id: "latte",
        nameAr: "نسكافيه / لاتيه",
        aliases: ["نسكافيه بلبن", "نسكافيه", "لاتيه", "كابتشينو", "قهوة بلبن", "آيس كوفي", "ايس كوفي"],
        defaultUnit: "كوب",
        defaultGrams: 240,
        calories: 130,
        proteinG: 6,
        carbsG: 14,
        fatG: 5
    },
    {
        id: "black_coffee",
        nameAr: "قهوة سادة / شاي",
        aliases: ["قهوة سادة", "قهوه ساده", "اسبريسو", "أمريكانو", "شاي سادة", "قهوة", "قهوه", "شاي"],
        defaultUnit: "فنجان",
        defaultGrams: 100,
        calories: 5,
        proteinG: 0,
        carbsG: 1,
        fatG: 0
    },
    {
        id: "fresh_juice",
        nameAr: "عصير فريش / قصب",
        aliases: ["عصير قصب", "عصير برتقال", "عصير مانجو", "عصير جوافة", "عصير"],
        dualAliases: ["كوبايتين عصير", "كوبين عصير"],
        defaultUnit: "كوب",
        defaultGrams: 250,
        calories: 140,
        proteinG: 1,
        carbsG: 34,
        fatG: 0.3
    }
];

function getDefaultClient(): DietDbClient {
    // Lazy require avoids loading Supabase env vars during offline unit tests.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require("../supabase") as { supabase: DietDbClient };
    return mod.supabase;
}

function round1(n: number): number {
    return Math.round(n * 10) / 10;
}

function normalizeDigits(text: string): string {
    return String(text || "")
        .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
        .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

function normalizeArabicForMatch(text: string): string {
    return normalizeDigits(text)
        .replace(/[\u064B-\u065F\u0670]/g, "") // strip tashkeel
        .replace(/[أإآٱ]/g, "ا")
        .replace(/ة/g, "ه")
        .replace(/ى/g, "ي")
        .replace(/[^\p{L}\p{N}.+,\s،]/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}

interface CompiledAlias {
    food: EgyptianFoodItem;
    normalizedAlias: string;
    intrinsicMultiplier: number;
}

const COMPILED_ALIASES: CompiledAlias[] = (() => {
    const list: CompiledAlias[] = [];
    for (const food of EGYPTIAN_FOOD_MACROS) {
        for (const a of food.dualAliases || []) {
            const norm = normalizeArabicForMatch(a);
            if (norm) {
                list.push({ food, normalizedAlias: norm, intrinsicMultiplier: 2 });
            }
        }
        for (const a of food.aliases) {
            const norm = normalizeArabicForMatch(a);
            if (norm) {
                list.push({ food, normalizedAlias: norm, intrinsicMultiplier: 1 });
            }
        }
    }
    // Longest alias first so "جبنه قريش" matches before "جبنه", "فراخ مشويه" before "فراخ"
    list.sort((a, b) => b.normalizedAlias.length - a.normalizedAlias.length);
    return list;
})();

const BOUNDARY_CHARS = new Set([" ", ",", "،", "+", "\t", "\n"]);

function isBoundaryBefore(text: string, idx: number): boolean {
    if (idx === 0) return true;
    const prev = text[idx - 1];
    if (BOUNDARY_CHARS.has(prev)) return true;
    // Allow attached Arabic conjunction "و" at a word boundary (e.g., "ورغيف", "ورز", "وسلطة", "وجبنة")
    if (prev === "و" && (idx === 1 || BOUNDARY_CHARS.has(text[idx - 2]))) {
        return true;
    }
    return false;
}

function isBoundaryAfter(text: string, endIdx: number): boolean {
    if (endIdx >= text.length) return true;
    return BOUNDARY_CHARS.has(text[endIdx]);
}

function parseLeadingQuantity(
    gapText: string,
    food: EgyptianFoodItem,
    intrinsicMultiplier: number
): { multiplier: number; displayQty: number; unit: string } {
    const cleanGap = gapText
        .replace(/^(?:[\s،,+]+|و(?=\s|$))/gu, "")
        .trim();

    if (!cleanGap) {
        return {
            multiplier: intrinsicMultiplier,
            displayQty: intrinsicMultiplier,
            unit: food.defaultUnit
        };
    }

    // 1. Gram scaling at end of gap: "150 جرام", "300 جم", "200g"
    const gramsMatch = cleanGap.match(
        /(?:^|\s|و)(\d+(?:\.\d+)?)\s*(?:جرام|غرام|جم|غ|g|gm|grams?)$/iu
    );
    if (gramsMatch) {
        const grams = Number(gramsMatch[1]);
        if (grams > 0 && food.defaultGrams > 0) {
            return {
                multiplier: grams / food.defaultGrams,
                displayQty: grams,
                unit: "جم"
            };
        }
    }

    // 2. Kilogram fractions at end of gap: "نص كيلو", "ربع كيلو", "كيلو"
    const kiloMatch = cleanGap.match(
        /(?:^|\s|و)(نص|نصف|ربع|\d+(?:\.\d+)?)?\s*كيلو$/iu
    );
    if (kiloMatch) {
        const prefix = (kiloMatch[1] || "").trim();
        let grams = 1000;
        if (prefix === "نص" || prefix === "نصف") grams = 500;
        else if (prefix === "ربع") grams = 250;
        else if (prefix && !isNaN(Number(prefix))) grams = Number(prefix) * 1000;

        if (grams > 0 && food.defaultGrams > 0) {
            return {
                multiplier: grams / food.defaultGrams,
                displayQty: grams,
                unit: "جم"
            };
        }
    }

    // If the matched alias itself was already a dual ("بيضتين", "رغيفين"), keep intrinsicMultiplier=2
    if (intrinsicMultiplier !== 1) {
        return {
            multiplier: intrinsicMultiplier,
            displayQty: intrinsicMultiplier,
            unit: food.defaultUnit
        };
    }

    // Strip a trailing optional counter noun if preceded by a number/word, or check dual counter nouns directly
    // Dual counter nouns right before food: "صدرين فراخ مشويه", "علبتين تونه", "كوبين لبن", "رغيفين عيش"
    if (
        /(?:^|\s|و)(?:صدرين|رغيفين|بيضتين|علبتين|كوبين|كوبايتين|طبقين|ساندوتشين|سندوتشين|قرصين|شريحتين|قطعتين|معلقتين|ملعقتين|سكوبين|وركين|اتنين|اثنين)$/iu.test(
            cleanGap
        )
    ) {
        return { multiplier: 2, displayQty: 2, unit: food.defaultUnit };
    }

    // Fractions right before food: "نص رغيف", "ربع فرخة"
    if (/(?:^|\s|و)(?:نص|نصف)(?:\s+(?:طبق|رغيف|علبه|كوب|كوبايه|ساندوتش|صدر))?$/iu.test(cleanGap)) {
        return { multiplier: 0.5, displayQty: 0.5, unit: food.defaultUnit };
    }
    if (/(?:^|\s|و)ربع(?:\s+(?:طبق|رغيف|علبه|كوب|كوبايه|ساندوتش|صدر))?$/iu.test(cleanGap)) {
        return { multiplier: 0.25, displayQty: 0.25, unit: food.defaultUnit };
    }

    // Arabic number words right before food (optionally followed by a unit word)
    const arabicWordNums: Array<[RegExp, number]> = [
        [/(?:^|\s|و)(?:تلات|تلاته|ثلاث|ثلاثه)(?:\s+\S+)?$/iu, 3],
        [/(?:^|\s|و)(?:اربع|اربعه)(?:\s+\S+)?$/iu, 4],
        [/(?:^|\s|و)(?:خمس|خمسه)(?:\s+\S+)?$/iu, 5],
        [/(?:^|\s|و)(?:ست|سته)(?:\s+\S+)?$/iu, 6],
        [/(?:^|\s|و)(?:سبع|سبعه)(?:\s+\S+)?$/iu, 7],
        [/(?:^|\s|و)(?:تمن|تمانيه|ثمانيه)(?:\s+\S+)?$/iu, 8]
    ];
    for (const [re, qty] of arabicWordNums) {
        if (re.test(cleanGap)) {
            return { multiplier: qty, displayQty: qty, unit: food.defaultUnit };
        }
    }

    // Explicit numeric quantity right before food (optionally followed by a counter word like "صدور", "اطباق", "شرايح")
    const numMatch = cleanGap.match(
        /(?:^|\s|و)(\d+(?:\.\d+)?)(?:\s+(?:صدور|ارغفه|علب|كوبايات|اكواب|اطباق|ساندوتشات|اقراص|شرايح|شرائح|قطع|معالق|ملاعق|سكوبات|اوراك))?$/iu
    );
    if (numMatch) {
        const qty = Number(numMatch[1]);
        if (qty > 0 && qty <= 20) {
            return { multiplier: qty, displayQty: qty, unit: food.defaultUnit };
        }
    }

    return { multiplier: 1, displayQty: 1, unit: food.defaultUnit };
}

/**
 * Estimates macros locally from the 54-item Egyptian Food Dictionary (0 AI tokens).
 * Returns `null` when no known Egyptian food is matched so the AI fallback can handle foreign/custom dishes.
 */
export function estimateEgyptianMealMacrosLocal(mealText: string): MealMacroEstimate | null {
    const norm = normalizeArabicForMatch(mealText);
    if (!norm) return null;

    const used = new Array<boolean>(norm.length).fill(false);
    const rawMatches: Array<{
        start: number;
        end: number;
        food: EgyptianFoodItem;
        intrinsicMultiplier: number;
    }> = [];

    for (const entry of COMPILED_ALIASES) {
        const alias = entry.normalizedAlias;
        let searchFrom = 0;

        while (searchFrom <= norm.length - alias.length) {
            const idx = norm.indexOf(alias, searchFrom);
            if (idx === -1) break;
            const end = idx + alias.length;

            const overlaps = used.slice(idx, end).some(Boolean);
            if (!overlaps && isBoundaryBefore(norm, idx) && isBoundaryAfter(norm, end)) {
                for (let k = idx; k < end; k++) {
                    used[k] = true;
                }
                rawMatches.push({
                    start: idx,
                    end,
                    food: entry.food,
                    intrinsicMultiplier: entry.intrinsicMultiplier
                });
            }
            searchFrom = idx + alias.length;
        }
    }

    if (rawMatches.length === 0) {
        return null;
    }

    // Sort left-to-right to read each item's immediately preceding quantity/weight cleanly
    rawMatches.sort((a, b) => a.start - b.start);

    const matchedItems: MatchedFoodMacro[] = [];
    let totalCalories = 0;
    let totalProtein = 0;
    let totalCarbs = 0;
    let totalFat = 0;

    let prevEnd = 0;
    for (const m of rawMatches) {
        const gap = norm.slice(prevEnd, m.start);
        const { multiplier, displayQty, unit } = parseLeadingQuantity(
            gap,
            m.food,
            m.intrinsicMultiplier
        );
        prevEnd = m.end;

        const calories = Math.round(m.food.calories * multiplier);
        const proteinG = round1(m.food.proteinG * multiplier);
        const carbsG = round1(m.food.carbsG * multiplier);
        const fatG = round1(m.food.fatG * multiplier);

        totalCalories += calories;
        totalProtein += proteinG;
        totalCarbs += carbsG;
        totalFat += fatG;

        matchedItems.push({
            nameAr: m.food.nameAr,
            quantity: round1(displayQty),
            unit,
            calories,
            proteinG,
            carbsG,
            fatG
        });
    }

    return {
        mealTitle: String(mealText || "").trim(),
        calories: Math.round(totalCalories),
        proteinG: round1(totalProtein),
        carbsG: round1(totalCarbs),
        fatG: round1(totalFat),
        matchedItems,
        source: "local_dictionary"
    };
}

function hasAnyAiKeyConfigured(): boolean {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
        return false;
    }
    return Boolean(
        process.env.GEMINI_API_KEY ||
            process.env.GEMINI_API_KEYS ||
            process.env.GROQ_API_KEY ||
            process.env.GROQ_API_KEYS ||
            process.env.CEREBRAS_API_KEY ||
            process.env.CEREBRAS_API_KEYS ||
            process.env.GITHUB_MODELS_TOKEN ||
            process.env.GITHUB_MODELS_TOKENS ||
            process.env.OPENROUTER_API_KEY ||
            process.env.OPENROUTER_API_KEYS
    );
}

/**
 * Estimates meal macros: tries 0-token local Egyptian dictionary first,
 * then falls back to AI JSON estimation if API keys exist, and safely degrades to a balanced heuristic offline.
 */
export async function estimateMealMacrosWithFallback(
    mealText: string
): Promise<MealMacroEstimate> {
    const local = estimateEgyptianMealMacrosLocal(mealText);
    if (local) {
        return local;
    }

    const cleanTitle = String(mealText || "").trim() || "وجبة";

    if (hasAnyAiKeyConfigured()) {
        try {
            // Lazy require keeps unit tests 100% zero-env / zero-network.
            // eslint-disable-next-line @typescript-eslint/no-var-requires
            const { chatGemini } = require("../gemini") as {
                chatGemini: (
                    prompt: string,
                    history?: any[],
                    systemInstruction?: string
                ) => Promise<string>;
            };

            const prompt = `قدّر السعرات والماكروز للوجبة التالية بدقة. أرجع JSON فقط بدون أي نص إضافي بهذا الشكل:
{"mealTitle":"...","calories":450,"proteinG":25,"carbsG":50,"fatG":15}
الوجبة: ${cleanTitle}`;

            const raw = await Promise.race([
                chatGemini(prompt, [], "You are a precise Egyptian nutritionist. Output valid JSON only."),
                new Promise<string>((_, reject) =>
                    setTimeout(() => reject(new Error("Diet AI timeout")), 6000)
                )
            ]);

            const jsonMatch = String(raw || "").match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                const parsed = JSON.parse(jsonMatch[0]);
                const calories = Math.round(Number(parsed.calories) || 0);
                const proteinG = round1(Number(parsed.proteinG) || 0);
                const carbsG = round1(Number(parsed.carbsG) || 0);
                const fatG = round1(Number(parsed.fatG) || 0);
                if (calories > 0) {
                    return {
                        mealTitle: String(parsed.mealTitle || cleanTitle).trim(),
                        calories,
                        proteinG: Math.max(1, proteinG),
                        carbsG: Math.max(0, carbsG),
                        fatG: Math.max(0, fatG),
                        matchedItems: [],
                        source: "ai_fallback"
                    };
                }
            }
        } catch (err: any) {
            console.warn("[diet] AI fallback failed, using heuristic:", err?.message || err);
        }
    }

    // Safe deterministic offline fallback
    return {
        mealTitle: cleanTitle,
        calories: 420,
        proteinG: 22,
        carbsG: 48,
        fatG: 14,
        matchedItems: [],
        source: "heuristic_fallback"
    };
}

/**
 * Parses Egyptian Arabic diet intents: water intake, meal logging, goal/target updates, and daily summary queries.
 */
export function parseEgyptianDietIntent(text: string): EgyptianDietIntent | null {
    const trimmed = String(text || "").trim();
    if (!trimmed) return null;

    const norm = normalizeArabicForMatch(trimmed);
    const digitsNorm = normalizeDigits(trimmed).replace(/\s+/g, " ").trim();

    // 1. Water intake: "شربت نص لتر ميه", "شربت 500 مل ميه", "شربت كوبايتين ميه", "شربت 3 كوبايات مياه"
    if (/(?:ميه|مياه|ماء)/u.test(norm) && /(?:شربت|اشرب|سجل|زود)/u.test(norm)) {
        // Explicit milliliters: "500 مل ميه"
        const mlMatch = norm.match(/(\d+(?:\.\d+)?)\s*(?:مل|مللي|ملي|ml)/iu);
        if (mlMatch) {
            return { kind: "LOG_WATER", waterMl: Math.round(Number(mlMatch[1])) };
        }

        // Liters: "نص لتر", "ربع لتر", "لتر ونص", "1.5 لتر", "لترين", "لتر"
        if (/لتر\s+ونص/u.test(norm)) {
            return { kind: "LOG_WATER", waterMl: 1500 };
        }
        if (/نص\s+لتر|نصف\s+لتر/u.test(norm)) {
            return { kind: "LOG_WATER", waterMl: 500 };
        }
        if (/ربع\s+لتر/u.test(norm)) {
            return { kind: "LOG_WATER", waterMl: 250 };
        }
        if (/لترين/u.test(norm)) {
            return { kind: "LOG_WATER", waterMl: 2000 };
        }
        const literNum = norm.match(/(\d+(?:\.\d+)?)\s*لتر/u);
        if (literNum) {
            return { kind: "LOG_WATER", waterMl: Math.round(Number(literNum[1]) * 1000) };
        }
        if (/(?:^|\s)لتر(?:\s|$)/u.test(norm)) {
            return { kind: "LOG_WATER", waterMl: 1000 };
        }

        // Cups: "كوبايتين", "كوبين", "3 كوبايات", "كوبايه"
        if (/(?:كوبايتين|كوبين)/u.test(norm)) {
            return { kind: "LOG_WATER", waterMl: 500 };
        }
        const cupNum = norm.match(/(\d+(?:\.\d+)?)\s*(?:كوبايات|اكواب|كوبايه|كوب)/u);
        if (cupNum) {
            return { kind: "LOG_WATER", waterMl: Math.round(Number(cupNum[1]) * 250) };
        }
        if (/(?:تلات|تلاته|ثلاث|ثلاثه)\s*(?:كوبايات|اكواب)/u.test(norm)) {
            return { kind: "LOG_WATER", waterMl: 750 };
        }
        if (/(?:اربع|اربعه)\s*(?:كوبايات|اكواب)/u.test(norm)) {
            return { kind: "LOG_WATER", waterMl: 1000 };
        }
        if (/(?:كوبايه|كوب)/u.test(norm)) {
            return { kind: "LOG_WATER", waterMl: 250 };
        }

        return { kind: "LOG_WATER", waterMl: 250 };
    }

    // 2. Diet mode presets: "نظام تنشيف", "نظام تضخيم", "نظام تثبيت", "نظام مرن"
    if (/^(?:نظام|مود|هدف|دايت)\s+(?:تنشيف|التنشيف|دايت|تخسيس|cut)$/iu.test(norm)) {
        return { kind: "SET_TARGETS", goalMode: "cut" };
    }
    if (/^(?:نظام|مود|هدف|دايت)\s+(?:تضخيم|التضخيم|زيادة\s+وزن|زياده\s+وزن|bulk)$/iu.test(norm)) {
        return { kind: "SET_TARGETS", goalMode: "bulk" };
    }
    if (/^(?:نظام|مود|هدف|دايت)\s+(?:تثبيت|التثبيت|ثبات|محافظه|maintain)$/iu.test(norm)) {
        return { kind: "SET_TARGETS", goalMode: "maintain" };
    }
    if (/^(?:نظام|مود|هدف|دايت)\s+(?:مرن|المرن|عادي|flexible)$/iu.test(norm)) {
        return { kind: "SET_TARGETS", goalMode: "flexible" };
    }

    // 3. Custom numeric targets: "هدفي الغذائي 2000 سعر و 150 بروتين"
    if (/(?:هدفي|هدف|تارجت|سعراتي\s+اليوميه|خلّي|خلي|اضبط|حدد)/u.test(norm) && /(?:سعر|كالوري|بروتين)/u.test(norm)) {
        const calMatch = norm.match(/(\d{3,4})\s*(?:سعر|سعره|كالوري|kcal)/iu);
        const protMatch = norm.match(/(\d{2,3})\s*(?:جم|جرام|g)?\s*بروتين/iu);
        const waterMatch = norm.match(/(\d{3,4})\s*(?:مل|ml)\s*(?:ميه|مياه)/iu);

        if (calMatch || protMatch || waterMatch) {
            const intent: Extract<EgyptianDietIntent, { kind: "SET_TARGETS" }> = {
                kind: "SET_TARGETS"
            };
            if (calMatch) intent.calories = parseInt(calMatch[1], 10);
            if (protMatch) intent.proteinG = parseInt(protMatch[1], 10);
            if (waterMatch) intent.waterMl = parseInt(waterMatch[1], 10);
            return intent;
        }
    }

    // 4. Show diet summary: "سعراتي النهارده", "فاضلي كام بروتين", "الدايت"
    if (
        /^(?:سعراتي(?:\s+النهارده|\s+اليوم)?|فاضلي\s+كام\s+(?:بروتين|سعر|سعرات|كالوري|ميه|مياه)|باقيلي\s+كام\s+(?:بروتين|سعر|سعرات|ميه)|اكلت\s+كام\s+(?:سعر|سعرات|بروتين)(?:\s+النهارده)?|شربت\s+كام\s+(?:ميه|مياه)(?:\s+النهارده)?|الدايت|دايتي|تقرير\s+الدايت|ملخص\s+الدايت|ماكروز\s+النهارده)\s*[؟?]*$/iu.test(
            norm
        )
    ) {
        return { kind: "SHOW_DIET" };
    }

    // 5. Meal logging triggers: "فطرت بيضتين ونص رغيف بلدي", "اتغديت ...", "اتعشيت ...", "أكلت ..."
    const mealTriggerMatch = digitsNorm.match(
        /^(فطرت|اتغديت|اتعشيت|أكلت|اكلت|كلت|سجل\s+وجبة|سجل\s+وجبه|وجبتي|فطاري|غدايا|عشايا)\s+(.+)$/iu
    );
    if (mealTriggerMatch && mealTriggerMatch[2].trim().length >= 2) {
        const verb = mealTriggerMatch[1];
        let mealType = "meal";
        if (/فطر|فطار/u.test(verb)) mealType = "breakfast";
        else if (/غد/u.test(verb)) mealType = "lunch";
        else if (/عش/u.test(verb)) mealType = "dinner";

        return {
            kind: "LOG_MEAL",
            mealText: digitsNorm,
            mealType
        };
    }

    return null;
}

function normalizeProfileRow(row: any, telegramId: string): DietProfile {
    const mode = (row?.goal_mode || "flexible") as DietGoalMode;
    const preset = DIET_GOAL_PRESETS[mode] || DIET_GOAL_PRESETS.flexible;
    return {
        telegram_id: String(row?.telegram_id || telegramId),
        goal_mode: mode,
        daily_calories_target: Number(row?.daily_calories_target) || preset.daily_calories_target,
        daily_protein_g_target: Number(row?.daily_protein_g_target) || preset.daily_protein_g_target,
        daily_carbs_g_target: Number(row?.daily_carbs_g_target) || preset.daily_carbs_g_target,
        daily_fat_g_target: Number(row?.daily_fat_g_target) || preset.daily_fat_g_target,
        daily_water_ml_target: Number(row?.daily_water_ml_target) || preset.daily_water_ml_target,
        weight_kg: row?.weight_kg !== undefined && row?.weight_kg !== null ? Number(row.weight_kg) : null,
        updated_at: row?.updated_at
    };
}

function normalizeDietLogRow(row: any): DietLogRow {
    return {
        id: row.id,
        telegram_id: String(row.telegram_id || ""),
        log_date: String(row.log_date || getCurrentDateStr()).slice(0, 10),
        meal_type: String(row.meal_type || "meal"),
        meal_title: String(row.meal_title || ""),
        calories: Number(row.calories) || 0,
        protein_g: Number(row.protein_g) || 0,
        carbs_g: Number(row.carbs_g) || 0,
        fat_g: Number(row.fat_g) || 0,
        water_ml: Number(row.water_ml) || 0,
        source: row.source || "chat",
        created_at: row.created_at
    };
}

/**
 * Fetches or creates the user's flexible nutrition profile (defaults to 'flexible').
 */
export async function getOrCreateDietProfile(
    telegramId: string,
    client?: DietDbClient
): Promise<DietProfile> {
    const cleanId = String(telegramId || "").trim();
    const db = client ?? getDefaultClient();

    const { data: existing } = await db
        .from("diet_profiles")
        .select("*")
        .eq("telegram_id", cleanId)
        .maybeSingle();

    if (existing) {
        return normalizeProfileRow(existing, cleanId);
    }

    const preset = DIET_GOAL_PRESETS.flexible;
    const defaultPayload = {
        telegram_id: cleanId,
        goal_mode: "flexible" as DietGoalMode,
        ...preset,
        updated_at: new Date().toISOString()
    };

    const { data: created } = await db
        .from("diet_profiles")
        .upsert(defaultPayload, { onConflict: "telegram_id" })
        .select("*")
        .single();

    return normalizeProfileRow(created || defaultPayload, cleanId);
}

/**
 * Updates diet goal mode preset (cut/bulk/maintain/flexible) and/or custom calorie/macro/water targets.
 */
export async function updateDietTargets(
    telegramId: string,
    patch: {
        goalMode?: DietGoalMode;
        calories?: number;
        proteinG?: number;
        carbsG?: number;
        fatG?: number;
        waterMl?: number;
        weightKg?: number;
    },
    client?: DietDbClient
): Promise<DietProfile> {
    const cleanId = String(telegramId || "").trim();
    const db = client ?? getDefaultClient();

    const current = await getOrCreateDietProfile(cleanId, db);
    const nextMode: DietGoalMode = patch.goalMode || current.goal_mode;
    const baseTargets = patch.goalMode
        ? DIET_GOAL_PRESETS[patch.goalMode] || DIET_GOAL_PRESETS.flexible
        : {
              daily_calories_target: current.daily_calories_target,
              daily_protein_g_target: current.daily_protein_g_target,
              daily_carbs_g_target: current.daily_carbs_g_target,
              daily_fat_g_target: current.daily_fat_g_target,
              daily_water_ml_target: current.daily_water_ml_target
          };

    const payload = {
        telegram_id: cleanId,
        goal_mode: nextMode,
        daily_calories_target:
            patch.calories && patch.calories > 0
                ? Math.round(patch.calories)
                : baseTargets.daily_calories_target,
        daily_protein_g_target:
            patch.proteinG && patch.proteinG > 0
                ? Math.round(patch.proteinG)
                : baseTargets.daily_protein_g_target,
        daily_carbs_g_target:
            patch.carbsG && patch.carbsG > 0
                ? Math.round(patch.carbsG)
                : baseTargets.daily_carbs_g_target,
        daily_fat_g_target:
            patch.fatG && patch.fatG > 0
                ? Math.round(patch.fatG)
                : baseTargets.daily_fat_g_target,
        daily_water_ml_target:
            patch.waterMl && patch.waterMl > 0
                ? Math.round(patch.waterMl)
                : baseTargets.daily_water_ml_target,
        weight_kg: patch.weightKg !== undefined ? patch.weightKg : current.weight_kg ?? null,
        updated_at: new Date().toISOString()
    };

    const { data } = await db
        .from("diet_profiles")
        .upsert(payload, { onConflict: "telegram_id" })
        .select("*")
        .single();

    return normalizeProfileRow(data || payload, cleanId);
}

/**
 * Logs a meal entry into `diet_logs` for the specified (or current Cairo) date.
 */
export async function logMealEntry(
    telegramId: string,
    entry: {
        mealTitle: string;
        calories: number;
        proteinG: number;
        carbsG?: number;
        fatG?: number;
        mealType?: string;
        logDate?: string;
        source?: string;
    },
    client?: DietDbClient
): Promise<DietLogRow | null> {
    const cleanId = String(telegramId || "").trim();
    if (!cleanId) return null;

    try {
        const db = client ?? getDefaultClient();
        const payload = {
            telegram_id: cleanId,
            log_date: (entry.logDate || getCurrentDateStr()).slice(0, 10),
            meal_type: entry.mealType || "meal",
            meal_title: String(entry.mealTitle || "وجبة").trim(),
            calories: Math.max(0, Math.round(Number(entry.calories) || 0)),
            protein_g: Math.max(0, round1(Number(entry.proteinG) || 0)),
            carbs_g: Math.max(0, round1(Number(entry.carbsG) || 0)),
            fat_g: Math.max(0, round1(Number(entry.fatG) || 0)),
            water_ml: 0,
            source: entry.source || "chat"
        };

        const { data, error } = await db
            .from("diet_logs")
            .insert([payload])
            .select("*")
            .single();

        if (error || !data) {
            console.error("[diet] logMealEntry error:", error);
            return null;
        }
        return normalizeDietLogRow(data);
    } catch (err: any) {
        console.error("[diet] logMealEntry exception:", err?.message || err);
        return null;
    }
}

/**
 * Logs water intake in milliliters into `diet_logs`.
 */
export async function logWaterIntake(
    telegramId: string,
    waterMl: number,
    logDate?: string,
    client?: DietDbClient
): Promise<DietLogRow | null> {
    const cleanId = String(telegramId || "").trim();
    const ml = Math.round(Number(waterMl) || 0);
    if (!cleanId || ml <= 0) return null;

    try {
        const db = client ?? getDefaultClient();
        const payload = {
            telegram_id: cleanId,
            log_date: (logDate || getCurrentDateStr()).slice(0, 10),
            meal_type: "water",
            meal_title: `💧 ميه (${ml} مل)`,
            calories: 0,
            protein_g: 0,
            carbs_g: 0,
            fat_g: 0,
            water_ml: ml,
            source: "chat"
        };

        const { data, error } = await db
            .from("diet_logs")
            .insert([payload])
            .select("*")
            .single();

        if (error || !data) {
            console.error("[diet] logWaterIntake error:", error);
            return null;
        }
        return normalizeDietLogRow(data);
    } catch (err: any) {
        console.error("[diet] logWaterIntake exception:", err?.message || err);
        return null;
    }
}

/**
 * Deletes a diet log row owned by `telegramId`.
 */
export async function deleteDietLogById(
    id: string,
    telegramId: string,
    client?: DietDbClient
): Promise<boolean> {
    const cleanId = String(id || "").trim();
    const cleanUser = String(telegramId || "").trim();
    if (!cleanId || !cleanUser) return false;

    try {
        const db = client ?? getDefaultClient();
        const { data, error } = await db
            .from("diet_logs")
            .delete()
            .eq("id", cleanId)
            .eq("telegram_id", cleanUser)
            .select("id");

        if (error) {
            console.error("[diet] deleteDietLogById error:", error);
            return false;
        }
        if (Array.isArray(data)) {
            return data.length > 0;
        }
        return true;
    } catch (err: any) {
        console.error("[diet] deleteDietLogById exception:", err?.message || err);
        return false;
    }
}

/**
 * Summarizes today's (Africa/Cairo) calories, protein, carbs, fat, and water against the user's targets.
 */
export async function getTodayDietSummary(
    telegramId: string,
    client?: DietDbClient,
    dateStr?: string
): Promise<TodayDietSummary> {
    const cleanId = String(telegramId || "").trim();
    const targetDate = (dateStr || getCurrentDateStr()).slice(0, 10);
    const db = client ?? getDefaultClient();

    const [profile, logsRes] = await Promise.all([
        getOrCreateDietProfile(cleanId, db),
        db
            .from("diet_logs")
            .select("*")
            .eq("telegram_id", cleanId)
            .eq("log_date", targetDate)
            .order("created_at", { ascending: true })
    ]);

    const logs: DietLogRow[] = Array.isArray(logsRes?.data)
        ? logsRes.data.map(normalizeDietLogRow)
        : [];

    let consumedCalories = 0;
    let consumedProteinG = 0;
    let consumedCarbsG = 0;
    let consumedFatG = 0;
    let consumedWaterMl = 0;

    for (const row of logs) {
        consumedCalories += row.calories;
        consumedProteinG += row.protein_g;
        consumedCarbsG += row.carbs_g;
        consumedFatG += row.fat_g;
        consumedWaterMl += row.water_ml;
    }

    consumedCalories = Math.round(consumedCalories);
    consumedProteinG = round1(consumedProteinG);
    consumedCarbsG = round1(consumedCarbsG);
    consumedFatG = round1(consumedFatG);
    consumedWaterMl = Math.round(consumedWaterMl);

    const remainingCalories = profile.daily_calories_target - consumedCalories;
    const remainingProteinG = round1(profile.daily_protein_g_target - consumedProteinG);
    const remainingCarbsG = round1(profile.daily_carbs_g_target - consumedCarbsG);
    const remainingFatG = round1(profile.daily_fat_g_target - consumedFatG);
    const remainingWaterMl = profile.daily_water_ml_target - consumedWaterMl;

    const caloriesPercentage =
        profile.daily_calories_target > 0
            ? Math.round((consumedCalories / profile.daily_calories_target) * 100)
            : 0;
    const proteinPercentage =
        profile.daily_protein_g_target > 0
            ? Math.round((consumedProteinG / profile.daily_protein_g_target) * 100)
            : 0;
    const waterPercentage =
        profile.daily_water_ml_target > 0
            ? Math.round((consumedWaterMl / profile.daily_water_ml_target) * 100)
            : 0;

    return {
        dateStr: targetDate,
        profile,
        logs,
        consumedCalories,
        consumedProteinG,
        consumedCarbsG,
        consumedFatG,
        consumedWaterMl,
        remainingCalories,
        remainingProteinG,
        remainingCarbsG,
        remainingFatG,
        remainingWaterMl,
        caloriesPercentage,
        proteinPercentage,
        waterPercentage
    };
}
