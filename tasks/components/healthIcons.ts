// Shared icon map (kept out of component files so Fast Refresh can hot-swap them without a full reload).
import { CircleCheck, CircleSlash, Eye, TriangleAlert } from "lucide-react";
import type { Health } from "@/lib/model";

export const HEALTH_ICON: Record<Health, typeof CircleCheck> = { healthy: CircleCheck, watch: Eye, at_risk: TriangleAlert, churned: CircleSlash };
