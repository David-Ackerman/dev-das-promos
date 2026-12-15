import type { Config, PollAudience } from "../config.ts";
import type { Db } from "../db.ts";
import type { InlineButton } from "../telegram.ts";
import type { Channel, PostRow } from "../types.ts";

/** "web" is the public site: it has tracked links, but nothing is sent to it. */
export type ChannelKey = Exclude<Channel, "web">;

export interface SendContext {
  cfg: Config;
  db: Db;
  /** For problems that don't stop the post. */
  log: (msg: string) => void;
}

export interface Sent {
  /** Message / tweet id at the channel. */
  externalId?: string;
  /** How the admin sees this delivery, when "Telegram -1001" isn't enough. */
  label?: string;
  /**
   * More work once the delivery is saved (X's link reply). It runs after, so a cut-off
   * there can't make a retry post twice. Never throws; returns what to add to the label.
   */
  after?: () => Promise<string>;
}

export interface RoundupAbility {
  render(cfg: Config, posts: PostRow[], linkFor: (post: PostRow) => string): string;
  /** auto mode: sends it to one target. Without this the channel gets no automatic roundup. */
  send?(cfg: Config, target: string, text: string): Promise<void>;
  /** manual mode: the button on the admin's message. */
  shareButton?(cfg: Config, roundupId: number): InlineButton;
}

export interface PollMessage {
  question: string;
  /** Option labels, in order. */
  options: string[];
  hours: number;
}

/** The weekly poll (src/polls.ts): which poll this channel takes, how it's sent and, if it can, counted. */
export interface PollAbility {
  audience: PollAudience;
  /** Sends the poll to one target; returns the message id the result is read with later. */
  send(ctx: SendContext, target: string, poll: PollMessage): Promise<string | undefined>;
  /** When the poll is due: closes it if the channel needs that and returns the votes per option. Without it, nothing is counted here. */
  results?(ctx: SendContext, target: string, externalId: string): Promise<number[]>;
}

/**
 * One place posts go to. The loops in publish.ts, roundup.ts and collect.ts ask what a channel
 * can do instead of which one it is. Adapters never touch a post's status, and run in the Worker (fetch only).
 * New channel: a file here, the list in index.ts, `Channel` in types.ts, docs/ARCHITECTURE.md.
 */
export interface ChannelAdapter {
  /** Saved in `links` and `publications` ("key:target" is what a retry skips): never rename one. */
  key: ChannelKey;
  name: string;
  /** "auto": the bot sends; "manual": a share button for the admin. */
  mode(cfg: Config): "auto" | "manual" | "off";
  /** Group / chat ids in auto mode; [""] when there's only one place (X, share buttons). */
  targets(cfg: Config): string[];
  /** The post's text here; `link` is this target's own /go address. */
  render(cfg: Config, post: PostRow, link: string): string;
  /** auto mode. */
  send?(ctx: SendContext, target: string, post: PostRow, link: string): Promise<Sent>;
  /** manual mode: opens the app with the post written. `code` is the link's code. */
  shareButton?(cfg: Config, code: string): InlineButton;
  /** Asked before sending: true, or why this post stays out this time (not a failure). */
  canPublish?(ctx: SendContext, post: PostRow): Promise<true | string>;
  /** Puts a banner (HTML) on a message sent earlier, when the deal is over. */
  markEnded?(cfg: Config, sent: { target: string; externalId: string }, banner: string, post: PostRow, link: string): Promise<void>;
  roundup?: RoundupAbility;
  poll?: PollAbility;
  /** Each search run: what the admin has to fix, or undefined when fine. */
  healthCheck?(cfg: Config, log: (msg: string) => void): Promise<string | undefined>;
}
