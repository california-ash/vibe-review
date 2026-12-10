import type { Config } from "./config.js";

/**
 * Outbound integrations. Each is optional and off until its setting is present.
 * Failures are logged and never block the designer or reviewer.
 */
export interface FeedbackEvent {
  kind: "comment" | "changes" | "approve" | "version" | "invite";
  project: { name: string; linear_team_id?: string | null; monday_board_id?: string | null };
  versionNumber: number;
  author: string;
  text: string;
  screen?: string | null;
  link: string;
}

export interface Notifier { send(e: FeedbackEvent): Promise<{ externalUrl?: string }> }

const title = (e: FeedbackEvent) =>
  e.kind === "invite" ? `${e.author} invited a collaborator to ${e.project.name}`
  : e.kind === "version" ? `${e.project.name}: v${e.versionNumber} is ready for review`
  : e.kind === "approve" ? `${e.project.name} v${e.versionNumber} approved by ${e.author}`
  : e.kind === "changes" ? `${e.project.name} v${e.versionNumber}: change requested${e.screen ? ` on ${e.screen}` : ""}`
  : `${e.project.name} v${e.versionNumber}: new comment from ${e.author}`;

export function createNotifier(c: Config, fetchImpl: typeof fetch = fetch): Notifier {
  async function teams(e: FeedbackEvent) {
    if (!c.TEAMS_WEBHOOK_URL) return;
    // Teams Workflows "post to a channel when a webhook request is received" accepts an Adaptive Card.
    await fetchImpl(c.TEAMS_WEBHOOK_URL, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content: {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4",
        body: [{ type: "TextBlock", text: title(e), weight: "Bolder", wrap: true }, ...(e.text ? [{ type: "TextBlock", text: e.text.slice(0, 1000), wrap: true }] : [])],
        actions: [{ type: "Action.OpenUrl", title: "Open in Vibe Review", url: e.link }],
      } }] }),
    });
  }

  async function linear(e: FeedbackEvent): Promise<string | undefined> {
    if (!c.LINEAR_API_KEY || !e.project.linear_team_id || e.kind !== "changes") return;
    const r = await fetchImpl("https://api.linear.app/graphql", {
      method: "POST", headers: { "content-type": "application/json", authorization: c.LINEAR_API_KEY },
      body: JSON.stringify({
        query: "mutation($input: IssueCreateInput!){ issueCreate(input:$input){ success issue { url } } }",
        variables: { input: { teamId: e.project.linear_team_id, title: title(e), description: `${e.text}\n\nRequested by ${e.author}. [Open the pinned comment](${e.link})` } },
      }),
    });
    const j: any = await r.json();
    return j?.data?.issueCreate?.issue?.url;
  }

  async function monday(e: FeedbackEvent): Promise<string | undefined> {
    if (!c.MONDAY_API_TOKEN || !e.project.monday_board_id || e.kind !== "changes") return;
    const r = await fetchImpl("https://api.monday.com/v2", {
      method: "POST", headers: { "content-type": "application/json", authorization: c.MONDAY_API_TOKEN },
      body: JSON.stringify({
        query: "mutation($board: ID!, $name: String!){ create_item(board_id:$board, item_name:$name){ id } }",
        variables: { board: e.project.monday_board_id, name: title(e).slice(0, 250) },
      }),
    });
    const j: any = await r.json();
    const id = j?.data?.create_item?.id;
    return id ? `https://view.monday.com/boards/${e.project.monday_board_id}/pulses/${id}` : undefined;
  }

  return {
    async send(e) {
      const [, l, m] = await Promise.allSettled([teams(e), linear(e), monday(e)]).then((rs) =>
        rs.map((r) => { if (r.status === "rejected") console.warn("integration failed:", r.reason?.message ?? r.reason); return r.status === "fulfilled" ? r.value : undefined; }));
      return { externalUrl: (l as string | undefined) ?? (m as string | undefined) };
    },
  };
}
