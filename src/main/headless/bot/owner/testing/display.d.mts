import type { Socket } from "node:net";

export interface DisplaySetting {
  /** Pixels. */
  readonly size?: readonly [number, number];
  /** The window manager's name, or null: none runs there. */
  readonly manager?: string | null;
  /** The names of the windows that are open now. */
  readonly windows?: () => readonly string[];
  /** Lets nobody look without this cookie (hex). */
  readonly cookie?: string;
  /** Takes a connection and never answers. */
  readonly silent?: boolean;
}
/** Answer one connection as a display does. */
export function answerAsDisplay(socket: Socket, setting?: DisplaySetting): void;
