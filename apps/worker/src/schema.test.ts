import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

async function names(type: "table" | "index"): Promise<string[]> {
  const result = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name",
  )
    .bind(type)
    .all<{ name: string }>();
  return result.results.map((row) => row.name);
}

describe("migration 0001_init", () => {
  it("creates the five domain tables", async () => {
    expect(await names("table")).toEqual(
      expect.arrayContaining(["api_keys", "delivery_events", "inboxes", "messages", "projects"]),
    );
  });

  it("creates the lookup and purge indexes", async () => {
    expect(await names("index")).toEqual(
      expect.arrayContaining([
        "api_keys_project_id",
        "inboxes_expires_at",
        "inboxes_project_created_at",
        "inboxes_project_expires_at",
        "messages_inbox_received_at",
        "delivery_events_inbox_created_at",
      ]),
    );
  });

  it("deletes an inbox's messages and events when the inbox is deleted", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO projects (id, slug, name, created_at) VALUES ('prj_a', 'a', 'A', 0)",
      ),
      env.DB.prepare(
        "INSERT INTO inboxes (id, project_id, address, created_at, expires_at)" +
          " VALUES ('ibx_a', 'prj_a', 't-a@in.example.com', 0, 1)",
      ),
      env.DB.prepare(
        "INSERT INTO messages (id, inbox_id, project_id, dedupe_key, envelope_from, envelope_to," +
          " size_bytes, received_at) VALUES ('msg_a', 'ibx_a', 'prj_a', 'k', 'f', 't', 1, 0)",
      ),
      env.DB.prepare(
        "INSERT INTO delivery_events (id, inbox_id, project_id, kind, created_at)" +
          " VALUES ('evt_a', 'ibx_a', 'prj_a', 'parse_failed', 0)",
      ),
      env.DB.prepare("DELETE FROM inboxes WHERE id = 'ibx_a'"),
    ]);

    const counts = await env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM messages) AS m, (SELECT COUNT(*) FROM delivery_events) AS e",
    ).first<{ m: number; e: number }>();
    expect(counts).toEqual({ m: 0, e: 0 });
  });

  it("rejects an unknown delivery event kind", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO projects (id, slug, name, created_at) VALUES ('prj_b', 'b', 'B', 0)",
      ),
      env.DB.prepare(
        "INSERT INTO inboxes (id, project_id, address, created_at, expires_at)" +
          " VALUES ('ibx_b', 'prj_b', 't-b@in.example.com', 0, 1)",
      ),
    ]);
    const insert = env.DB.prepare(
      "INSERT INTO delivery_events (id, inbox_id, project_id, kind, created_at)" +
        " VALUES ('evt_b', 'ibx_b', 'prj_b', 'bogus', 0)",
    ).run();
    await expect(insert).rejects.toThrow(/CHECK constraint failed/);
  });
});
