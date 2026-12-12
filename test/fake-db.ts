import type { Db } from "../src/db.ts";
import type { PostRow } from "../src/types.ts";

export interface Publication {
  post_id: number;
  channel: string;
  target: string;
  status: string;
  external_id: string | null;
  error: string | null;
}

/**
 * Just enough of the database, in memory, for the publishing code: posts, links,
 * publications, X spend and one roundup. SQL it doesn't know throws, so a test never passes
 * on an empty answer by accident. Link codes are predictable ("telegram-1001").
 */
export function fakeDb(posts: PostRow[], opts: { roundup?: number[] } = {}) {
  const byId = new Map(posts.map((p) => [p.id, { ...p }]));
  const links = new Map<string, string>();
  const publications: Publication[] = [];
  const xCalls: { post_id: number; kind: string; cost_usd: number }[] = [];
  const ended = new Map<number, string>();
  const roundup = { id: 1, post_ids: opts.roundup ?? [], status: "pending", preview_chat_id: "111", preview_message_id: "900" };

  const answer = (sql: string, p: any[]): unknown[] => {
    if (/^SELECT code FROM links/.test(sql)) {
      const code = links.get(p.slice(0, 3).join("|"));
      return code ? [{ code }] : [];
    }
    if (/^INSERT INTO links/.test(sql)) {
      const [, postId, channel, target] = p;
      const code = `${channel}${target}-p${postId}`.replace(/[^a-z0-9-]/gi, "");
      links.set([postId, channel, target].join("|"), code);
      return [{ code }];
    }
    if (/^INSERT INTO publications/.test(sql)) {
      const [post_id, channel, target, status, external_id, error] = p;
      publications.push({ post_id, channel, target, status, external_id, error });
      return [];
    }
    if (/^SELECT DISTINCT channel, target FROM publications/.test(sql)) {
      return publications.filter((r) => r.post_id === p[0] && ["sent", "manual"].includes(r.status));
    }
    if (/^SELECT DISTINCT target, external_id AS message_id FROM publications/.test(sql)) {
      const channel = p[1] ?? "telegram";
      return publications
        .filter((r) => r.post_id === p[0] && r.channel === channel && r.status === "sent" && r.external_id)
        .map((r) => ({ target: r.target, message_id: r.external_id }));
    }
    if (/^INSERT INTO x_usage/.test(sql)) {
      xCalls.push({ post_id: p[0], kind: p[1], cost_usd: p[2] });
      return [];
    }
    if (/FROM x_usage u/.test(sql)) return [];
    if (/FROM x_usage/.test(sql)) {
      const spent = String(xCalls.reduce((n, c) => n + c.cost_usd, 0));
      const n = xCalls.filter((c) => c.kind === "post").length;
      return [{ posts_today: n, spent_today: spent, spent_month: spent, posts_month: n, replies_month: 0 }];
    }
    if (/^UPDATE posts SET deal_ended_at/.test(sql)) {
      if (ended.has(p[0])) return [];
      ended.set(p[0], p[1]);
      return [{ id: p[0] }];
    }
    if (/^UPDATE posts SET status = \$3/.test(sql)) {
      const post = byId.get(p[0]);
      if (post?.status !== p[1]) return [];
      post!.status = p[2];
      return [{ id: p[0] }];
    }
    if (/^UPDATE roundups SET status/.test(sql)) {
      if (roundup.status !== p[1]) return [];
      roundup.status = p[2];
      return [{ id: 1 }];
    }
    if (/FROM roundups/.test(sql)) return [{ ...roundup }];
    if (/^SELECT p\.id, p\.product_id/.test(sql)) {
      if (/WHERE p\.id = \$1/.test(sql)) return [byId.get(p[0])].filter(Boolean);
      if (/p\.id = ANY/.test(sql)) return posts.filter((x) => p[0].includes(x.id)).map((x) => byId.get(x.id));
      const open = [...byId.values()].filter((x) => ["published", "partial"].includes(x.status) && !ended.has(x.id));
      if (/p\.kind = 'coupon'/.test(sql)) return open.filter((x) => x.kind === "coupon" && x.valid_until && new Date(x.valid_until) < new Date());
      if (/p\.deal_ended_at IS NULL AND p\.kind = 'deal'/.test(sql)) return open.filter((x) => x.kind === "deal");
    }
    throw new Error(`fakeDb doesn't know this query: ${sql}`);
  };
  const db: Db = {
    async query<T>(text: string, params: unknown[] = []) {
      return answer(text.replace(/\s+/g, " ").trim(), params) as T[];
    },
  };
  return { db, posts: byId, publications, xCalls, ended, links };
}
