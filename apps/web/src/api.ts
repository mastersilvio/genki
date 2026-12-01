const apiUrl = import.meta.env.VITE_API_URL ?? "http://localhost:3005/api/v1";

export interface HealthStatus {
  status: string;
  service: string;
  environment: string;
}

export const getHealth = async (): Promise<HealthStatus> => {
  const response = await fetch(`${apiUrl}/health`);
  if (!response.ok) throw new Error("API indisponível");
  const payload = await response.json();
  return payload.data;
};

export async function apiRequest<T>(
  path: string,
  method: string,
  token?: string,
  body?: Record<string, string>,
): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && { "Content-Type": "application/json" }),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json();
  if (!response.ok)
    throw new Error(payload.error?.message ?? "API indisponível.");
  return payload.data as T;
}
