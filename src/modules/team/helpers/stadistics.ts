type GroupName = "G1" | "G2";
type GroupCategory = 64 | 65;
type MatchResult = "W" | "D" | "L";

const TOTAL_MATCHDAYS = 28;
const VAQUEROS_TEAM_ID = 14291;

const GROUP_TEAMS: Record<GroupName, number[]> = {
  G1: [14459, 13806, 167, 14291, 13844, 13843, 12385, 14503, 13008, 13906],
  G2: [13808, 12670, 13845, 14374, 14549, 14289, 14550, 13839, 13840, 13838],
};

const GROUP_CATEGORIES: Record<GroupName, GroupCategory> = {
  G1: 64,
  G2: 65,
};

const TEAM_GROUP = new Map<number, GroupName>(
  Object.entries(GROUP_TEAMS).flatMap(([group, teamIds]) =>
    teamIds.map(teamId => [teamId, group as GroupName])
  )
);

interface ApiMatch {
  id: number;
  match_status_id: number;
  match_status: string;
  home_team_id: number;
  away_team_id: number;
  home_team: string;
  away_team: string;
  home_goals: number | null;
  away_goals: number | null;
  home_penalties?: number | null;
  away_penalties?: number | null;
  home_image?: string | null;
  away_image?: string | null;
  match_date: string;
  matchday_name: string;
  sheet_status_id?: number;
}

interface ApiClub {
  id: number;
  name: string;
  logo: string | null;
}

interface TeamStanding {
  id: number;
  name: string;
  logo: string | null;
  position: number;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
  goalDifference: number;
  puntos: number;
  puntosExtra: number;
  puntosTotales: number;
  lastFive: MatchResult[];
}

interface MatchdayStanding {
  matchday: number;
  standings: TeamStanding[];
}

interface GroupStandingsHistory {
  group: GroupName;
  category: GroupCategory;
  matchdays: MatchdayStanding[];
}

interface StandingsHistoryResponse {
  season: number;
  division: number;
  tournament: number;
  totalMatchdays: number;
  groups: GroupStandingsHistory[];
}

interface TeamStats extends Omit<TeamStanding, "position"> {
  results: MatchResult[];
}

const API_HEADERS = () => ({
  "X-API-Key": process.env.LIGA_PREMIER_API_KEY!,
  Accept: "application/json",
});

const API_URL = process.env.LA_LIGA_URL!;

// --------------------------------------------------
// PETICIONES HTTP
// --------------------------------------------------

async function getClubs(): Promise<ApiClub[]> {
  const response = await fetch(`${API_URL}/clubs/?division=15`, {
    headers: API_HEADERS(),
  });

  if (!response.ok) {
    throw new Error(`Error obteniendo clubes: ${response.status}`);
  }

  return response.json();
}

async function getTeamMatches(teamId: number): Promise<ApiMatch[]> {
  const params = new URLSearchParams({
    tournament: "15",
    division: "15",
    season: "77",
    club: String(teamId),
  });

  const response = await fetch(`${API_URL}/matches?${params}`, {
    headers: API_HEADERS(),
  });

  if (!response.ok) {
    throw new Error(
      `Error obteniendo partidos del equipo ${teamId}: ${response.status}`
    );
  }

  return response.json();
}

// Ejecutar peticiones con un límite de concurrencia.
async function fetchWithConcurrency<T, R>(
  items: T[],
  limit: number,
  callback: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let currentIndex = 0;

  async function worker() {
    while (currentIndex < items.length) {
      const index = currentIndex++;

      results[index] = await callback(items[index]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () =>
    worker()
  );

  await Promise.all(workers);

  return results;
}

// --------------------------------------------------
// UTILIDADES
// --------------------------------------------------

function getMatchday(match: ApiMatch): number | null {
  const matchday = match.matchday_name?.match(/\d+/);

  if (!matchday) return null;

  const value = Number(matchday[0]);

  return value >= 1 && value <= TOTAL_MATCHDAYS ? value : null;
}

function isFinished(match: ApiMatch): boolean {
  return (
    match.match_status_id === 2 &&
    match.home_goals !== null &&
    match.home_goals !== undefined &&
    match.away_goals !== null &&
    match.away_goals !== undefined
  );
}

function getTeamResult(match: ApiMatch, teamId: number): MatchResult {
  const isHome = match.home_team_id === teamId;

  const teamGoals = isHome ? match.home_goals! : match.away_goals!;
  const opponentGoals = isHome ? match.away_goals! : match.home_goals!;

  if (teamGoals > opponentGoals) return "W";
  if (teamGoals < opponentGoals) return "L";

  return "D";
}

// --------------------------------------------------
// INICIALIZAR ESTADÍSTICAS
// --------------------------------------------------

function createInitialStats(
  teamId: number,
  clubsMap: Map<number, ApiClub>
): TeamStats {
  const club = clubsMap.get(teamId);

  return {
    id: teamId,
    name: club?.name ?? `Equipo ${teamId}`,
    logo: club?.logo ?? null,
    played: 0,
    wins: 0,
    draws: 0,
    losses: 0,
    goalsFor: 0,
    goalsAgainst: 0,
    goalDifference: 0,
    puntos: 0,
    puntosExtra: 0,
    puntosTotales: 0,
    lastFive: [],
    results: [],
  };
}

// --------------------------------------------------
// CALCULAR RESULTADOS DE UNA JORNADA
// --------------------------------------------------

function processMatch(match: ApiMatch, statsMap: Map<number, TeamStats>): void {
  const home = statsMap.get(match.home_team_id);
  const away = statsMap.get(match.away_team_id);

  if (!home || !away) return;

  const homeGoals = match.home_goals!;
  const awayGoals = match.away_goals!;

  home.played++;
  away.played++;

  home.goalsFor += homeGoals;
  home.goalsAgainst += awayGoals;

  away.goalsFor += awayGoals;
  away.goalsAgainst += homeGoals;

  const homeResult = getTeamResult(match, match.home_team_id);
  const awayResult = getTeamResult(match, match.away_team_id);

  home.results.push(homeResult);
  away.results.push(awayResult);

  if (homeResult === "W") {
    home.wins++;
    home.puntos += 3;
    away.losses++;
  } else if (awayResult === "W") {
    away.wins++;
    away.puntos += awayGoals - homeGoals >= 2 ? 4 : 3;
    home.losses++;
  } else {
    home.draws++;
    away.draws++;

    home.puntos++;
    away.puntos++;

    const homePenalties = match.home_penalties;
    const awayPenalties = match.away_penalties;

    if (
      homePenalties != null &&
      awayPenalties != null &&
      homePenalties !== awayPenalties
    ) {
      if (homePenalties > awayPenalties) {
        home.puntosExtra++;
      } else {
        away.puntosExtra++;
      }
    }
  }

  home.goalDifference = home.goalsFor - home.goalsAgainst;
  away.goalDifference = away.goalsFor - away.goalsAgainst;

  home.puntosTotales = home.puntos + home.puntosExtra;
  away.puntosTotales = away.puntos + away.puntosExtra;
}

// --------------------------------------------------
// ORDENAR CLASIFICACIÓN
// --------------------------------------------------

function sortStandings(teams: TeamStats[]): TeamStanding[] {
  return teams
    .sort(
      (a, b) =>
        b.puntosTotales - a.puntosTotales ||
        b.goalDifference - a.goalDifference ||
        b.goalsFor - a.goalsFor ||
        b.wins - a.wins ||
        a.name.localeCompare(b.name)
    )
    .map((team, index) => ({
      id: team.id,
      name: team.name,
      logo: team.logo,
      position: index + 1,
      played: team.played,
      wins: team.wins,
      draws: team.draws,
      losses: team.losses,
      goalsFor: team.goalsFor,
      goalsAgainst: team.goalsAgainst,
      goalDifference: team.goalDifference,
      puntos: team.puntos,
      puntosExtra: team.puntosExtra,
      puntosTotales: team.puntosTotales,
      lastFive: team.results.slice(-5),
    }));
}

// --------------------------------------------------
// CONSTRUIR HISTORIAL DE UN GRUPO
// --------------------------------------------------

function calculateGroupHistory(
  group: GroupName,
  matches: ApiMatch[],
  clubsMap: Map<number, ApiClub>
): GroupStandingsHistory {
  const teamIds = GROUP_TEAMS[group];
  const allTeamIds = Object.values(GROUP_TEAMS).flat();

  // Solo considerar partidos entre los 20 equipos de Premier A.
  const validMatches = matches
    .filter(
      match =>
        allTeamIds.includes(match.home_team_id) &&
        allTeamIds.includes(match.away_team_id) &&
        isFinished(match)
    )
    .sort((a, b) => {
      const dayDifference = getMatchday(a)! - getMatchday(b)!;

      if (dayDifference !== 0) {
        return dayDifference;
      }

      return (
        new Date(a.match_date).getTime() - new Date(b.match_date).getTime()
      );
    });

  const matchdays: MatchdayStanding[] = [];

  for (let matchday = 1; matchday <= TOTAL_MATCHDAYS; matchday++) {
    // Inicializar estadísticas de los 20 equipos.
    const statsMap = new Map<number, TeamStats>(
      allTeamIds.map(teamId => [teamId, createInitialStats(teamId, clubsMap)])
    );

    // Procesar todos los partidos finalizados hasta esta jornada.
    const completedMatches = validMatches.filter(match => {
      const day = getMatchday(match);

      return day !== null && day <= matchday;
    });

    for (const match of completedMatches) {
      processMatch(match, statsMap);
    }

    // Una vez calculados todos los resultados,
    // devolver únicamente los equipos del grupo solicitado.
    const groupStandings = teamIds
      .map(teamId => statsMap.get(teamId)!)
      .sort(
        (a, b) =>
          b.puntosTotales - a.puntosTotales ||
          b.goalDifference - a.goalDifference ||
          b.goalsFor - a.goalsFor ||
          b.wins - a.wins ||
          a.name.localeCompare(b.name)
      )
      .map((team, index) => ({
        id: team.id,
        name: team.name,
        logo: team.logo,
        position: index + 1,
        played: team.played,
        wins: team.wins,
        draws: team.draws,
        losses: team.losses,
        goalsFor: team.goalsFor,
        goalsAgainst: team.goalsAgainst,
        goalDifference: team.goalDifference,
        puntos: team.puntos,
        puntosExtra: team.puntosExtra,
        puntosTotales: team.puntosTotales,
        lastFive: team.results.slice(-5),
      }));

    matchdays.push({
      matchday,
      standings: groupStandings,
    });
  }

  return {
    group,
    category: GROUP_CATEGORIES[group],
    matchdays,
  };
}

// --------------------------------------------------
// OBTENER TODOS LOS PARTIDOS Y GENERAR HISTORIAL
// --------------------------------------------------

export async function getStandingsHistory(): Promise<StandingsHistoryResponse> {
  try {
    const apiKey = process.env.LIGA_PREMIER_API_KEY;

    if (!apiKey) {
      throw new Error("Falta LIGA_PREMIER_API_KEY");
    }

    if (!API_URL) {
      throw new Error("Falta LA_LIGA_URL");
    }

    // Obtener los clubes y los partidos de los 20 equipos.
    const teamIds = Object.values(GROUP_TEAMS).flat();

    const [clubs, teamMatches] = await Promise.all([
      getClubs(),
      fetchWithConcurrency(teamIds, 5, getTeamMatches),
    ]);

    const clubsMap = new Map(clubs.map(club => [club.id, club]));

    // Unificar partidos y eliminar duplicados.
    const uniqueMatches = new Map<number, ApiMatch>();

    for (const matches of teamMatches) {
      for (const match of matches) {
        if (!uniqueMatches.has(match.id)) {
          uniqueMatches.set(match.id, match);
        }
      }
    }

    const allMatches = Array.from(uniqueMatches.values());

    // Construir el historial de ambos grupos.
    const groups: GroupStandingsHistory[] = [
      calculateGroupHistory("G1", allMatches, clubsMap),
      calculateGroupHistory("G2", allMatches, clubsMap),
    ];

    return {
      season: 77,
      division: 15,
      tournament: 15,
      totalMatchdays: TOTAL_MATCHDAYS,
      groups,
    };
  } catch (error) {
    console.error("Error construyendo historial de standings:", error);
    throw error;
  }
}
