import { schemas, type Item, type Kind } from "./model";
export type Action = () => void | Promise<void>;
export interface Draft {
  kind: Kind;
  item: Item;
  base: Item;
}

export function draftValue(job: Draft, live?: Item): Item {
  const parsed = schemas[job.kind].safeParse(job.item);
  if (!parsed.success)
    throw Error(
      "请检查草稿中的 " + parsed.error.issues[0].path.join(".") + " 字段",
    );
  if (!live) throw Error("条目已被删除");
  if (live.updatedAt !== job.base.updatedAt) {
    // Rebase only when every business field is unchanged.
    const normalized = (item: Item) =>
      JSON.stringify({ ...schemas[job.kind].parse(item), updatedAt: 0 });
    if (normalized(live) !== normalized(job.base))
      throw Error("同步后条目内容已变化，请核对草稿后丢弃并加载最新内容");
  }
  return { ...parsed.data, updatedAt: live.updatedAt };
}

export class ActionQueue {
  private tail = Promise.resolve();
  private continuation?: Action;
  enqueue(action: Action, onError: (err: unknown) => void) {
    this.tail = this.tail.then(action).catch(onError);
    return this.tail;
  }
  reset() {
    this.continuation = undefined;
  }
  async proceed(flush: Action, action: Action) {
    this.reset();
    try {
      await flush();
    } catch (error) {
      this.continuation = action;
      throw error;
    }
    await action();
  }
  async discard(clear: Action, override?: Action) {
    const next = override ?? this.continuation;
    this.reset();
    await clear();
    await next?.();
  }
}

export class SyncGate {
  private running = false;
  private queued: Action | undefined;
  async start(work: Action, setBusy: (busy: boolean) => void) {
    if (this.running) {
      this.queued = work;
      return;
    }
    this.running = true;
    setBusy(true);
    try {
      let current: Action | undefined = work;
      while (current) {
        this.queued = undefined;
        await current();
        current = this.queued;
      }
    } finally {
      this.running = false;
      this.queued = undefined;
      setBusy(false);
    }
  }
}
export function savedConfig(url: string) {
  return { url, key: "", migrate: false };
}

export async function closeAfterDraft(
  queue: ActionQueue,
  flush: Action,
  reply: (action: "close_done" | "close_deferred") => Promise<void>,
) {
  await queue.proceed(
    async () => {
      try {
        await flush();
      } catch (e) {
        await reply("close_deferred");
        throw e;
      }
    },
    () => reply("close_done"),
  );
}

export async function prepareSync(
  flush: Action,
  failed: (reason: unknown) => void,
) {
  try {
    await flush();
  } catch (e) {
    failed(e);
  }
}

export async function syncFailure(
  error: unknown,
  tray: boolean,
  report: (msg: string) => void,
  reveal: Action,
) {
  report(String(error));
  if (tray) await reveal();
}
