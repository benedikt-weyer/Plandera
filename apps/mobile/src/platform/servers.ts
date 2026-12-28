/** Where the app's data lives: Plandera's own service, or a server someone runs themselves. */
export interface Server {
  /** The address people open in the browser; it identifies the server in the settings. */
  appUrl: string;
  httpUrl: string;
  wsUrl: string;
  /** The account pages; null on servers that have none. */
  accountUrl: string | null;
}

export const PLANDERA_SERVER: Server = {
  appUrl: 'https://app.plandera.com',
  httpUrl: 'https://api.plandera.com',
  wsUrl: 'wss://api.plandera.com',
  accountUrl: 'https://plandera.com',
};

const STORAGE_KEY = 'plandera_server';

export function storedServer(): Server {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Server) : PLANDERA_SERVER;
  } catch {
    return PLANDERA_SERVER;
  }
}

export function storeServer(server: Server): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(server));
}

const isLocal = (url: string) => /^\w+:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)([:/]|$)/.test(url);

/** What someone typed as an address, as an origin; null if it is none, or not encrypted. */
export function serverOrigin(address: string): string | null {
  const text = address.trim();
  if (!text) return null;
  const match = /^(https?):\/\/([^/\s?#]+)/i.exec(/^\w+:\/\//.test(text) ? text : `https://${text}`);
  if (!match || !/^[\w.-]+(:\d+)?$/.test(match[2])) return null;
  const origin = `${match[1]}://${match[2]}`.toLowerCase();
  // Plain http would send the session readable through the network.
  return origin.startsWith('https:') || isLocal(origin) ? origin : null;
}

/** Asks a Plandera web app for the addresses it uses. Throws if there is none. */
export async function findServer(origin: string): Promise<Server> {
  if (origin === PLANDERA_SERVER.appUrl) return PLANDERA_SERVER;
  const response = await fetch(`${origin}/api/config`, { signal: AbortSignal.timeout(15000) });
  const config = (await response.json()) as { backendHttpUrl?: string; backendWsUrl?: string; accountUrl?: string | null };
  const { backendHttpUrl, backendWsUrl } = config;
  const isUsable =
    backendHttpUrl &&
    backendWsUrl &&
    serverOrigin(backendHttpUrl) !== null &&
    (backendWsUrl.startsWith('wss://') || isLocal(backendWsUrl)) &&
    // A server set up without its public address names itself "localhost", which is this phone
    (isLocal(origin) || !isLocal(backendHttpUrl));
  if (!isUsable) throw new Error('No usable Plandera configuration.');
  return {
    appUrl: origin,
    httpUrl: backendHttpUrl,
    wsUrl: backendWsUrl,
    accountUrl: config.accountUrl ?? null,
  };
}
