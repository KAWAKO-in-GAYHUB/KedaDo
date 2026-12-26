import { day, type Data, type Item, type Kind } from "./model";
import type { ToastTarget } from "./schedule";

export interface ToastAction {
  action: "details" | "complete";
  target: ToastTarget | null;
}
type Route =
  | { view: "today"; missing: boolean }
  | { view: "details"; kind: Kind; id: string; stale: boolean }
  | {
      view: "complete";
      kind: "dailyTasks" | "todos";
      item: Item;
      operation: "check" | "toggle";
    };

export function toastRoute(
  event: ToastAction,
  data: Pick<Data, Kind | "hour">,
  now = Date.now(),
): Route {
  const target = event.target;
  if (!target) return { view: "today", missing: false };
  const { kind, sourceId, targetDate, sourceDueDate } = target;
  const item = data[kind]?.find(
    (x) => x.id === sourceId && x.deletedAt === null,
  );
  if (!item) return { view: "today", missing: true };
  // Old notifications must never undo a completed todo or advance a different occurrence.
  if (event.action === "complete") {
    if (
      kind === "todos" &&
      "status" in item &&
      item.status === "pending" &&
      item.dueDate === targetDate
    ) {
      return { view: "complete", kind, item, operation: "toggle" };
    }
    const today = day(data.hour, now);
    if (
      kind === "dailyTasks" &&
      "isArchived" in item &&
      !item.isArchived &&
      targetDate <= today &&
      item.dueDate <= today &&
      item.dueDate === (sourceDueDate ?? targetDate)
    ) {
      return { view: "complete", kind, item, operation: "check" };
    }
  }
  return {
    view: "details",
    kind,
    id: item.id,
    stale: event.action === "complete",
  };
}
export function revealFallback(event: ToastAction, route: Route) {
  return event.action === "complete" && route.view !== "complete";
}
