
const MANAGER_URL = process.env.SCANTY_MANAGER_URL?.trim().replace(/\/+$/, "");
const MANAGER_API_KEY = process.env.SCANTY_MANAGER_API_KEY?.trim();

type ManagerResponse = Record<string, any>;

export async function managerRequest<T extends ManagerResponse = ManagerResponse>(
  endpoint: string,
  options: {
    method?: "GET" | "POST";
    body?: Record<string, unknown>;
  } = {}
): Promise<T> {
  if (!MANAGER_URL || !MANAGER_API_KEY) {
    throw new Error("SCANTY HOST Manager is not configured.");
  }

  const response = await fetch(`${MANAGER_URL}${endpoint}`, {
    method: options.method || "GET",
    headers: {
      "x-manager-key": MANAGER_API_KEY,
      ...(options.body ? { "content-type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    cache: "no-store",
    signal: AbortSignal.timeout(25000),
  });

  const payload = await response.json().catch(() => ({}));

  if (!response.ok || payload?.success === false) {
    throw new Error(
      typeof payload?.error === "string"
        ? payload.error
        : `Manager request failed (${response.status}).`
    );
  }

  return payload as T;
}

export function isManagerConfigured(): boolean {
  return Boolean(MANAGER_URL && MANAGER_API_KEY);
}
