import { decodeJwt } from "jose";

const baseUrl = "https://personal.connectapi.garmin.com";

export class GarminError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function invalidGarminResponse() {
  return new GarminError(
    502,
    "GARMIN_RESPONSE",
    "Resposta inesperada da Garmin.",
  );
}

export function object(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value))
    return value as Record<string, unknown>;
  return {};
}

function rows(value: unknown) {
  if (!Array.isArray(value)) throw invalidGarminResponse();
  return value.map((row) => {
    const record = object(row);
    if (!Object.keys(record).length) throw invalidGarminResponse();
    return record;
  });
}

export class GarminClient {
  constructor(private readonly request: typeof fetch = fetch) {}

  private async send(
    path: string,
    authorization: string,
    method: string,
    accept: string,
  ) {
    let response: Response;
    try {
      response = await this.request(new URL(path, baseUrl), {
        method,
        headers: { Authorization: authorization, Accept: accept },
        redirect: "error",
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      throw new GarminError(
        502,
        "GARMIN_UNAVAILABLE",
        "Garmin indisponível. Tente novamente.",
      );
    }
    if (response.status === 401 || response.status === 403)
      throw new GarminError(
        422,
        "GARMIN_AUTH",
        "A Garmin recusou a autorização. Confira ou renove a chave pessoal.",
      );
    if (response.status === 429)
      throw new GarminError(
        429,
        "GARMIN_RATE_LIMIT",
        "Limite da Garmin atingido. Aguarde antes de tentar novamente.",
      );
    if (!response.ok)
      throw new GarminError(
        502,
        "GARMIN_UNAVAILABLE",
        "A Garmin não concluiu a solicitação.",
      );
    return response;
  }

  private async json(path: string, authorization: string) {
    const response = await this.send(
      path,
      authorization,
      "GET",
      "application/json",
    );
    try {
      return (await response.json()) as unknown;
    } catch {
      throw invalidGarminResponse();
    }
  }

  async token(apiKey: string) {
    const response = await this.send(
      "/personalapitoken-service/personal-api/personal-api-key/token",
      `ApiKey ${apiKey}`,
      "POST",
      "*/*",
    );
    try {
      const token = (await response.text()).trim();
      // The claim is only used to expire the cache. Garmin authorizes every request.
      const { exp } = decodeJwt(token);
      if (
        typeof exp !== "number" ||
        !Number.isFinite(exp) ||
        exp * 1000 <= Date.now()
      )
        throw invalidGarminResponse();
      return {
        token,
        expiresAt: new Date(Math.min(exp * 1000, Date.now() + 24 * 3600_000)),
      };
    } catch {
      throw invalidGarminResponse();
    }
  }

  async profile(token: string) {
    const data = object(
      await this.json(
        "/userprofile-service/userprofile/settings",
        `Bearer ${token}`,
      ),
    );
    if (typeof data.displayName !== "string" || !data.displayName.trim())
      throw invalidGarminResponse();
    return data.displayName;
  }

  async read(token: string, startDate: string, endDate: string) {
    const auth = `Bearer ${token}`;
    const dates = new URLSearchParams({ startDate, endDate });
    const summaries = rows(
      object(
        await this.json(
          `/usersummary-service/v2/dailysummaries?${dates}`,
          auth,
        ),
      ).data,
    );
    const sleep = rows(
      await this.json(
        `/sleep-service/sleep/dailySleepSummariesByDate?${dates}`,
        auth,
      ),
    );
    const activities: ReturnType<typeof rows> = [];
    const limit = 99;
    for (let start = 0; start < 495; start += limit) {
      const page = rows(
        await this.json(
          `/activitylist-service/activities/search/activities?${dates}&start=${start}&limit=${limit}`,
          auth,
        ),
      );
      activities.push(...page);
      if (page.length < limit) return { summaries, sleep, activities };
    }
    throw new GarminError(
      422,
      "GARMIN_RANGE_TOO_LARGE",
      "Muitas atividades no período. Escolha um intervalo menor.",
    );
  }
}

export type GarminData = Awaited<ReturnType<GarminClient["read"]>>;
