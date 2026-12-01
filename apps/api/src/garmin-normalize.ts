import {
  type GarminData,
  invalidGarminResponse,
  object,
} from "./garmin-client";

export const garminMetrics = {
  steps: { name: "Passos", unit: "count", category: "activity" },
  resting_heart_rate: {
    name: "Frequência cardíaca em repouso",
    unit: "bpm",
    category: "vital",
  },
  sleep_duration: {
    name: "Duração do sono",
    unit: "seconds",
    category: "sleep",
  },
} as const;

type Metric = keyof typeof garminMetrics;

export function shiftDay(day: string, days: number) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function gmt(value: unknown) {
  if (typeof value !== "string" || !value) return null;
  const timestamp = value.replace(" ", "T");
  const date = new Date(
    /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp) ? timestamp : `${timestamp}Z`,
  );
  return Number.isFinite(date.getTime()) ? date : null;
}

function decimal(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? String(value)
    : null;
}

export function normalizeGarmin(data: GarminData) {
  const measurements = new Map<
    string,
    {
      metric: Metric;
      day: string;
      measuredAt: Date;
      value: string;
      sourceType: "measured" | "estimated";
    }
  >();
  const add = (
    metric: Metric,
    day: unknown,
    timestamp: unknown,
    input: unknown,
  ) => {
    if (!isDay(day)) throw invalidGarminResponse();
    const value = decimal(input);
    if (value === null || (metric === "resting_heart_rate" && value === "0"))
      return;
    measurements.set(`${metric}:${day}`, {
      metric,
      day,
      // A UTC midnight marker represents the calendar day when no instant is supplied.
      measuredAt: gmt(timestamp) ?? new Date(`${day}T00:00:00Z`),
      value,
      sourceType: metric === "steps" ? "measured" : "estimated",
    });
  };
  for (const row of data.summaries) {
    const timestamp = object(row.wellnessChronology).endTimestampGmt;
    add(
      "steps",
      row.calendarDate,
      timestamp,
      object(object(row.movement).steps).value,
    );
    add(
      "resting_heart_rate",
      row.calendarDate,
      timestamp,
      object(row.heartRate).restingValue,
    );
  }
  for (const row of data.sleep)
    add(
      "sleep_duration",
      row.calendarDate,
      row.sleepEndTimestampGMT,
      row.sleepTimeSeconds,
    );

  const workouts = data.activities.map((row) => {
    const startedAt = gmt(row.startTimeGMT);
    if (
      !startedAt ||
      typeof row.activityId !== "number" ||
      !Number.isSafeInteger(row.activityId)
    )
      throw invalidGarminResponse();
    const type = object(row.activityType).typeKey;
    return {
      externalId: String(row.activityId),
      name:
        typeof row.activityName === "string" && row.activityName
          ? row.activityName
          : "Atividade",
      workoutType: typeof type === "string" ? type : "unknown",
      startedAt,
      durationSeconds: decimal(row.duration),
      distanceMeters: decimal(row.distance),
    };
  });
  return { measurements: [...measurements.values()], workouts };
}
