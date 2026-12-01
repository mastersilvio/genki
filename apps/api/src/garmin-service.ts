import { createHash } from "node:crypto";
import { loadEnvironment } from "@genki/config";
import { db, schema } from "@genki/database";
import { and, desc, eq, sql } from "drizzle-orm";
import { GarminClient, GarminError } from "./garmin-client";
import {
  garminEncryptionKey,
  openGarminValue,
  sealGarminValue,
} from "./garmin-crypto";
import {
  garminMetrics,
  isDay,
  normalizeGarmin,
  shiftDay,
} from "./garmin-normalize";

const environment = loadEnvironment();
const key = garminEncryptionKey(environment.DATA_ENCRYPTION_KEY);
const garmin = new GarminClient();
const {
  providers,
  providerConnections,
  importBatches,
  measurements,
  measurementUnits,
  metricDefinitions,
  workouts,
} = schema;
const providerCode = "garmin_connect";
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function assertEnabled() {
  if (!key)
    throw new GarminError(
      503,
      "GARMIN_DISABLED",
      "Configure a chave de criptografia do Genki para habilitar a Garmin.",
    );
  return key;
}

async function getConnection(
  userId: string,
  database: Pick<Transaction, "select"> = db,
) {
  const [result] = await database
    .select({ connection: providerConnections })
    .from(providerConnections)
    .innerJoin(providers, eq(providers.id, providerConnections.providerId))
    .where(
      and(
        eq(providerConnections.userId, userId),
        eq(providers.code, providerCode),
        eq(providerConnections.status, "active"),
      ),
    )
    .limit(1);
  return result?.connection;
}

async function lock(transaction: Transaction, userId: string) {
  const [row] = await transaction.execute<{ acquired: boolean }>(
    sql`select pg_try_advisory_xact_lock(hashtextextended(${`garmin:${userId}`}, 0)) as acquired`,
  );
  if (!row?.acquired)
    throw new GarminError(
      409,
      "GARMIN_BUSY",
      "Já há uma operação Garmin em andamento.",
    );
}

export async function garminStatus(userId: string) {
  const connection = key ? await getConnection(userId) : undefined;
  return {
    enabled: Boolean(key),
    connected: Boolean(connection),
    lastSuccessfulSyncAt: connection?.lastSuccessfulSyncAt ?? null,
    lastErrorCode: connection?.lastErrorCode ?? null,
  };
}

export async function connectGarmin(userId: string, apiKey: string) {
  const encryptionKey = assertEnabled();
  await db.transaction(async (transaction) => {
    await lock(transaction, userId);
    const { token, expiresAt } = await garmin.token(apiKey);
    const profile = await garmin.profile(token);
    const accountId = createHash("sha256").update(profile).digest("hex");
    const scope = `${userId}:${accountId}`;
    const [provider] = await transaction
      .insert(providers)
      .values({
        code: providerCode,
        name: "Garmin Connect",
        providerType: "wearable",
        integrationType: "personal_api",
        isOfficial: true,
      })
      .onConflictDoUpdate({
        target: providers.code,
        set: { isOfficial: true, integrationType: "personal_api" },
      })
      .returning({ id: providers.id });
    await transaction
      .update(providerConnections)
      .set({
        status: "inactive",
        encryptedCredentials: null,
        encryptedTokenPayload: null,
        tokenExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(providerConnections.userId, userId),
          eq(providerConnections.providerId, provider.id),
        ),
      );
    const credentials = {
      encryptedCredentials: sealGarminValue(
        encryptionKey,
        `key:${scope}`,
        apiKey,
      ),
      encryptedTokenPayload: sealGarminValue(
        encryptionKey,
        `token:${scope}`,
        token,
      ),
      tokenExpiresAt: expiresAt,
      status: "active",
      lastConnectedAt: new Date(),
      lastValidatedAt: new Date(),
      lastErrorCode: null,
      updatedAt: new Date(),
    };
    await transaction
      .insert(providerConnections)
      .values({
        userId,
        providerId: provider.id,
        externalAccountId: accountId,
        ...credentials,
      })
      .onConflictDoUpdate({
        target: [
          providerConnections.userId,
          providerConnections.providerId,
          providerConnections.externalAccountId,
        ],
        set: credentials,
      });
  });
  return garminStatus(userId);
}

export async function disconnectGarmin(userId: string) {
  await db.transaction(async (transaction) => {
    await lock(transaction, userId);
    const connection = await getConnection(userId, transaction);
    if (connection)
      await transaction
        .update(providerConnections)
        .set({
          status: "inactive",
          encryptedCredentials: null,
          encryptedTokenPayload: null,
          tokenExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(providerConnections.id, connection.id));
  });
  return garminStatus(userId);
}

async function persist(
  transaction: Transaction,
  connection: typeof providerConnections.$inferSelect,
  batchId: string,
  data: ReturnType<typeof normalizeGarmin>,
) {
  const { userId, providerId, id: connectionId } = connection;
  for (const [code, metric] of Object.entries(garminMetrics)) {
    const [unit] = await transaction
      .insert(measurementUnits)
      .values({
        code: metric.unit,
        name: metric.unit === "seconds" ? "Segundo" : metric.unit,
        symbol: metric.unit === "seconds" ? "s" : metric.unit,
        dimension: { count: "count", bpm: "frequency", seconds: "time" }[
          metric.unit
        ],
      })
      .onConflictDoUpdate({
        target: measurementUnits.code,
        set: { code: metric.unit },
      })
      .returning({ id: measurementUnits.id });
    const [definition] = await transaction
      .insert(metricDefinitions)
      .values({
        code,
        name: metric.name,
        category: metric.category,
        canonicalUnitId: unit.id,
      })
      .onConflictDoUpdate({ target: metricDefinitions.code, set: { code } })
      .returning({ id: metricDefinitions.id });
    const values = data.measurements
      .filter((item) => item.metric === code)
      .map((item) => ({
        userId,
        providerId,
        importBatchId: batchId,
        externalId: `${connectionId}:${item.metric}:${item.day}`,
        metricDefinitionId: definition.id,
        unitId: unit.id,
        originalUnit: metric.unit,
        originalValue: item.value,
        value: item.value,
        measuredAt: item.measuredAt,
        sourceType: item.sourceType,
      }));
    if (values.length)
      await transaction
        .insert(measurements)
        .values(values)
        .onConflictDoUpdate({
          target: [measurements.providerId, measurements.externalId],
          set: {
            importBatchId: batchId,
            value: sql`excluded.value`,
            originalValue: sql`excluded.original_value`,
            measuredAt: sql`excluded.measured_at`,
            updatedAt: new Date(),
          },
        });
  }
  const uniqueWorkouts = [
    ...new Map(data.workouts.map((row) => [row.externalId, row])).values(),
  ];
  if (uniqueWorkouts.length)
    await transaction
      .insert(workouts)
      .values(
        uniqueWorkouts.map((row) => ({
          ...row,
          userId,
          providerConnectionId: connectionId,
          importBatchId: batchId,
        })),
      )
      .onConflictDoUpdate({
        target: [workouts.providerConnectionId, workouts.externalId],
        set: {
          importBatchId: batchId,
          name: sql`excluded.name`,
          workoutType: sql`excluded.workout_type`,
          startedAt: sql`excluded.started_at`,
          durationSeconds: sql`excluded.duration_seconds`,
          distanceMeters: sql`excluded.distance_meters`,
          updatedAt: new Date(),
        },
      });
  return {
    measurements: data.measurements.length,
    workouts: uniqueWorkouts.length,
  };
}

export async function syncGarmin(
  userId: string,
  input: { startDate?: string; endDate?: string },
) {
  const encryptionKey = assertEnabled();
  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: environment.APP_TIMEZONE,
    dateStyle: "short",
  }).format(new Date());
  const endDate = input.endDate ?? today;
  const startDate =
    input.startDate ?? (isDay(endDate) ? shiftDay(endDate, -6) : "");
  if (
    !isDay(startDate) ||
    !isDay(endDate) ||
    startDate > endDate ||
    endDate > today ||
    endDate > shiftDay(startDate, 30)
  )
    throw new GarminError(
      422,
      "GARMIN_INVALID_DATES",
      "Escolha um período de até 31 dias que termine até hoje.",
    );
  const result = await db.transaction(async (transaction) => {
    await lock(transaction, userId);
    const connection = await getConnection(userId, transaction);
    if (!connection?.externalAccountId || !connection.encryptedCredentials)
      throw new GarminError(
        409,
        "GARMIN_DISCONNECTED",
        "Conecte sua conta Garmin primeiro.",
      );
    const [previous] = await transaction
      .select({ startedAt: importBatches.startedAt })
      .from(importBatches)
      .where(
        and(
          eq(importBatches.userId, userId),
          eq(importBatches.providerId, connection.providerId),
          eq(importBatches.importType, "sync"),
        ),
      )
      .orderBy(desc(importBatches.createdAt))
      .limit(1);
    if (
      previous?.startedAt &&
      Date.now() - previous.startedAt.getTime() < 60_000
    )
      throw new GarminError(
        429,
        "GARMIN_COOLDOWN",
        "Aguarde um minuto entre sincronizações.",
      );
    const [batch] = await transaction
      .insert(importBatches)
      .values({
        userId,
        providerId: connection.providerId,
        importType: "sync",
        parserName: "garmin-connect-personal",
        parserVersion: "1",
        startedAt: new Date(),
      })
      .returning({ id: importBatches.id });
    const scope = `${userId}:${connection.externalAccountId}`;
    let tokenUpdate:
      | { encryptedTokenPayload: string; tokenExpiresAt: Date }
      | undefined;
    try {
      let token: string;
      if (
        connection.encryptedTokenPayload &&
        connection.tokenExpiresAt &&
        connection.tokenExpiresAt.getTime() > Date.now() + 60_000
      ) {
        token = openGarminValue(
          encryptionKey,
          `token:${scope}`,
          connection.encryptedTokenPayload,
        );
      } else {
        const access = await garmin.token(
          openGarminValue(
            encryptionKey,
            `key:${scope}`,
            connection.encryptedCredentials,
          ),
        );
        token = access.token;
        tokenUpdate = {
          encryptedTokenPayload: sealGarminValue(
            encryptionKey,
            `token:${scope}`,
            token,
          ),
          tokenExpiresAt: access.expiresAt,
        };
      }
      const raw = await garmin.read(token, startDate, endDate);
      const data = normalizeGarmin(raw);
      const counts = await transaction.transaction(async (savepoint) => {
        const counts = await persist(savepoint, connection, batch.id, data);
        const total = counts.measurements + counts.workouts;
        await savepoint
          .update(importBatches)
          .set({
            status: "completed",
            completedAt: new Date(),
            updatedAt: new Date(),
            totalRecords: total,
            processedRecords: total,
            metadata: {
              startDate,
              endDate,
              encryptedRaw: sealGarminValue(
                encryptionKey,
                `batch:${batch.id}`,
                JSON.stringify(raw),
              ),
            },
          })
          .where(eq(importBatches.id, batch.id));
        await savepoint
          .update(providerConnections)
          .set({
            ...tokenUpdate,
            lastSuccessfulSyncAt: new Date(),
            lastErrorCode: null,
            updatedAt: new Date(),
          })
          .where(eq(providerConnections.id, connection.id));
        return counts;
      });
      return { data: { ...counts, startDate, endDate } };
    } catch (cause) {
      const error =
        cause instanceof GarminError
          ? cause
          : new GarminError(
              500,
              "GARMIN_SYNC_FAILED",
              "Não foi possível salvar a sincronização Garmin.",
            );
      await transaction
        .update(importBatches)
        .set({
          status: "failed",
          completedAt: new Date(),
          updatedAt: new Date(),
          metadata: { startDate, endDate, errorCode: error.code },
        })
        .where(eq(importBatches.id, batch.id));
      await transaction
        .update(providerConnections)
        .set({
          ...(error.code === "GARMIN_AUTH"
            ? { encryptedTokenPayload: null, tokenExpiresAt: null }
            : tokenUpdate),
          lastErrorCode: error.code,
          updatedAt: new Date(),
        })
        .where(eq(providerConnections.id, connection.id));
      return { error };
    }
  });
  if ("error" in result) throw result.error;
  return result.data;
}
