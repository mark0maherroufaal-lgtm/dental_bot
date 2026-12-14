import { supabase } from "../supabase";

function withTimeout<T>(promise: PromiseLike<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout;
    const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Context DB timeout (${ms}ms)`)), ms);
    });
    return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() =>
        clearTimeout(timer)
    );
}

export async function addChatContext(
    telegramId: string,
    role: "user" | "model",
    content: string
) {
    try {
        await withTimeout(
            supabase.from("chat_context").insert([
                {
                    telegram_id: telegramId,
                    role,
                    content
                }
            ]),
            3000
        );
    } catch (e) {
        console.error("Failed to add chat context", e);
    }
}

export async function getChatContext(
    telegramId: string,
    limit: number = 8
): Promise<{ role: string; content: string }[]> {
    try {
        const { data, error } = await withTimeout(
            supabase
                .from("chat_context")
                .select("role, content")
                .eq("telegram_id", telegramId)
                .order("created_at", { ascending: false })
                .limit(limit),
            3000
        );

        if (error || !data) return [];
        return data.reverse();
    } catch (e) {
        return [];
    }
}
