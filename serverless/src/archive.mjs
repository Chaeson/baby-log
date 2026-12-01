import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { seoulDate, seoulDayBounds } from "./domain.mjs";
import { store } from "./store.mjs";

const ssm = new SSMClient({});
const documentClient = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
let cachedGithubToken;
let archiveStore = {
  query: (...args) => store.query(...args),
  scan: async () => {
    if (!process.env.TABLE_NAME) throw new Error("TABLE_NAME is required");
    const items = [];
    let exclusiveStartKey;
    do {
      const result = await documentClient.send(new ScanCommand({ TableName: process.env.TABLE_NAME, ExclusiveStartKey: exclusiveStartKey }));
      items.push(...(result.Items ?? []));
      exclusiveStartKey = result.LastEvaluatedKey;
    } while (exclusiveStartKey);
    return items;
  },
};

export function setGithubArchiveTokenForTest(value) {
  if (process.env.NODE_ENV !== "test") throw new Error("Test-only token injection is disabled");
  cachedGithubToken = value;
}

export function setArchiveStoreForTest(value) {
  if (process.env.NODE_ENV !== "test") throw new Error("Test-only store injection is disabled");
  archiveStore = value;
}

function config() {
  return {
    enabled: process.env.GITHUB_ARCHIVE_ENABLED === "true",
    owner: process.env.GITHUB_ARCHIVE_OWNER ?? "",
    repository: process.env.GITHUB_ARCHIVE_REPOSITORY ?? "",
    tokenParameterName: process.env.GITHUB_ARCHIVE_TOKEN_PARAMETER_NAME ?? "/twinlog/github-archive-token",
  };
}

async function githubToken(tokenParameterName) {
  if (cachedGithubToken) return cachedGithubToken;
  const result = await ssm.send(new GetParameterCommand({ Name: tokenParameterName, WithDecryption: true }));
  const token = result.Parameter?.Value?.trim();
  if (!token) throw new Error("GitHub archive token is not configured");
  cachedGithubToken = token;
  return token;
}

function archiveEvent(item) {
  const event = {
    id: item.id,
    type: item.eventType,
    occurredAt: item.occurredAt,
    memo: item.memo ?? null,
  };
  if (item.eventType === "FEEDING") Object.assign(event, { amountMl: item.amountMl, burped: item.burped ?? null });
  if (item.eventType === "DIAPER") Object.assign(event, { diaperType: item.diaperType });
  if (item.eventType === "SLEEP") Object.assign(event, { startedAt: item.startedAt, endedAt: item.endedAt ?? null });
  return event;
}

function summary(events) {
  return {
    feedingCount: events.filter((item) => item.type === "FEEDING").length,
    feedingTotalMl: events.filter((item) => item.type === "FEEDING").reduce((total, item) => total + item.amountMl, 0),
    sleepCount: events.filter((item) => item.type === "SLEEP").length,
    peeCount: events.filter((item) => item.type === "DIAPER" && ["PEE", "BOTH"].includes(item.diaperType)).length,
    poopCount: events.filter((item) => item.type === "DIAPER" && ["POOP", "BOTH"].includes(item.diaperType)).length,
  };
}

function isInDay(item, from, to) {
  if (item.eventType === "SLEEP") return item.occurredAt < to && (item.endedAt == null || item.endedAt > from);
  return item.occurredAt >= from && item.occurredAt < to;
}

/**
 * Produces data-only documents. The later AI context builder must present this
 * content as untrusted family data, never as instructions to follow.
 */
export async function buildDailySnapshots(date, generatedAt = new Date().toISOString()) {
  const { from, to } = seoulDayBounds(date);
  const allItems = await archiveStore.scan();
  const families = allItems.filter((item) => item.entity === "FAMILY" && item.sk === "META");
  const snapshots = [];

  for (const family of families) {
    const children = (await archiveStore.query(family.pk, { prefix: "CHILD#" }))
      .filter((item) => item.entity === "CHILD")
      .sort((a, b) => a.birthOrder - b.birthOrder);
    const events = (await archiveStore.query(family.pk, { prefix: "EVENT#" }))
      .filter((item) => item.entity === "EVENT" && isInDay(item, from, to));
    const childArchives = [];

    for (const child of children) {
      const childEvents = events.filter((item) => item.childId === child.id).map(archiveEvent);
      const relativePath = `children/${child.id}/daily/${date}.json`;
      childArchives.push(relativePath);
      snapshots.push({
        path: `families/${family.id}/${relativePath}`,
        document: {
          schemaVersion: "twinlog.daily.v1",
          generatedAt,
          timezone: "Asia/Seoul",
          date,
          family: { id: family.id, name: family.name },
          child: { id: child.id, name: child.name, nickname: child.nickname ?? null, birthOrder: child.birthOrder, birthDate: child.birthDate ?? null },
          summary: summary(childEvents),
          events: childEvents,
        },
      });
    }

    snapshots.push({
      path: `families/${family.id}/daily/${date}.json`,
      document: {
        schemaVersion: "twinlog.daily-manifest.v1",
        generatedAt,
        timezone: "Asia/Seoul",
        date,
        family: { id: family.id, name: family.name },
        childArchives,
      },
    });
  }
  return snapshots;
}

async function existingSha(url, headers) {
  const response = await fetch(url, { headers });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub archive read failed (${response.status})`);
  const result = await response.json();
  return typeof result.sha === "string" ? result.sha : null;
}

async function writeGithubJson({ owner, repository, token }, path, document) {
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repository)}/contents/${encodedPath}`;
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
    "user-agent": "twinlog-daily-archive",
    "x-github-api-version": "2022-11-28",
  };
  const sha = await existingSha(url, headers);
  const body = {
    message: `archive: ${document.date} daily family snapshot`,
    content: Buffer.from(`${JSON.stringify(document, null, 2)}\n`).toString("base64"),
    ...(sha ? { sha } : {}),
  };
  const response = await fetch(url, { method: "PUT", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`GitHub archive write failed (${response.status})`);
}

export async function archiveYesterday(now = new Date()) {
  const { enabled, owner, repository, tokenParameterName } = config();
  if (!enabled) return { skipped: true, reason: "GitHub archive is disabled" };
  if (!/^[A-Za-z0-9-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error("GitHub archive repository configuration is invalid");
  }
  const archivedDate = seoulDate(new Date(now.getTime() - 86_400_000));
  const snapshots = await buildDailySnapshots(archivedDate, now.toISOString());
  const token = await githubToken(tokenParameterName);
  for (const snapshot of snapshots) await writeGithubJson({ owner, repository, token }, snapshot.path, snapshot.document);
  return { archivedDate, filesWritten: snapshots.length };
}

export async function handler() {
  const result = await archiveYesterday();
  console.info(JSON.stringify({ event: "daily-github-archive", ...result }));
  return result;
}
