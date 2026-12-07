import type { RobotDestinationView } from "../../../src/contract/events";
import type { PlanView, XZ } from "../../../src/contract/plan";
import { lastWhere } from "./manual-timeline";

type Point = {x: number; y: number};

export function routeArrowPath(points: readonly Point[]) {
  const tip = points.at(-1);
  if (!tip) return "";
  const from = lastWhere(points, p => Math.hypot(tip.x - p.x, tip.y - p.y) >= .1);
  if (!from) return "";
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const length = Math.hypot(dx, dy);
  const along = Math.min(10, length);
  const across = along / 2;
  const x = tip.x - dx / length * along;
  const y = tip.y - dy / length * along;
  const pixel = (px: number, py: number) => `${Math.round(px * 10) / 10},${Math.round(py * 10) / 10}`;
  const left = pixel(x - dy / length * across, y + dx / length * across);
  const right = pixel(x + dy / length * across, y - dx / length * across);
  const line = points.map(p => pixel(p.x, p.y)).filter((point, index, all) => point !== all[index - 1]);
  return `M${line.join("L")}M${left}L${pixel(tip.x, tip.y)}L${right}`;
}

export function liveRoute(destination: RobotDestinationView, plan: PlanView | null, current?: XZ): XZ[] {
  if (destination.route?.length && current) return [current, ...destination.route];
  if (destination.route && destination.route.length > 1) return destination.route;
  const active = plan?.steps.find(step => step.kind === "move" && step.status === "active");
  if (!active || !plan || plan.status !== "running" || plan.dryRun || plan.origin === "mock") return [];
  const n = plan.legs.findIndex(leg => leg.stepId === active.id);
  const leg = plan.legs[n];
  if (!leg) return [];
  const end = plan.path[leg.end];
  const [x, , z] = destination.position;
  if (!end || Math.hypot(end[0] - x, end[1] - z) > .05) return [];
  return plan.path.slice(plan.legs[n - 1]?.end ?? 0, leg.end + 1);
}
