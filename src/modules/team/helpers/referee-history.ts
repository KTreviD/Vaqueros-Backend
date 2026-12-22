import { load } from "cheerio";

const origin = "https://arbitraje.fmf.mx";
const directoryUrl = origin + "/arbitros-division-";
const normalize = (s: string) => s.replace(/\s+/g, " ").trim();
export function parseDirectory(html: string) {
  const $ = load(html),
    map = new Map<string, string>();
  $("a[href]").each((_, el) => {
    try {
      const url = new URL($(el).attr("href")!, origin);
      const hit = url.pathname.match(
        /^\/ficha-arbitro\/[^/]+_(\d+)_\d+_\d+\/?$/i
      );
      if (url.origin === origin && hit && !map.has(hit[1]))
        map.set(hit[1], origin + url.pathname);
    } catch {
      /* enlace sin URL válida */
    }
  });
  return map;
}

function parseRow(label: string, values: string[]) {
  const [Temporada, Torneo, ...parts] = label.split("|").map(normalize);
  const Division = parts.join(" ");
  if (
    !/^\d{4}\s*[-/]\s*\d{4}$/.test(Temporada) ||
    !Torneo ||
    !Division ||
    values.length < 9
  )
    return null;
  if (!values.slice(0, 9).every(x => /^\d+$/.test(x))) return null;
  const [TP, PAC, PAA1, PAA2, PCA, TA, TACT, TR, TRCT] = values.map(Number);
  const id = (index: number) =>
    /^\d+$/.test(values[index] ?? "") ? Number(values[index]) : null;
  return {
    Temporada,
    Torneo,
    Division,
    TP,
    PAC,
    PAA1,
    PAA2,
    PCA,
    TA,
    TACT,
    TR,
    TRCT,
    idDivision: id(9),
    idTemporada: id(10),
    idTorneo: id(11),
  };
}
export type RefereeTournament = NonNullable<ReturnType<typeof parseRow>>;
export function parseHistory(html: string) {
  const $ = load(html);
  const rows = new Map<string, RefereeTournament>();
  let rejected = 0;
  $("tr,[role=row]").each((_, el) => {
    const cells = $(el)
      .children("td,th,[role=cell]")
      .toArray()
      .map(cell => normalize($(cell).text()));
    if (!cells.length || !/^\d{4}[-/]\d{4}\s*\|/.test(cells[0])) return;
    const r = parseRow(cells[0], cells.slice(1));
    if (r) rows.set(JSON.stringify(r), r);
    else rejected++;
  });
  return { rows: [...rows.values()], rejected };
}

async function readPage(url: string) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(8500),
    headers: { Accept: "text/html" },
  });
  if (!response.ok) throw Error("FMF " + response.status);
  return response.text();
}
let index: Promise<Map<string, string>> | undefined;
let expires = 0;
function directory() {
  if (!index || expires < Date.now()) {
    expires = Date.now() + 86400000;
    index = readPage(directoryUrl)
      .then(parseDirectory)
      .then(map => {
        if (!map.size) throw Error("Directorio vacío");
        return map;
      })
      .catch(() => {
        expires = Date.now() + 60000;
        return new Map<string, string>();
      });
  }
  return index;
}

async function getOfficialData(
  path: string
): Promise<Record<string, unknown>[]> {
  const res = await fetch(origin + "/api?url=" + path, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8500),
    redirect: "error",
  });
  if (!res.ok) throw Error("FMF HTTP " + res.status);
  const rows: unknown = await res.json();
  if (
    !Array.isArray(rows) ||
    rows.some(r => !r || typeof r !== "object" || Array.isArray(r))
  )
    throw Error("Formato FMF inválido");
  return rows;
}

export async function getHistoryFMF(nui: string, id: number) {
  if (!/^[1-9]\d*$/.test(nui))
    return { url: null, status: "unresolved", asOf: null, rows: null };
  const api = origin + "/api?url=estadisticas-arbitro/" + nui;
  try {
    const data = await getOfficialData("estadisticas-arbitro/" + nui);
    const rows = data.map(r => {
      if (Number(r.IDAfiliado) !== id) throw Error("Afiliado inesperado");
      const row = parseRow(
        [r.Temporada, r.Torneo, r.Division].join("|"),
        [
          r.TP,
          r.CENTRAL,
          r.A1,
          r.A2,
          r.CUARTO,
          r.TAJ,
          r.TACT,
          r.TRJ,
          r.TRCT,
          r.IDDivision,
          r.IDTemporada,
          r.IDTorneo,
        ].map(String)
      );
      if (!row) throw Error("Torneo inválido");
      return row;
    });
    if (rows.length)
      return {
        url: api,
        status: "live",
        provider: "fmf-json",
        asOf: new Date().toISOString(),
        rows,
      };
  } catch {
    /* Alternativa: tabla de la ficha pública */
  }
  const url = (await directory()).get(nui) ?? null;
  if (!url) return { url, status: "unresolved", asOf: null, rows: null };
  let reason = "unavailable";
  try {
    const parsed = parseHistory(await readPage(url));
    if (parsed.rows.length)
      return {
        url,
        provider: "fmf-html",
        status: parsed.rejected ? "partial" : "live",
        rows: parsed.rows,
        asOf: new Date().toISOString(),
      };
    reason = "no_table";
  } catch {
    /* La ausencia de HTML no significa cero partidos. */
  }
  return { url, status: reason, asOf: null, rows: null };
}

export async function getTournamentGames(
  nui: string,
  season: number,
  tournament: number,
  division: number
) {
  if (
    ![Number(nui), season, tournament, division].every(
      n => Number.isSafeInteger(n) && n > 0
    )
  )
    throw Error("Identificadores inválidos");
  const data = await getOfficialData(
    `participaciones-arbitrales/temporada/${season}/torneo/${tournament}/division/${division}/posicion/0/afiliado/${nui}`
  );
  return data.map(m => {
    if (
      Number(m.IDTemporada) !== season ||
      Number(m.IDTorneo) !== tournament ||
      Number(m.IDDivision ?? m.IDDIVISION) !== division ||
      !m.IDPARTIDO
    )
      throw Error("Partido inválido");
    return {
      id: Number(m.IDPARTIDO),
      date: m.FECHA,
      round: m.NOMBREJORNADA,
      stadium: m.Estadio,
      status: m.ESTTPRTD,
      role: m.POSICION,
      home: m.CLUBLOCAL,
      away: m.CLUBVISITANTE,
      homeId: Number(m.IDCLUBLOCAL),
      awayId: Number(m.IDCLUBVISITANTE),
      homeGoals: m.GL,
      awayGoals: m.GV,
      season: m.TEMPORADA,
      tournament: m.TORNEO,
      division: m.DIVISION,
    };
  });
}
