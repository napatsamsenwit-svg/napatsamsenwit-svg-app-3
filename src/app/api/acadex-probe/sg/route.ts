import { probe } from "@/lib/acadex-probe";

export const dynamic = "force-dynamic";
export const preferredRegion = "sin1";

export function GET() {
  return probe();
}
