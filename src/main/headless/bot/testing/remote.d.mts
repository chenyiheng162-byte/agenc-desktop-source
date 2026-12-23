export interface RemoteClient {
  call(target: string, method: string, args?: unknown[], flags?: Record<string, unknown>): Promise<never>;
  close(): void;
}
export function pack(value: unknown): unknown;
export function unpack(value: unknown, classes?: Record<string, (message: string, props: Record<string, unknown>, cause: unknown) => Error>): unknown;
export function connectRemote(socketPath: string, who: string,
  classes?: Record<string, (message: string, props: Record<string, unknown>, cause: unknown) => Error>): Promise<RemoteClient>;
export function serveRemote(socketPath: string,
  handle: (who: string, target: string, method: string, args: unknown[], flags: Record<string, unknown>) => unknown): Promise<{ close(): void }>;
