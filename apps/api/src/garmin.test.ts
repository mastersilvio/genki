import { expect, test } from "bun:test";
import { GarminClient } from "./garmin-client";
import {
  garminEncryptionKey,
  openGarminValue,
  sealGarminValue,
} from "./garmin-crypto";
import { normalizeGarmin } from "./garmin-normalize";

test("Garmin exchanges the key for a plain-text JWT and respects its expiration", async () => {
  const expiration = Math.floor(Date.now() / 1000) + 3600;
  const payload = Buffer.from(JSON.stringify({ exp: expiration })).toString(
    "base64url",
  );
  const jwt = `e30.${payload}.c2ln`;
  const client = new GarminClient((async (url, options) => {
    expect(String(url)).toBe(
      "https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token",
    );
    expect(options?.method).toBe("POST");
    const headers = new Headers(options?.headers);
    expect(headers.get("Accept")).toBe("*/*");
    expect(headers.get("Authorization")).toBe("ApiKey synthetic-key");
    return new Response(jwt, { headers: { "Content-Type": "text/plain" } });
  }) as typeof fetch);
  expect(await client.token("synthetic-key")).toEqual({
    token: jwt,
    expiresAt: new Date(expiration * 1000),
  });
});

test("Garmin maps measurements, estimated sleep and activity summaries", () => {
  const { measurements, workouts } = normalizeGarmin({
    summaries: [
      {
        calendarDate: "2026-11-30",
        movement: { steps: { value: 0 } },
        heartRate: { restingValue: 53 },
      },
    ],
    sleep: [
      {
        calendarDate: "2026-11-30",
        sleepTimeSeconds: 25200,
        sleepEndTimestampGMT: "2026-11-30 10:01:00",
      },
    ],
    activities: [
      {
        activityId: 12,
        activityName: "Corrida",
        activityType: { typeKey: "running" },
        startTimeGMT: "2026-11-30 12:01:00",
        distance: 5012.5,
      },
    ],
  });
  expect(
    measurements.map(({ metric, value, sourceType }) => [
      metric,
      value,
      sourceType,
    ]),
  ).toEqual([
    ["steps", "0", "measured"],
    ["resting_heart_rate", "53", "estimated"],
    ["sleep_duration", "25200", "estimated"],
  ]);
  expect(workouts[0]).toMatchObject({
    externalId: "12",
    startedAt: new Date("2026-11-30T12:01:00Z"),
    distanceMeters: "5012.5",
  });
});

test("Garmin secrets are sealed for their purpose and owner", () => {
  const key = Buffer.alloc(32, 7);
  expect(garminEncryptionKey("change-me")).toBeNull();
  const sealed = sealGarminValue(key, "key:user", "synthetic-key");
  expect(sealed).not.toContain("synthetic-key");
  expect(openGarminValue(key, "key:user", sealed)).toBe("synthetic-key");
  expect(() => openGarminValue(key, "token:user", sealed)).toThrow();
});
