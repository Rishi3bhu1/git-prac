export class ConnectorError extends Error {
  constructor(
    readonly connector: string,
    message: string,
    /** HTTP status from the upstream service, or 503 when the connector is not configured. */
    readonly status = 502,
  ) {
    super(`[${connector}] ${message}`);
    this.name = "ConnectorError";
  }
}

export async function requestJson<T>(connector: string, url: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(15_000) });
  const text = await res.text();
  if (!res.ok) {
    throw new ConnectorError(connector, `${res.status} ${res.statusText}: ${text.slice(0, 500)}`, res.status);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}
