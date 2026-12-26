import { expect, it } from "vitest";
import { createKedaDoApp } from "../../server/src/app.js";
import { createNodeSqliteDb } from "../../server/src/db/node-sqlite.js";
import { KedaDoRepository } from "../../server/src/db/repository.js";
import { readFileSync } from "node:fs";

it("round trips the desktop fixture through the actual sync route and resumes at cursor", async () => {
  const fixture = JSON.parse(
    readFileSync(new URL("./sync.json", import.meta.url), "utf8"),
  );
  const db = await createNodeSqliteDb(":memory:");
  try {
    const repo = new KedaDoRepository(db, {
      defaultTzOffsetMinutes: 480,
      dayRolloverHour: 0,
    });
    const apiKey = "desktop-local-test-credential";
    const app = createKedaDoApp({ repo, apiKey });
    async function sync(body: unknown) {
      const response = await app.request("/api/v1/sync", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(200);
      return response.json();
    }
    const first = await sync(fixture);
    expect(first.changes).toEqual(fixture.changes);
    expect(first.cursor).toBeGreaterThan(0);
    expect((await sync({ since: first.cursor })).changes).toEqual({
      dailyTasks: [],
      dailyTaskLogs: [],
      todos: [],
      specialDays: [],
    });
  } finally {
    db.close();
  }
});
