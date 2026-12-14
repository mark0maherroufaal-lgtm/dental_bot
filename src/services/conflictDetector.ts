// src/services/conflictDetector.ts
// Time-overlap conflict detector against Dr. Marko's college schedule and active daily tasks

function parseHHMMToMinutes(raw?: string | null): number | null {
    if (!raw) return null;
    const match = String(raw)
        .trim()
        .match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
    if (!match) return null;

    const hours = parseInt(match[1], 10);
    const minutes = parseInt(match[2], 10);
    if (
        Number.isNaN(hours) ||
        Number.isNaN(minutes) ||
        hours < 0 ||
        hours > 23 ||
        minutes < 0 ||
        minutes > 59
    ) {
        return null;
    }

    return hours * 60 + minutes;
}

function intervalsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
    return aStart < bEnd && bStart < aEnd;
}

function shortTime(raw: string): string {
    return raw.trim().slice(0, 5);
}

export function detectTimeConflict(params: {
    targetTimeHHMM: string;
    durationMin?: number;
    daySchedule: Array<{
        course_name: string;
        start_time: string;
        end_time: string;
        session_type: string;
    }>;
    dayTasks: Array<{
        title: string;
        time?: string | null;
        status: string;
    }>;
}): {
    hasConflict: boolean;
    conflictSummary: string | null;
} {
    const targetStart = parseHHMMToMinutes(params.targetTimeHHMM);
    if (targetStart === null) {
        return { hasConflict: false, conflictSummary: null };
    }

    const duration =
        typeof params.durationMin === "number" && params.durationMin > 0
            ? params.durationMin
            : 30;
    const targetEnd = targetStart + duration;

    const conflicts: string[] = [];

    for (const session of params.daySchedule || []) {
        const sStart = parseHHMMToMinutes(session.start_time);
        const rawEnd = parseHHMMToMinutes(session.end_time);
        if (sStart === null) continue;
        const sEnd = rawEnd !== null && rawEnd > sStart ? rawEnd : sStart + 60;

        if (intervalsOverlap(targetStart, targetEnd, sStart, sEnd)) {
            conflicts.push(
                `جدول الكلية: ${session.course_name} (${shortTime(session.start_time)}-${shortTime(session.end_time)})`
            );
        }
    }

    for (const task of params.dayTasks || []) {
        const status = (task.status || "").toLowerCase();
        if (status === "completed" || status === "cancelled") {
            continue;
        }
        const tStart = parseHHMMToMinutes(task.time);
        if (tStart === null) continue;
        const tEnd = tStart + 30;

        if (intervalsOverlap(targetStart, targetEnd, tStart, tEnd)) {
            conflicts.push(`مهمة أخرى: ${task.title} (${shortTime(task.time || "")})`);
        }
    }

    if (conflicts.length === 0) {
        return { hasConflict: false, conflictSummary: null };
    }

    return {
        hasConflict: true,
        conflictSummary: conflicts.join(" | ")
    };
}
