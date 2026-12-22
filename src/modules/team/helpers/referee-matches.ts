import { roles } from "./referee.types";
import type {
  Role,
  Official,
  Assignment,
  Coverage,
  Profile,
  Directory,
} from "./referee.types";

const clubId = 14291;
const seasonId = 77;
const tournamentId = 15;
const division = 15;
type Row = Record<string, unknown>;
const row = (v: unknown): v is Row =>
  !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) =>
  typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
function integer(v: unknown) {
  if (!/^\d+$/.test(String(v ?? "").trim())) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}
function dateKey(v: string) {
  const [a, b, c] = v.split(/[T ]/)[0].split(/[/-]/).map(Number);
  return (
    (a > 31
      ? Date.UTC(a, b - 1, c)
      : Date.UTC(c || (b >= 7 ? 2026 : 2027), b - 1, a)) || 0
  );
}
async function read(path: string) {
  const base = process.env.LA_LIGA_URL?.replace(/\/+$/, "");
  const key = process.env.LIGA_PREMIER_API_KEY;
  if (!base || !key)
    throw Error("Configura LA_LIGA_URL y LIGA_PREMIER_API_KEY");
  const res = await fetch(base + path, {
    headers: { "X-API-Key": key, Accept: "application/json" },
    signal: AbortSignal.timeout(7000),
    redirect: "error",
  });
  if (!res.ok) throw Error("Liga Premier HTTP " + res.status);
  return (await res.json()) as unknown;
}

type Entry = { referee: Official; assignments: Assignment[] };
type Index = { coverage: Coverage; people: Map<number, Entry> };
const cache = new Map<number, { until: number; detail: Row }>();
async function detail(id: number) {
  const hit = cache.get(id);
  if (hit && hit.until > Date.now()) return hit.detail;
  const data = await read("/matches/" + id);
  if (
    !row(data) ||
    integer(data.id) !== id ||
    !Object.keys(roles).some((k) => k + "_id" in data)
  )
    throw Error("Detalle inválido");
  if (
    ![data.home_team_id, data.away_team_id].some((v) => integer(v) === clubId)
  )
    throw Error("Partido ajeno al club");
  const ttl = str(data.match_status) === "Finalizado" ? 21600000 : 300000;
  cache.set(id, { detail: data, until: Date.now() + ttl });
  return data;
}

async function build(): Promise<Index> {
  const query = new URLSearchParams({
    division: String(division),
    tournament: String(tournamentId),
    season: String(seasonId),
    club: String(clubId),
  });
  const list = await read("/matches?" + query);
  if (!Array.isArray(list)) throw Error("Calendario inválido");
  const ids = new Set<number>();
  for (const game of list) {
    if (!row(game) || !integer(game.id)) throw Error("Partido inválido");
    if (
      [game.home_team_id, game.away_team_id].some((v) => integer(v) === clubId)
    )
      ids.add(Number(game.id));
  }
  if (list.length && !ids.size) throw Error("Calendario de otro club");
  const queue = Array.from(ids);
  const details: Row[] = [];
  let failed = 0,
    unassigned = 0;
  async function worker() {
    while (queue.length) {
      const id = queue.shift();
      if (!id) return;
      try {
        details.push(await detail(id));
      } catch {
        failed++;
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  if (ids.size && !details.length) throw Error("No se obtuvo ningún detalle");
  const people = new Map<number, Entry>();
  details.sort(
    (a, b) =>
      dateKey(str(b.match_date)) - dateKey(str(a.match_date)) ||
      Number(b.id) - Number(a.id),
  );
  for (const m of details) {
    const seen = new Set<number>();
    const homeId = integer(m.home_team_id),
      awayId = integer(m.away_team_id);
    if (!homeId || !awayId) {
      failed++;
      continue;
    }
    for (const role of Object.keys(roles) as Role[]) {
      const id = integer(m[role + "_id"]);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const raw = str(m[role]);
      const name = /^(ND|N\/D|No disponible|0)$/i.test(raw) ? "" : raw;
      let entry = people.get(id);
      if (!entry) {
        entry = {
          referee: {
            id,
            name,
            total: 0,
            counts: {
              center_referee: 0,
              assistant_referee_1: 0,
              assistant_referee_2: 0,
              fourth_official: 0,
            },
          },
          assignments: [],
        };
        people.set(id, entry);
      }
      if (!entry.referee.name) entry.referee.name = name;
      entry.referee.total++;
      entry.referee.counts[role]++;
      const status = str(m.match_status);
      const finished = status.toLowerCase() === "finalizado";
      entry.assignments.push({
        id: Number(m.id),
        role,
        homeId,
        awayId,
        home: str(m.home_team),
        away: str(m.away_team),
        date: str(m.match_date),
        round: str(m.matchday_name),
        stadium: str(m.stadium_name),
        status,
        finished,
        homeGoals: finished ? integer(m.home_goals) : null,
        awayGoals: finished ? integer(m.away_goals) : null,
      });
    }
    if (!seen.size) unassigned++;
  }
  if (ids.size && failed === ids.size) throw Error("Detalles incompletos");
  for (const { referee } of people.values())
    referee.name ||= "Oficial " + referee.id;
  return {
    coverage: {
      clubId,
      seasonId,
      tournamentId,
      matches: ids.size,
      failed,
      unassigned,
      updated: new Date().toISOString(),
    },
    people,
  };
}

let current: Index | undefined;
let expiry = 0;
let running: Promise<Index> | undefined;
function getIndex() {
  if (current && expiry > Date.now()) return Promise.resolve(current);
  // Directorio y perfiles comparten una sola sincronización por proceso.
  if (!running)
    running = build()
      .then((value) => {
        current = value;
        expiry = Date.now() + (value.coverage.failed ? 60000 : 300000);
        return value;
      })
      .finally(() => {
        running = undefined;
      });
  return running;
}
export async function getReferees(): Promise<Directory> {
  const { coverage, people } = await getIndex();
  return {
    coverage,
    referees: Array.from(people.values(), (e) => e.referee).sort(
      (a, b) => b.total - a.total || a.name.localeCompare(b.name, "es"),
    ),
  };
}
export async function getClubReferee(id: number): Promise<Profile | null> {
  const { coverage, people } = await getIndex();
  const entry = people.get(id);
  if (!entry && coverage.failed) throw Error("Cobertura parcial");
  return entry ? { coverage, ...entry } : null;
}
