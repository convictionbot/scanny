import scannyAccessRouter from "./scannyAccess";
import { Router, type IRouter } from "express";
import healthRouter from "./health";
import adminRouter from "./admin";
import telegramLoginRouter from "./telegramLogin";
import tradingDatasetRouter from "./tradingDataset";
import scannerRouter from "./scanner";
import scanDisplayRouter from "./scanDisplay";
import earningsShareRouter from "./earningsShare";
import pnlShareRouter from "./pnlShare";
import cardShareLinksRouter from "./cardShareLinks";
import vaultMeterRouter from "./vaultMeter";
import communityDashboardRouter from "./communityDashboard";
import userPositionsRouter from "./userPositions";
import { dashboardAccessGuard } from "../lib/dashboardAccessGuard";

const router: IRouter = Router();

router.use(dashboardAccessGuard);
router.use(healthRouter);
router.use(vaultMeterRouter);
router.use(communityDashboardRouter);
router.use(userPositionsRouter);
router.use(telegramLoginRouter);
router.use(adminRouter);
router.use(scannyAccessRouter);
router.use(tradingDatasetRouter);
router.use(scannerRouter);
router.use(scanDisplayRouter);
router.use(cardShareLinksRouter);
router.use(earningsShareRouter);
router.use(pnlShareRouter);

export default router;
