import { Router } from "express";
import { teamController } from "./team.module";

const teamRoutes = Router();

teamRoutes.get("/squad", teamController.getSquad);

teamRoutes.get("/players/:id", teamController.getPlayerInfo);
teamRoutes.get("/technical-staff/:id", teamController.getTechnicalStaffInfo);

teamRoutes.get("/historical-standings", teamController.getHistoricalStandings);
teamRoutes.get("/matches/matchesLanding", teamController.getMatchesLanding);
teamRoutes.get("/matches", teamController.getVaquerosMatches);
teamRoutes.get("/matches/:id", teamController.getMatchData);

teamRoutes.get("/referees", teamController.getReferees);
teamRoutes.get("/referees/:id/matches", teamController.getRefereeMatches);
teamRoutes.get("/referees/:id", teamController.getRefereeInfo);

export default teamRoutes;
