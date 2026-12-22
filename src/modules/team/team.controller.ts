import { Request, Response } from "express";
import { TeamService } from "./team.service";
import { asyncHandler } from "../../middlewares/asyncHandler";
import { HTTPSTATUS } from "../../config/http.config";

export class TeamController {
  private teamService: TeamService;

  constructor(teamService: TeamService) {
    this.teamService = teamService;
  }

  public getVaquerosMatches = asyncHandler(
    async (req: Request, res: Response): Promise<any> => {
      const matches = await this.teamService.getVaquerosMatches();

      return res.status(HTTPSTATUS.OK).send(matches);
    }
  );

  public getMatchesLanding = asyncHandler(
    async (req: Request, res: Response): Promise<any> => {
      const { next, last } = await this.teamService.getMatchesLanding();

      return res.status(HTTPSTATUS.OK).send({ next, last });
    }
  );

  public getMatchData = asyncHandler(
    async (req: Request, res: Response): Promise<any> => {
      const matchId = Number(req.params.id);
      const localTeamId = Number(req.query.localTeamId);
      const awayTeamId = Number(req.query.awayTeamId);

      const data = await this.teamService.getMatchData(
        matchId,
        localTeamId,
        awayTeamId
      );

      return res.status(HTTPSTATUS.OK).send(data);
    }
  );

  public getSquad = asyncHandler(
    async (req: Request, res: Response): Promise<any> => {
      const squad = await this.teamService.getSquad();

      return res.status(HTTPSTATUS.OK).send(squad);
    }
  );

  public getHistoricalStandings = asyncHandler(
    async (req: Request, res: Response): Promise<any> => {
      const standings = await this.teamService.getHistoricalStandings();

      return res.status(HTTPSTATUS.OK).send(standings);
    }
  );

  public getPlayerInfo = asyncHandler(
    async (req: Request, res: Response): Promise<any> => {
      const playerId = Number(req.params.id);

      const player = await this.teamService.getPlayerInfo(playerId);

      if (!player) {
        return res.status(404).send({
          message: "Jugador no encontrado",
        });
      }

      return res.status(HTTPSTATUS.OK).send(player);
    }
  );

  public getTechnicalStaffInfo = asyncHandler(
    async (req: Request, res: Response): Promise<any> => {
      const staffId = Number(req.params.id);

      const staff = await this.teamService.getTechnicalStaffInfo(staffId);

      if (!staff) {
        return res.status(404).send({
          message: "Integrante del cuerpo técnico no encontrado",
        });
      }

      return res.status(HTTPSTATUS.OK).send(staff);
    }
  );

  public getReferees = asyncHandler(
    async (req: Request, res: Response): Promise<any> => {
      try {
        const data = await this.teamService.getReferees();
        return res.status(HTTPSTATUS.OK).send(data);
      } catch {
        return res
          .status(502)
          .send({ message: "No se pudo consultar la información arbitral" });
      }
    }
  );
  public getRefereeInfo = asyncHandler(
    async (req: Request, res: Response): Promise<any> => {
      const id = Number(req.params.id);
      if (
        !/^[1-9]\d*$/.test(String(req.params.id)) ||
        !Number.isSafeInteger(id)
      )
        return res.status(400).send({ message: "ID de árbitro inválido" });
      try {
        const data = await this.teamService.getRefereeInfo(id);
        if (!data)
          return res.status(404).send({ message: "Árbitro no encontrado" });
        return res.status(HTTPSTATUS.OK).send(data);
      } catch {
        return res
          .status(502)
          .send({ message: "No se pudo consultar la información arbitral" });
      }
    }
  );

  public getRefereeMatches = asyncHandler(
    async (req: Request, res: Response): Promise<any> => {
      const params = [
        req.params.id,
        req.query.season,
        req.query.tournament,
        req.query.division,
      ];
      if (
        !params.every(
          x =>
            typeof x === "string" &&
            /^[1-9]\d*$/.test(x) &&
            Number.isSafeInteger(Number(x))
        )
      )
        return res.status(400).send({
          message: "Indica id, season, tournament y division válidos",
        });
      const [id, season, tournament, division] = params.map(Number);
      try {
        const result = await this.teamService.getRefereeMatches(
          id,
          season,
          tournament,
          division
        );
        if (!result)
          return res
            .status(404)
            .send({ message: "Árbitro o torneo no encontrado" });
        return res.status(HTTPSTATUS.OK).send(result);
      } catch {
        return res
          .status(502)
          .send({ message: "No se pudo consultar la participación arbitral" });
      }
    }
  );
}
