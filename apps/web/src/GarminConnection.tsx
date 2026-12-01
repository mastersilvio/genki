import { type FormEvent, useState } from "react";
import { apiRequest } from "./api";

interface Connection {
  enabled: boolean;
  connected: boolean;
  lastSuccessfulSyncAt: string | null;
  lastErrorCode: string | null;
}

interface SyncResult {
  measurements: number;
  workouts: number;
}

const endpoint = "/connections/garmin";
const field = "rounded-xl border border-[#c5d4cc] bg-white px-3 py-2";
const button =
  "rounded-xl bg-[#103e35] px-4 py-2 font-medium text-white disabled:opacity-60";

export function GarminConnection() {
  const [token, setToken] = useState<string>();
  const [connection, setConnection] = useState<Connection>();
  const [result, setResult] = useState<SyncResult>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function run(action: () => Promise<void>) {
    setPending(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Não foi possível concluir a operação.",
      );
    } finally {
      setPending(false);
    }
  }

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    form.reset();
    void run(async () => {
      const session = await apiRequest<{ token: string }>(
        "/auth/login",
        "POST",
        undefined,
        {
          email: String(fields.get("email")),
          password: String(fields.get("password")),
        },
      );
      setConnection(
        await apiRequest<Connection>(endpoint, "GET", session.token),
      );
      setToken(session.token);
    });
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const apiKey = String(new FormData(form).get("apiKey"));
    form.reset();
    void run(async () => {
      setConnection(
        await apiRequest<Connection>(endpoint, "POST", token, { apiKey }),
      );
      setResult(undefined);
    });
  }

  function sync(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const startDate = String(fields.get("startDate"));
    const endDate = String(fields.get("endDate"));
    void run(async () => {
      setResult(undefined);
      try {
        setResult(
          await apiRequest<SyncResult>(`${endpoint}/sync`, "POST", token, {
            ...(startDate && { startDate }),
            ...(endDate && { endDate }),
          }),
        );
      } finally {
        const next = await apiRequest<Connection>(endpoint, "GET", token).catch(
          () => undefined,
        );
        if (next) setConnection(next);
      }
    });
  }

  return (
    <section
      id="garmin"
      aria-labelledby="garmin-title"
      className="mb-6 rounded-3xl border border-[#dce5dc] bg-white/80 p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="garmin-title" className="text-xl font-semibold">
          Garmin Connect
        </h2>
        {token && (
          <button
            type="button"
            disabled={pending}
            className="text-sm underline"
            onClick={() => {
              setToken(undefined);
              setConnection(undefined);
              setResult(undefined);
              setError("");
            }}
          >
            Sair do Genki
          </button>
        )}
      </div>
      {!token && (
        <form onSubmit={login} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="grid gap-1 text-sm">
            E-mail do Genki
            <input
              className={field}
              name="email"
              type="email"
              autoComplete="username"
              required
            />
          </label>
          <label className="grid gap-1 text-sm">
            Senha do Genki
            <input
              className={field}
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          </label>
          <button className={button} disabled={pending} type="submit">
            Entrar
          </button>
        </form>
      )}
      {connection?.enabled === false && (
        <p className="mt-3 text-sm">
          Configure a chave de criptografia do Genki no servidor para habilitar
          a conexão.
        </p>
      )}
      {connection?.enabled && (
        <>
          <p className="mt-2 text-sm">
            {connection.connected ? "Conectado" : "Desconectado"}
          </p>
          {connection.connected && (
            <>
              <form
                onSubmit={sync}
                className="mt-4 flex flex-wrap items-end gap-3"
              >
                <label className="grid gap-1 text-sm">
                  Data inicial
                  <input className={field} name="startDate" type="date" />
                </label>
                <label className="grid gap-1 text-sm">
                  Data final
                  <input className={field} name="endDate" type="date" />
                </label>
                <button className={button} disabled={pending} type="submit">
                  Sincronizar
                </button>
              </form>
              <p className="mt-2 text-sm text-[#54736c]">
                Sem datas, o Genki sincroniza os últimos 7 dias.
              </p>
              {connection.lastSuccessfulSyncAt && (
                <p className="mt-2 text-sm">
                  Último sucesso em{" "}
                  {new Date(connection.lastSuccessfulSyncAt).toLocaleString(
                    "pt-BR",
                  )}
                  .
                </p>
              )}
              {connection.lastErrorCode === "GARMIN_AUTH" && (
                <p className="mt-2 text-sm">
                  Atualize a chave se ela expirou ou foi revogada.
                </p>
              )}
              {result && (
                <p className="mt-2 text-sm" role="status">
                  {result.measurements} medições e {result.workouts} atividades
                  processadas da Garmin.
                </p>
              )}
              <button
                type="button"
                className="mt-4 text-sm underline"
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    setConnection(
                      await apiRequest<Connection>(endpoint, "DELETE", token),
                    );
                    setResult(undefined);
                  })
                }
              >
                Desconectar Garmin
              </button>
            </>
          )}
          <form
            onSubmit={connect}
            className="mt-4 flex flex-wrap items-end gap-3"
          >
            <label className="grid gap-1 text-sm">
              Chave pessoal Garmin
              <input
                className={field}
                name="apiKey"
                type="password"
                autoComplete="off"
                maxLength={1024}
                required
              />
            </label>
            <button className={button} disabled={pending} type="submit">
              {connection.connected ? "Atualizar chave" : "Conectar Garmin"}
            </button>
            <a
              className="py-2 text-sm underline"
              href="https://developer.garmin.com/gc-developer-program/personal/personal-api/"
              target="_blank"
              rel="noreferrer"
            >
              Como criar a chave
            </a>
          </form>
        </>
      )}
      {pending && (
        <p className="mt-3 text-sm" role="status">
          Aguarde…
        </p>
      )}
      {error && (
        <p className="mt-3 text-sm text-red-800" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
