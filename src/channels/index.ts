import { telegram } from "./telegram.ts";
import type { ChannelAdapter } from "./types.ts";
import { whatsapp } from "./whatsapp.ts";
import { x } from "./x.ts";

/** Every channel, in the order posts go out. */
export const CHANNELS: readonly ChannelAdapter[] = [telegram, whatsapp, x];
